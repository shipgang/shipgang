import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, linkSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { loadAgents, specialistProfile } from "../src/config.ts";
import { access } from "../src/mcp/defaults.ts";
import type { Manager, TeamPool, TeamSnapshot } from "../plugin/types/index.d.ts";
import { promptHash, setup } from "./team-fixture.ts";
import { teamPrompt } from "../plugin/shared/team-prompt.ts";

const agent = "grok";
const elevated = { permission: "always-approve", sandbox: "off" };
const review = { permission: "auto", sandbox: "read-only" };
const fixture = (t: TestContext) => {
  const { home, cwd, connect } = setup(t);
  const fake = join(import.meta.dirname, "fake-agent.mjs");
  writeFileSync(join(home, agent), '#!/bin/sh\nFAKE_UNIQUE_ID=1 FAKE_MODE=grok-access exec "' + process.execPath + '" "' + fake + '"\n', { mode: 0o700 });
  return async () => {
    const a = await connect(home);
    const manager = async (): Promise<Manager> => {
      const r = await a.client.callTool({ name: "agent_list", arguments: { manager: "list" } });
      return (r.structuredContent as { manager: Manager }).manager;
    };
    const act = (action: object, refused = false) => a.call("agent_manage", a.sign(action, ""), refused);
    const save = async (value: object, refused = false) => act({ op: "defaults", agent, server: (await manager()).server, ...value }, refused);
    const pool = async (): Promise<TeamPool> => (await a.call("team_view", { tab: "workers" })).pool;
    const grok = async () => (await manager()).catalog.find(c => c.agent === agent)!;
    const direct = async (name: string, args: object) => {
      const response = await a.client.callTool({ name, arguments: { ...args } });
      assert.ok(!response.isError);
      return (response.content as { text: string }[])[0].text;
    };
    return { ...a, home, cwd, manager, act, save, pool, grok, direct };
  };
};

test("signed access defaults persist across MCP processes without changing live sessions or specialists", async t => {
  const connect = fixture(t), a = await connect(), b = await connect();
  assert.equal((await a.grok()).sandbox, "workspace");
  assert.equal((await a.grok()).permission, "auto");
  const form = { op: "create", agent, cwd: a.cwd, alias: "" };
  const stale = (await b.manager()).server;
  const create = async (value: object) => (await a.act({ ...form, server: (await a.manager()).server, ...value })).session;
  const first = await create({});
  await a.save(elevated);
  const path = join(a.home, "access", "defaults.json");
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).agents, { grok: elevated });
  assert.match(await b.act({ ...form, server: stale }, true), /Launch changed/);
  await b.act({ op: "defaults", agent, server: stale, ...review }, true);
  const c = await connect();
  assert.equal((await c.grok()).permission, elevated.permission);
  const fromMcp = await c.direct("agent_new", { agent, cwd: c.cwd });
  assert.match(fromMcp, /sandbox: off.*Always approve/);
  const second = await create({});
  const once = await create(review);
  const specialist = await create({ specialist: true });
  await a.act({ ...form, server: (await a.manager()).server, specialist: true, permission: elevated.permission }, true);
  await a.save(review);
  for (const [session, expected] of [[first, "workspace:auto"], [second, "off:always-approve"], [once, "read-only:auto"], [specialist, "read-only:auto"]]) {
    const result = await a.direct("agent_send", { session, text: "report" });
    assert.ok(result.includes("modes=" + expected), result);
  }
  await c.call("agent_new", { agent, cwd: c.cwd, sandbox: "off" }, true);
  assert.match(await c.direct("agent_new", { agent, cwd: c.cwd, sandbox: "" }), /sandbox: read-only/);
  assert.match(await c.direct("agent_new", { agent, cwd: c.cwd }), /sandbox: read-only/);
});

test("defaults reject arbitrary arguments, custom profiles, invalid combinations and corrupt storage", async t => {
  const a = await fixture(t)();
  for (const value of [{ ...review, args: [] }, { permission: "always-approve" }, { ...review, permission: "other" },
    { ...review, agent: "fixture" }, { ...review, agent: "pi" }, { ...review, sandbox: "unmanaged" }, { ...review, agent: "agy" }]) {
    await a.save(value, true);
  }
  await a.save(review);
  const path = join(a.home, "access", "defaults.json");
  const other = path + ".bak";
  renameSync(path, other);
  symlinkSync(other, path);
  assert.equal((await a.manager()).accessIssue, true);
  unlinkSync(path);
  linkSync(other, path);
  assert.equal((await a.manager()).accessIssue, true);
  unlinkSync(other);
  chmodSync(join(a.home, "access"), 0o755);
  assert.equal((await a.manager()).accessIssue, true);
  chmodSync(join(a.home, "access"), 0o700);
  assert.equal((await a.manager()).accessIssue, undefined);
  chmodSync(path, 0o644);
  assert.equal((await a.manager()).accessIssue, true);
  chmodSync(path, 0o600);
  const valid = readFileSync(path, "utf8");
  for (const invalid of [valid + " ".repeat(4096), valid.replace("grok", "unknown"), valid.replace("auto", "invalid")]) {
    writeFileSync(path, invalid);
    assert.equal((await a.manager()).accessIssue, true);
  }
  writeFileSync(path, "private-canary");
  assert.equal(await a.grok(), undefined);
  assert.doesNotMatch(await a.call("agent_new", { agent, cwd: a.cwd }, true), /canary/);
  await a.save(elevated, true);
  assert.equal(readFileSync(path, "utf8"), "private-canary");
});

