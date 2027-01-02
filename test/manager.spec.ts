import { after, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { AgentRow, Manager } from "../plugin/types/index.d.ts";
import type { Session } from "../src/session.ts";
import { MIN_CLAUDE_CODE } from "../src/mcp/host-gate.ts";

// Before the import below reads it, or the agents made here leave their transcripts in the person's own folder.
const shipgangHome = process.env.SHIPGANG_HOME = mkdtempSync(join(tmpdir(), "sg-manager-home-"));
after(() => rmSync(shipgangHome, { recursive: true, force: true }));
const { Fleet } = await import("../src/mcp/fleet.ts");

const root = join(import.meta.dirname, "..");
const fake = join(root, "test/fake-agent.mjs");
const id = "fake-session-0001-abcd1234";

async function setup(t: TestContext, mode = "commands", fixture: object = {}) {
  const home = mkdtempSync(join(tmpdir(), "sg-manager-"));
  const cwd = mkdtempSync(join(home, "project-"));
  const client = new Client({ name: "claude-code", version: MIN_CLAUDE_CODE! });
  t.after(async () => {
    await client.close();
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(join(home, "agents.json"), JSON.stringify({ agents: { fixture: {
    command: process.execPath, args: [fake, "canary-argument"], env: { FAKE_MODE: mode, SECRET: "canary-secret" },
    permissionsLabel: "canary-policy", description: "canary-description", sandboxArgs: { limited: ["canary-flag"] }, ...fixture,
  } } }));
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [join(root, "plugin/dist/server.mjs"), "--panel"], cwd: home,
    env: { HOME: home, PATH: home, SHIPGANG_HOME: home, SHIPGANG_CONFIG: join(home, "agents.json") }, stderr: "ignore",
  }));
  await client.listTools();
  const call = async (name: string, args: object, refused = false) => {
    const result = await client.callTool({ name, arguments: { ...args } });
    const text = (result.content as { text: string }[])[0].text;
    assert.equal(!!result.isError, refused, name + ": " + text);
    return text;
  };
  const list = async (manager = "list", detail?: string) => {
    const result = await client.callTool({ name: "agent_list", arguments: { manager, detail } });
    assert.ok(!result.isError);
    return result.structuredContent as { sessions: AgentRow[]; manager: Manager };
  };
  const proof = (action: object) => {
    const issued = spawnSync(process.execPath, [join(root, "plugin/dist/intent.mjs")], {
      env: { HOME: home }, input: JSON.stringify(action), encoding: "utf8", timeout: 3000,
    });
    assert.equal(issued.status, 0, issued.stderr);
    return issued.stdout.trim();
  };
  const sign = (action: object) => {
    const payload = JSON.stringify(action);
    return { payload, intent: proof({ payload }) };
  };
  const act = async (action: object, refused = false) => {
    const raw = await call("agent_manage", sign(action), refused);
    if (refused) return;
    const result = JSON.parse(raw);
    assert.equal(result.ok, true);
    return result;
  };
  const form = async () => ({ op: "create", agent: "fixture", server: (await list()).manager.server, alias: "Review", cwd, sandbox: "limited" });
  const inspect = async (tab = "chat") => (await list(tab, id)).sessions[0];
  const target = async () => ({ session: id, revision: (await inspect()).revision });
  const direct = async (message: string) => {
    const action = { ...await target(), message };
    await call("agent_panel", { ...action, intent: proof(action) });
    const waited = await call("agent_wait", { session: id, wait_ms: 3000 });
    assert.match(waited, /status: done/);
    assert.doesNotMatch(waited, /Hello|suffix|private thought/);
  };
  return { call, sign, act, form, inspect, list, target, home, direct };
}

test("manager validates launch profile and proof, rejects duplicate gestures, preserves the existing instance", async t => {
  const { call, sign, act, form, inspect, list, target, home } = await setup(t);
  const catalog = (await list()).manager;
  assert.equal(catalog.protocol, "manager-v1");
  assert.doesNotMatch(JSON.stringify(catalog), /canary|127\.0\.0\.1|--disable-sandbox|GROK_AGENT_SECRET/);
  for (const bad of [{ cwd: home }, { cwd: tmpdir() }, { alias: "a\u202eb" }, { sandbox: "bad" }, { agent: "__proto__" }, { command: "custom" }]) {
    await act({ ...await form(), ...bad }, true);
  }
  const create = await form();
  const args = sign(create);
  await call("agent_manage", { ...args, payload: JSON.stringify({ ...create, alias: "changed" }) }, true);
  const [receipt] = await Promise.all([call("agent_manage", args), call("agent_manage", args, true), act(create, true)]);
  const row = await inspect();
  assert.equal(JSON.parse(receipt).instance, row.instance);
  assert.equal(row.alias, "Review");
  assert.equal(row.owner, "user");
  assert.equal(row.canSend, true);
  assert.equal(row.sandbox, "limited");
  assert.deepEqual(row.chat, []);
  await act(create, true);
  const old = await target();
  await act({ ...old, op: "rename", alias: "API" });
  await act({ ...old, op: "close" }, true);
  await call("agent_send", { session: "API", text: "no" }, true);
  await act({ op: "close", ...await target() });
  assert.equal((await list()).sessions.length, 0);
  const closed = (await list("history")).manager.history[0];
  assert.equal(closed.alias, "API");
  assert.equal(closed.by, "user");
  assert.ok(existsSync(closed.transcript));
});

test("handoffs exclude ordinary sends and reject replay, stale follow-ups, revoked handles and ID reuse", async t => {
  const { call, act, form, target, inspect, list } = await setup(t);
  await act(await form());
  const reserve = async () => (await act({ ...await target(), op: "reserve" })).handle as string;
  const send = (session: string, refused = false) => call("agent_send", { session, text: "brief" }, refused);
  const initial = await target();
  const handle = await reserve();
  assert.match(handle, /^shipgang:/);
  assert.equal((await inspect()).handoff, true);
  assert.equal((await inspect()).canSend, false);
  await act({ op: "rename", ...await target(), alias: "Invalidates" }, true);
  await send(id, true);
  await send("abcd1234", true);
  await send(handle.slice(0, -1), true);
  const [answer] = await Promise.all([send(handle), send(handle, true)]);
  assert.match(answer, /status: done/);
  assert.match(answer, /brief/);
  assert.equal((await inspect()).delegatedFrom, initial.revision);
  const { telemetry } = (await list()).sessions[0];
  assert.ok(telemetry?.created && telemetry.started && telemetry.ended);
  assert.ok(telemetry.created <= telemetry.started && telemetry.started <= telemetry.ended);
  assert.doesNotMatch(JSON.stringify(telemetry), /brief/);
  assert.doesNotMatch(JSON.stringify(await inspect()), /shipgang:/);
  await call("agent_wait", { session: handle });
  await call("agent_close", { session: handle }, true);
  assert.equal((await inspect()).chat?.[0].prompt, "brief");
  assert.equal((await inspect("activity")).chat, undefined);
  await send(id);
  await call("agent_wait", { session: handle }, true);
  const revoked = await reserve();
  await act({ op: "revoke", ...await target() });
  const replacement = await reserve();
  await act({ op: "revoke", ...await target(), handle: revoked }, true);
  await send(revoked, true);
  const old = await target();
  await act({ op: "close", ...old });
  await act(await form());
  await act({ op: "close", ...old }, true);
  await send(replacement, true);
  assert.deepEqual((await inspect()).chat, []);
});