test("simultaneous saves cannot replace another process's reviewed defaults", async t => {
  const connect = fixture(t), a = await connect(), b = await connect();
  const save = async (client: typeof a, value: object) => client.sign({ op: "defaults", agent, server: (await client.manager()).server, ...value }, "");
  const [left, right] = await Promise.all([save(a, review), save(b, elevated)]);
  const results = await Promise.all([a.client.callTool({ name: "agent_manage", arguments: left }), b.client.callTool({ name: "agent_manage", arguments: right })]);
  assert.equal(results.filter(r => !r.isError).length, 1);
  assert.equal((await a.grok()).sandbox, results[0].isError ? "off" : "read-only");
});

test("Team rotates stale launch offers but keeps the exact worker policy through task review and dispatch", async t => {
  const connect = fixture(t), a = await connect(), b = await connect();
  await a.control({ op: "create", board: "access", cwd: a.cwd });
  const launch = (await a.pool()).launch;
  const start = { op: "start_worker", agent, ...await a.ref() };
  await b.save(elevated);
  assert.match(await a.control({ ...start, launch }, true), /STALE/);
  const pool = await a.pool();
  assert.equal(pool.catalog?.find(c => c.agent === agent)?.permission, "always-approve");
  await a.control({ ...start, launch: pool.launch, sandbox: "other" }, true);
  await a.control({ ...start, launch: pool.launch, agent: "fixture", permission: "auto" }, true);
  const { instance } = await a.control({ ...start, launch: pool.launch, ...review });
  const limit = Date.now() + 5000;
  while ((await a.pool()).rows[0].state === "starting" && Date.now() < limit) await delay(40);
  await b.save({ permission: "auto", sandbox: "workspace" });
  assert.equal((await a.pool()).catalog?.find(c => c.agent === agent)?.sandbox, "workspace");
  const mutate = async (action: object) => a.call("team_change", { ...await a.ref(), requestId: randomUUID(), action });
  await mutate({ op: "plan", tasks: [{ title: "Report", brief: "Report" }] });
  await mutate({ op: "assign", instance, id: 1 });
  const page = (): Promise<TeamSnapshot> => a.call("team_view", { tab: "board", id: 1 });
  const p = await page(), task = p.tasks[0], row = p.pool!.rows[0];
  assert.match(row.policy!, /Auto-review/);
  assert.equal(row.sandbox, "read-only");
  await a.control({ op: "dispatch", ...await a.ref(), id: 1, instance, offer: row.offer, generation: task.generation,
    taskRevision: task.revision, promptHash: promptHash(teamPrompt(task, p.current!.cwd)) });
  const { run } = await page();
  assert.equal(run!.sandbox, row.sandbox);
  assert.equal(run!.policy, row.policy);
});

test("ordinary vendor launch choices never mutate built-ins or carry skip flags to agy default", () => {
  const agents = loadAgents(), defaults = { key: "test", agents: {} };
  const profile = (name: string, permission: string) => access(name, agents[name], defaults, { permission }).spec;
  assert.deepEqual(profile("agy", "default").args, ["acp"]);
  assert.deepEqual(profile("agy", "auto").args, ["acp", "--dangerously-skip-permissions"]);
  assert.equal(profile("muse", "onRequest").mode, "onRequest");
  assert.equal(profile("codex", "workspace-write").mode, "workspace-write");
  assert.equal(specialistProfile("codex", agents.codex).mode, "read-only");
  assert.deepEqual(profile("grok", "always-approve").sessionMeta, { yoloMode: true });
  assert.deepEqual(agents.grok.sessionMeta, { autoMode: true });
  assert.throws(() => profile("codex", "allowAll"));
});

test("Grok refuses an unexpected always-approve report even when the default is writable", async t => {
  const a = await fixture(t)();
  const fake = join(import.meta.dirname, "fake-agent.mjs");
  writeFileSync(join(a.home, agent), '#!/bin/sh\nFAKE_UNIQUE_ID=1 FAKE_OVERRIDE=1 FAKE_MODE=grok-access exec "' + process.execPath + '" "' + fake + '"\n');
  const create = async (specialist?: true) => (await a.act({ op: "create", agent, alias: "", cwd: a.cwd,
    server: (await a.manager()).server, specialist })).session;
  const session = await create();
  assert.match(await a.call("agent_send", { session, text: "never" }, true), /always-approve/);
  await a.save(elevated);
  const restricted = await create(true);
  assert.match(await a.call("agent_send", { session: restricted, text: "never" }, true), /always-approve/);
});