test("closing one session cannot redirect its prefix or suffix to another session", async t => {
  const agent = (id: string) => ({ command: process.execPath, args: [fake], env: { FAKE_ID: id } });
  const fleet = new Fleet({ first: agent("019a1234-aaaa-1111-deadbeef"), second: agent("019a1234-bbbb-2222-deadbeef") });
  t.after(() => fleet.shutdown());
  const first = await fleet.create({ agent: "first", cwd: root }, "claude");
  const second = await fleet.create({ agent: "second", cwd: root }, "user");
  assert.throws(() => fleet.need("019a1234"), /ambiguous/);
  await fleet.close(first, "claude");
  await assert.rejects(fleet.send(first.id, "already closed"), { message: "This session is closed; agent_list shows the live ones" });
  await assert.rejects(fleet.send("019a-1234", "not for the second session"), /closed session.*full/i);
  assert.throws(() => fleet.need(first.shortId, true), /closed session.*full/i);
  assert.equal(second.turn, null);
  for (const key of [second.id, "019a1234-b", "2222-deadbeef"]) assert.equal(fleet.need(key), second);
});

test("an expired handoff cannot be consumed", async t => {
  const fleet = new Fleet({});
  const session = { id, link: {}, overview: () => ({ canSend: true }), status: () => "done" } as unknown as Session;
  const { Session } = await import("../src/session.ts");
  t.mock.method(Session.prototype, "start", function(this: Session) { Object.assign(this, session); });
  const registry = new Fleet({ fixture: {} });
  const live = await registry.create({ agent: "fixture", cwd: root }, "user");
  const handle = registry.reserve(live);
  const later = Date.now() + 901_000;
  t.mock.method(Date, "now", () => later);
  await assert.rejects(registry.send(handle, "expired"), /Stale/);
  assert.doesNotThrow(() => registry.available(live));
  await assert.rejects(fleet.send(handle, "unrelated"), /Stale/);
});

test("stop preserves Claude output and close wakes an active waiter", async t => {
  const { call, act, form, target, inspect } = await setup(t, "slow");
  await act(await form());
  const start = async () => assert.match(await call("agent_send", { session: id, text: "go", wait_ms: 20 }), /running/);
  await start();
  const first = await target();
  await act({ op: "stop", ...first });
  assert.match(await call("agent_wait", { session: id }), /cancelled/);
  await start();
  await act({ op: "stop", ...first }, true);
  assert.equal((await inspect()).status, "running");
  const waiting = call("agent_wait", { session: id });
  await act({ op: "close", ...await target() });
  assert.match(await waiting, /status: closed/);
});

test("configuration changes replace the live offer and invalidate any previous action", async t => {
  const { act, form, inspect, target } = await setup(t, "config-select");
  await act(await form());
  const pending = await target();
  const before = await inspect("settings");
  assert.equal(before.settings?.[0].current, "basic");
  assert.equal(before.settings?.[0].writable, true);
  await act({ op: "configure", ...pending, id: "model", value: "unsupported" }, true);
  await act({ op: "configure", ...pending, id: "model", value: "deep" });
  const after = await inspect("settings");
  assert.equal(after.settings?.[0].current, "deep");
  assert.equal(after.telemetry?.model, "deep");
  assert.equal(after.telemetry?.mode, "default");
  assert.equal(after.settings?.[1].writable, false);
  await act({ op: "reserve", ...pending }, true);
  await act({ op: "close", ...pending }, true);
});

test("a valid proof cannot unpin the mode or set an unadvertised option", async t => {
  const { act, form, inspect, target } = await setup(t, "config-mode");
  await act(await form());
  const before = await inspect("settings");
  assert.equal(before.settings?.[0].writable, false);
  for (const id of ["mode", "model"]) await act({ op: "configure", ...await target(), id, value: "full" }, true);
  assert.deepEqual((await inspect("settings")).settings, before.settings);
});

test("signed specialists recheck presence, refuse overrides and never fall back to ordinary access", async t => {
  const { home, act, list, target, inspect, call, form } = await setup(t);
  const cwd = (await form()).cwd;
  const offer = async (agent: string) => ({ op: "create", server: (await list()).manager.server, alias: "Reviewer", cwd, agent, specialist: true });
  const install = (agent: string, mode: string) => writeFileSync(join(home, agent),
    '#!/bin/sh\nFAKE_MODE=' + mode + ' exec "' + process.execPath + '" "' + fake + '"\n', { mode: 0o700 });
  install("npx", "config-specialist");
  await act(await offer("codex"), true);
  install("codex", "normal");
  assert.match(await call("agent_check", {}), /"codex","status":"found"/);
  chmodSync(join(home, "codex"), 0o600);
  await act(await offer("codex"), true);
  chmodSync(join(home, "codex"), 0o700);
  install("agy", "commands");
  install("grok", "commands");
  for (const agent of ["agy", "fixture"]) await act(await offer(agent), true);
  await act({ ...await offer("grok"), sandbox: "workspace" }, true);
  await act({ ...await offer("codex"), mode: "agent-full-access" }, true);
  const action = await offer("codex");
  await act(action);
  await act(action, true);
  assert.equal((await list()).sessions[0].specialist, true);
  assert.equal((await inspect("settings")).settings?.find(c => c.id === "mode")?.current, "read-only");
  assert.match(await call("agent_send", { session: id, text: "check" }), /config:mode=read-only/);
  await act({ op: "close", ...await target() });
  await act(await offer("grok"));
  assert.equal((await inspect()).sandbox, "read-only");
});

const fingerprint = async (text: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).join(".");

test("a signed specialist report is bound to one exact Direct brief, without consuming agent output", async t => {
  const { home, act, call, direct, sign, form, inspect, target, list } = await setup(t);
  writeFileSync(join(home, "grok"), '#!/bin/sh\nFAKE_MODE=normal exec "' + process.execPath + '" "' + fake + '"\n', { mode: 0o700 });
  const offer = { ...await form(), agent: "grok", sandbox: undefined, specialist: true };
  const brief = "Review\nΔεδομένα · résumé";
  const create = { ...offer, report: await fingerprint(brief) };
  for (const bad of [{ specialist: undefined }, { report: true }, { report: false }, { report: "../other" },
    { report: "" }, { report: "255.".repeat(31) + "256" }, { report: "1.".repeat(31) + "01" }, { path: "other" }]) {
    await act({ ...create, ...bad }, true);
  }
  await call("agent_manage", { ...sign(offer), payload: JSON.stringify(create) }, true);
  await call("agent_manage", { ...sign(create), payload: JSON.stringify({ ...create, report: await fingerprint("changed") }) }, true);
  assert.equal((await list()).sessions.length, 0);
  const dir = join(home, "reports");
  await act(offer);
  await direct(brief);
  assert.equal(existsSync(dir), false);
  await act({ ...await target(), op: "close" });
  for (const first of ["delegated", "edited", "unrelated"]) {
    await act({ ...create, server: (await list()).manager.server });
    if (first === "delegated") assert.match(await call("agent_send", { session: id, text: brief }), /Hello[\s\S]*done/);
    else await direct(first === "edited" ? brief + " " : "another task");
    assert.equal((await inspect()).reportFailed, true);
    await direct(brief);
    assert.equal((await inspect()).report, undefined);
    assert.equal(existsSync(dir), false);
    await act({ ...await target(), op: "close" });
  }
  const { instance } = await act({ ...create, server: (await list()).manager.server });
  const path = join(dir, instance + ".md");
  await direct(brief);
  assert.equal((await list()).sessions[0].report, path);
  assert.equal((await inspect()).reportFailed, undefined);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(readFileSync(path, "utf8"), "done");
  writeFileSync(path, "user revision");
  await direct(brief);
  assert.equal(readFileSync(path, "utf8"), "user revision");
  assert.equal((await inspect()).reportFailed, undefined);
  assert.deepEqual(readdirSync(dir), [instance + ".md"]);
});

test("a symlinked report directory fails privately without breaking the specialist or leaking its answer", async t => {
  const { home, act, direct, form, inspect } = await setup(t);
  writeFileSync(join(home, "grok"), '#!/bin/sh\nFAKE_MODE=excerpt exec "' + process.execPath + '" "' + fake + '"\n', { mode: 0o700 });
  const outside = mkdtempSync(join(home, "outside-"));
  symlinkSync(outside, join(home, "reports"));
  await act({ ...await form(), agent: "grok", sandbox: undefined, specialist: true, report: await fingerprint("review") });
  await direct("review");
  const row = await inspect();
  assert.equal(row.status, "done");
  assert.equal(row.report, undefined);
  assert.equal(row.reportFailed, true);
  assert.deepEqual(readdirSync(outside), []);
});

test("Sessions identifies a waiting ACP question without the text or reply capability", async t => {
  const { act, form, call, list } = await setup(t, "question");
  await act(await form());
  await call("agent_send", { session: id, text: "question" });
  const [row] = (await list()).sessions;
  assert.equal(row.requestKind, "question");
  assert.equal(row.pending, undefined);
  assert.equal(row.specialist, undefined);
  assert.doesNotMatch(JSON.stringify(row), /Colour|abcdefghi/);
});

test("manager explains Grok runtime socket and Bubblewrap refusals without leaking stderr or retrying", async t => {
  const { home, call, sign, form, list } = await setup(t);
  for (const [detail, expected] of [
    ["socket deny resolution failed: runtime-socket deny path /private/canary.sock", /runtime socket.*GROK_HOME/],
    ["bwrap: No permissions to create new namespace", /Bubblewrap.*namespace/],
    ["unrelated provider failure", /Check vendor login/],
    ["x".repeat(4200) + " socket deny resolution failed", /Check vendor login/],
    ["sandbox backend: bubblewrap\nauthentication failed", /Check vendor login/],
    ["bwrap 0.8.0\nprovider login failed", /Check vendor login/],
  ] as const) {
    writeFileSync(join(home, "grok"), '#!/bin/sh\n[ "$GROK_SANDBOX" = read-only ] || exit 2\necho "' + detail + ' canary-secret" >&2\nexit 1\n', { mode: 0o700 });
    const request = { ...await form(), agent: "grok", sandbox: "read-only" };
    const result = await call("agent_manage", sign(request), true);
    assert.match(result, expected);
    assert.doesNotMatch(result, /canary|private|stderr/);
    assert.deepEqual((await list()).sessions, []);
    assert.match(await call("agent_manage", sign(request), true), /Launch changed/);
  }
});

test("vendor cwd prefixes cannot impersonate local workspace validation", async t => {
  const { call, sign, form, home } = await setup(t, "spoof-cwd");
  const failure = (action: object) => call("agent_manage", sign(action), true);
  assert.match(await failure({ ...await form(), cwd: home }), /Choose a project directory/);
  assert.match(await failure({ ...await form(), cwd: "relative" }), /cwd must be an absolute path/);
  const message = await failure(await form());
  assert.match(message, /Start failed/);
  assert.doesNotMatch(message, /cwd not available|canary|stderr/);
});

test("manager shows ShipGang's own refusal from before the CLI runs", async t => {
  const { call, sign, form } = await setup(t, "commands", { inheritEnv: ["SECRET"] });
  assert.match(await call("agent_manage", sign(await form()), true), /inheritEnv accepts only/);
});

test("Grok session/new recognizes split sandbox diagnostics without exposing paths", async t => {
  const { home, form, call, sign } = await setup(t);
  writeFileSync(join(home, "grok"), '#!/bin/sh\nFAKE_MODE=sandbox-failure exec "' + process.execPath + '" "' + fake + '"\n', { mode: 0o700 });
  const error = await call("agent_manage", sign({ ...await form(), agent: "grok", sandbox: "read-only" }), true);
  assert.match(error, /runtime socket.*GROK_HOME/);
  assert.doesNotMatch(error, /canary|stderr/);
});
