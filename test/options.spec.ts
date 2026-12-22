import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import type { AgentSpec } from "../src/config.ts";
import type { Sink } from "../src/acp/link.ts";

const cwd = mkdtempSync(join(tmpdir(), "sg-options-"));
process.env.SHIPGANG_HOME = cwd;
after(() => rmSync(cwd, { recursive: true, force: true }));
const { Session } = await import("../src/session.ts");
const { Link } = await import("../src/acp/link.ts");

const select = (id: string, currentValue = "a", category = id) => ({
  type: "select", id, category, name: id, currentValue,
  options: ["a", "b"].map(value => ({ value, name: value.toUpperCase() })),
});
const model = (value = "a") => select("model", value);
const sessionId = "options-session";

type Setter = (params: { sessionId: string; configId: string; value: string }) => unknown;

// Keep Link's pinning, request shape, deadlines and close path; replace only the wire.
function fake(t: TestContext, options: unknown[] | undefined, spec: AgentSpec = {}, agent = "fake") {
  const s = new Session(agent, spec, cwd, "isolated");
  t.after(() => s.close());
  const wire = {
    sink: undefined as unknown as Sink,
    resume: {} as { configOptions?: unknown[] },
    set: (() => { throw new Error("unexpected write"); }) as Setter,
    prompts: 0, writes: 0, legacy: 0, cancels: 0, early: false,
    beforeCatalog: () => {},
    modes: undefined as unknown,
    onLegacy: () => {},
    mode(currentModeId: string, id = sessionId) {
      this.sink.notify("session/update", { sessionId: id, update: { sessionUpdate: "current_mode_update", currentModeId } });
    },
    update(configOptions: unknown, id = sessionId) {
      this.sink.notify("session/update", { sessionId: id, update: { sessionUpdate: "config_option_update", configOptions } });
    },
    async drop() {
      const link = s.link!;
      link.conn.close();
      await link.closed;
    },
  };
  t.mock.method(Link, "open", async (_: unknown, _cwd: string, _sandbox: string, sink: Sink) => {
    const link = new Link();
    wire.sink = sink;
    const { promise, resolve } = Promise.withResolvers<void>();
    link.init = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } };
    link.conn = {
      closed: promise, close: resolve,
      agent: {
        async request(method: string, params: Parameters<Setter>[0]) {
          switch (method) {
            case "session/new":
              wire.beforeCatalog();
              if (wire.early) sink.notify("session/update", { sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: "b" } });
              return { sessionId, configOptions: options, modes: wire.modes };
            case "session/resume": wire.beforeCatalog(); return wire.resume;
            case "session/set_mode": wire.legacy++; wire.onLegacy(); return {};
            case "session/set_config_option": wire.writes++; return wire.set(params);
            case "session/prompt": wire.prompts++; return new Promise(() => {});
            default: throw new Error("unexpected request: " + method);
          }
        },
        async notify(method: string) { if (method === "session/cancel") wire.cancels++; },
      },
    } as unknown as typeof link.conn;
    return link;
  });
  return { s, wire };
}

test("OpenCode effort follows its confirmed thought_level select, not its locked mode", async t => {
  const options = (v: string) => [model(), select("effort", v, "thought_level"), select("mode")];
  const { s, wire } = fake(t, options("a"));
  await s.start();
  wire.set = ({ value }) => ({ configOptions: options(value) });
  assert.equal(s.summary().effort, "a");
  await s.configure("effort", "b");
  assert.equal(s.summary().effort, "b");
  await assert.rejects(s.configure("mode", "b"), /read-only/);
});

test("pin response replaces session/new; mode and policy-shaped IDs stay locked", async t => {
  const mode = (v: string) => select("capability", v, "mode");
  const { s, wire } = fake(t, [mode("a"), model()], { mode: "b", sandboxArgs: { isolated: ["--private-flag"] } });
  wire.set = params => {
    assert.deepEqual(params, { sessionId, configId: "capability", value: "b" });
    return { configOptions: [mode("b"), select("thought_level"), select("permissionMode", "a", "model"),
      select("_approval-policy", "a", "model_config"), select("sandbox", "a", "model"), select("unknown")] };
  };
  await s.start();
  assert.equal(s.overview(true).sandbox, "isolated");
  assert.equal(s.settings()[0].current, "b");
  assert.deepEqual(s.settings().filter(c => c.writable).map(c => c.id), ["thought_level"]);
  for (const id of ["capability", "model", "permissionMode", "_approval-policy", "sandbox", "unknown"]) {
    await assert.rejects(s.configure(id, "a"), /read-only/);
  }
  assert.equal(wire.writes, 1);
  wire.sink.notify("session/update", { sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: "a" } });
  assert.equal(s.settings()[0].current, "a");
  await assert.rejects(s.send("never"), /pinned mode/i);
});

test("grouped values are bounded, sanitized and detached from the live offer", async t => {
  const grouped = { ...model(), name: "Model\n‮", description: "hidden metadata", options: [
    { group: "g", name: "Family", options: [{ name: "A", value: "a" }, { name: "XAI_API_KEY=secret123", value: "b" }] },
    { group: "h", name: "https://private.host", options: [{ name: "C", value: "vendor/c" }] },
  ] };
  const { s, wire } = fake(t, [grouped, { type: "boolean", id: "bool", currentValue: false },
    select("sk-abcdefghijklmnopqrstuv"), select("unsafe\n"), { ...select("bad"), options: [null] },
    { ...select("duplicate"), options: [model().options[0], model().options[0]] },
    { ...select("too_many"), options: Array(1000).fill({ name: "a", value: "a" }) },
    select("repeat"), select("repeat"), select("x".repeat(1000))], { sandboxEnv: "HIDE_ME" });
  await s.start();
  assert.equal(s.overview().sandbox, "isolated");
  const choices = s.settings();
  assert.equal(choices.length, 1);
  assert.deepEqual(choices[0].options.map(o => o.value), ["a", "b", "vendor/c"]);
  assert.match(choices[0].options[0].name, /Family.*A/);
  assert.doesNotMatch(JSON.stringify(choices), /secret123|private.host|hidden metadata|‮|\\n/);
  choices[0].options.push({ value: "injected", name: "extra" });
  await assert.rejects(s.configure("model", "injected"), /offered/);
  wire.update(Array(500).fill(model()));
  assert.deepEqual(s.settings(), []);
  wire.update({ model: "bogus" });
  assert.deepEqual(s.settings(), []);
  assert.equal(wire.writes, 0);
});

test("configuration reserves synchronously against both sends and other changes", async t => {
  const { s, wire } = fake(t, [model()]);
  await s.start();
  const before = s.configEpoch;
  const pending = Promise.withResolvers<unknown>();
  wire.set = params => {
    assert.deepEqual(params, { sessionId, configId: "model", value: "b" });
    return pending.promise;
  };
  const action = s.configure("model", "b");
  assert.ok(s.configEpoch > before);
  assert.equal(s.overview().canSend, false);
  await assert.rejects(s.send("one"), /in progress/);
  await assert.rejects(s.sendDirect("two"), /in progress/);
  await assert.rejects(s.configure("model", "a"), /in progress/);
  pending.resolve({ configOptions: [model("b"), select("effort", "a", "model_config")] });
  await action;
  assert.equal(s.settings()[0].current, "b");
  assert.equal(s.settings()[1].writable, true);
  assert.equal(wire.writes, 1);
  await s.sendDirect("go");
  await assert.rejects(s.configure("model", "a"), /running/);
});

test("only matching updates replace offers; conflicting or missing confirmations fail", async t => {
  const { s, wire } = fake(t, [model()]);
  await s.start();
  const before = s.configEpoch;
  wire.update([], "wrong");
  assert.equal(s.configEpoch, before);
  wire.set = () => ({ configOptions: [model()] });
  await assert.rejects(s.configure("model", "b"), /confirm/);
  wire.set = () => {
    wire.update([select("thought_level")]);
    return { configOptions: [model("b")] };
  };
  await assert.rejects(s.configure("model", "b"), /confirm/);
  assert.deepEqual(s.settings().map(o => o.id), ["thought_level"]);
  const epoch = s.configEpoch;
  wire.update([model()]);
  assert.ok(s.configEpoch > epoch);
  wire.set = () => ({});
  await assert.rejects(s.configure("model", "b"), /confirm/);
  assert.deepEqual(s.settings(), []);
});

test("resume without advertised options does not permanently lock an untouched default", async t => {
  const { s, wire } = fake(t, [model()]);
  await s.start();
  await wire.drop();
  await s.sendDirect("continue");
  assert.equal(wire.prompts, 1);
  assert.equal(wire.writes, 0);
  assert.equal(s.configNotice, undefined);
});

test("a reported change of default still requires explicit confirmation", async t => {
  const { s, wire } = fake(t, [model()]);
  await s.start();
  await wire.drop();
  wire.resume = { configOptions: [model("b")] };
  await assert.rejects(s.send("no"), /configuration changed/);
  assert.equal(wire.prompts, 0);
});

for (const resumed of ["same", "reset", "missing"]) {
  test("resume verifies a selected model before prompting: " + resumed, async t => {
    const { s, wire } = fake(t, [model()]);
    await s.start();
    wire.set = ({ value }) => ({ configOptions: [model(value)] });
    await s.configure("model", "b");
    const epoch = s.configEpoch;
    const previous = wire.sink;
    await wire.drop();
    assert.ok(s.configEpoch > epoch);
    assert.deepEqual(s.settings(), []);
    await assert.rejects(s.configure("model", "a"), /lost/);
    if (resumed !== "missing") wire.resume = { configOptions: [model(resumed === "same" ? "b" : "a")] };
    const sending = s.send("check");
    await assert.rejects(s.configure("model", "a"), /running/);
    if (resumed === "same") await sending;
    else {
      await assert.rejects(sending, /configuration/);
      assert.ok(s.configNotice);
      await assert.rejects(s.sendDirect("still blocked"), /configuration/);
      assert.equal(wire.prompts, 0);
      assert.equal(wire.writes, 1);
      if (resumed === "missing") wire.update([model()]);
      await s.configure("model", "a");
      await s.sendDirect("deliberate retry");
    }
    assert.equal(s.configNotice, undefined);
    assert.equal(wire.prompts, 1);
    previous.notify("session/update", { sessionId, update: { sessionUpdate: "config_option_update", configOptions: [] } });
    assert.equal(s.settings().length, 1);
  });
}

test("a matching update can confirm a change; later drift blocks a prompt", async t => {
  const { s, wire } = fake(t, [model()]);
  await s.start();
  wire.set = () => { wire.update([model("b")]); return {}; };
  await s.configure("model", "b");
  assert.equal(s.settings()[0].current, "b");
  wire.update([model()]);
  assert.equal(s.overview().canSend, false);
  await assert.rejects(s.send("never"), /configuration/);
  assert.equal(wire.prompts, 0);
});

test("late configuration result cannot revive a dropped link", async t => {
  const { s, wire } = fake(t, [model()]);
  await s.start();
  const pending = Promise.withResolvers<unknown>();
  wire.set = () => pending.promise;
  const change = s.configure("model", "b");
  await wire.drop();
  pending.resolve({ configOptions: [model("b")] });
  await assert.rejects(change, /closed/);
  assert.deepEqual(s.settings(), []);
  wire.resume = { configOptions: [model("b")] };
  await assert.rejects(s.sendDirect("never"), /configuration/);
  assert.equal(wire.prompts, 0);
});

test("configuration timeout discards the uncertain link and invalidates options", async t => {
  const { s, wire } = fake(t, [model()]);
  await s.start();
  const pending = Promise.withResolvers<unknown>();
  wire.set = () => pending.promise;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const change = s.configure("model", "b");
  const reserved = s.configEpoch;
  t.mock.timers.tick(60_000);
  await assert.rejects(change, /timed out/);
  t.mock.timers.reset();
  pending.resolve({ configOptions: [model("b")] });
  assert.equal(s.link, null);
  assert.deepEqual(s.settings(), []);
  assert.ok(s.configEpoch > reserved);
  await assert.rejects(s.send("never"), /configuration/);
  assert.equal(wire.prompts, 0);
});

test("turn, pending requests and cancellation advance epochs; close wakes waiters before cancel settles", async t => {
  const { s, wire } = fake(t, [model()]);
  await s.start();
  const idle = s.epoch;
  await s.send("go");
  const sent = s.epoch;
  assert.ok(sent > idle);
  const request = wire.sink.request("session/request_permission", { sessionId, toolCall: { title: "edit" }, options: [{ kind: "reject_once", optionId: "r", name: "Reject" }] });
  const asked = s.epoch;
  assert.ok(asked > sent);
  assert.equal((await s.wait(0))?.status, "needs_input");
  s.reply("reject");
  await request;
  const answered = s.epoch;
  assert.ok(answered > asked);
  const pending = Promise.withResolvers<void>();
  t.mock.method(s.link!, "cancel", () => pending.promise);
  const waiting = s.wait(1000);
  const closing = s.close("user");
  assert.ok(s.epoch > answered);
  assert.equal((await waiting)?.status, "closed");
  pending.reject(new Error("delayed cancel"));
  await closing;
  assert.notEqual(s.turn?.stopReason, "lost");
  assert.match(readFileSync(s.transcript.path, "utf8"), /User cancelled the turn/);
});

const specialist = { specialist: true, mode: "a" } as const;
for (const [name, raw] of Object.entries({
  changed: [select("mode", "b")], omitted: [model()], duplicate: [select("mode"), select("other", "a", "mode")],
  oversized: [select("mode", "b"), ...Array.from({ length: 16 }, (_, i) => select("s" + i))],
  malformed: [{ ...select("mode"), options: null }], current: null,
})) test("specialist cancels and latches " + name + " mode evidence, including after a restore", async t => {
  const { s, wire } = fake(t, [select("mode"), model()], specialist);
  await s.start();
  assert.equal(s.settings().some(c => c.writable), false);
  await assert.rejects(s.configure("model", "b"), /read-only/);
  await s.sendDirect("inspect");
  const request = await wire.sink.request("session/request_permission", { sessionId });
  assert.deepEqual(request, { outcome: { outcome: "cancelled" } });
  assert.equal(s.pending, null);
  wire.update([select("mode")]);
  assert.equal(s.status(), "running");
  if (raw) wire.update(raw);
  else wire.sink.notify("session/update", { sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: "b" } });
  wire.update([select("mode")]);
  assert.equal(wire.cancels, 1);
  assert.equal(s.status(), "lost");
  assert.equal(s.link, null);
  assert.equal(s.overview().canSend, false);
  await assert.rejects(s.sendDirect("never"), /pinned mode/);
  await assert.rejects(s.send("never"), /pinned mode/);
  assert.equal(wire.prompts, 1);
});

test("specialist startup requires an advertised mode even on resume", async t => {
  const { s, wire } = fake(t, [select("mode")], specialist);
  await s.start();
  await wire.drop();
  await assert.rejects(s.sendDirect("never"), /specialist/i);
  assert.equal(wire.prompts, 0);
});

for (const early of [true, false]) test("specialist rejects " + (early ? "pre-ID mode notifications" : "missing mode"), async t => {
  const { s, wire } = fake(t, early ? [select("mode")] : [model()], specialist);
  wire.early = early;
  await assert.rejects(s.start());
  assert.equal(s.link, null);
  assert.equal(wire.prompts, 0);
});

for (const mode of ["a", undefined]) test("independent sandbox or approval controls invalidate restricted sessions · " + (mode || "Grok"), async t => {
  const initial = mode ? [select("mode")] : [model()];
  const { s, wire } = fake(t, initial, { specialist: true, mode });
  await s.start();
  wire.update(initial);
  assert.equal(s.overview().canSend, true);
  wire.update([...initial, select("sandbox", "danger-full-access"), select("approval_policy", "never")]);
  await assert.rejects(s.sendDirect("never"), /pinned mode/);
  assert.equal(wire.prompts, 0);
});

test("Codex planning preference is separate from its restricted access mode", async t => {
  const initial = [select("mode"), select("collaboration_mode", "default")];
  const { s, wire } = fake(t, initial, specialist);
  await s.start();
  wire.update([select("mode"), select("collaboration_mode", "plan")]);
  assert.equal(s.overview().canSend, true);
  wire.update([select("mode"), select("collaboration_mode", "danger-full-access")]);
  await assert.rejects(s.sendDirect("never"), /pinned mode/);
});

const autoMode = (currentValue: string, offered: string[]) => ({ ...select("mode", currentValue),
  options: offered.map(value => ({ value, name: value })) });
const agyModes = ["default", "accept-edits", "auto", "plan"];

test("agy refuses an explicit catalog without Auto before any mode write or prompt", async t => {
  const { s, wire } = fake(t, [autoMode("default", ["default", "accept-edits", "plan"])], { mode: "auto" }, "agy");
  await assert.rejects(s.start(), /agy did not offer Auto.*No fallback/);
  assert.equal(wire.writes, 0);
  assert.equal(wire.prompts, 0);
  assert.equal(s.link, null);
});

test("agy confirms the advertised Auto mode, then fails closed if it disappears on resume", async t => {
  const { s, wire } = fake(t, [autoMode("default", agyModes)], { mode: "auto" }, "agy");
  wire.set = params => {
    assert.equal(params.value, "auto");
    return { configOptions: [autoMode("auto", agyModes)] };
  };
  await s.start();
  assert.equal(s.summary().mode, "auto");
  assert.equal(s.settings()[0].writable, false);
  await wire.drop();
  wire.resume = { configOptions: [autoMode("default", ["default", "plan"])] };
  await assert.rejects(s.send("never"), /agy did not offer Auto/);
  assert.equal(wire.writes, 1);
  assert.equal(wire.prompts, 0);
});

test("agy accepts grouped Auto and still checks the returned mode", async t => {
  const mode = autoMode("default", agyModes);
  const { s, wire } = fake(t, [{ ...mode, options: [{ group: "access", name: "Access", options: mode.options }] }], { mode: "auto" }, "agy");
  wire.set = () => ({ configOptions: [mode] });
  await assert.rejects(s.start(), /kept mode/);
  assert.equal(wire.writes, 1);
  assert.equal(wire.prompts, 0);
});

for (const reply of [undefined, [autoMode("auto", agyModes)]]) {
  test("agy latches an early refusal for the new session · catalog returned " + !!reply, async t => {
    const { s, wire } = fake(t, reply, { mode: "auto" }, "agy");
    wire.beforeCatalog = () => {
      wire.update([autoMode("default", ["default", "plan"])]);
      wire.update([autoMode("auto", agyModes)]);
      wire.update([autoMode("auto", agyModes)], "other");
    };
    await assert.rejects(s.start(), /did not offer Auto/);
    assert.deepEqual([wire.writes, wire.legacy, wire.prompts], [0, 0, 0]);
  });
}

test("agy ignores a foreign refusal and still checks the matching early resume update", async t => {
  const { s, wire } = fake(t, [autoMode("auto", agyModes)], { mode: "auto" }, "agy");
  wire.beforeCatalog = () => wire.update([autoMode("default", ["default"])], "other");
  await s.start();
  assert.equal(s.summary().mode, "auto");
  await wire.drop();
  wire.beforeCatalog = () => wire.update([autoMode("default", ["default", "plan"])]);
  await assert.rejects(s.send("never"), /did not offer Auto/);
  assert.deepEqual([wire.writes, wire.legacy, wire.prompts], [0, 0, 0]);
});

test("agy requires a fresh config confirmation on catalog-free resume, not the prior mode", async t => {
  const { s, wire } = fake(t, [autoMode("auto", agyModes)], { mode: "auto" }, "agy");
  await s.start();
  await wire.drop();
  wire.set = () => ({ configOptions: [autoMode("default", agyModes)] });
  await assert.rejects(s.send("never"), /kept mode/);
  assert.deepEqual([wire.writes, wire.legacy, wire.prompts], [1, 0, 0]);
});

test("agy does not use the silent legacy setter after receiving a partial resume catalog", async t => {
  const { s, wire } = fake(t, [autoMode("auto", agyModes)], { mode: "auto" }, "agy");
  await s.start();
  await wire.drop();
  wire.resume = { configOptions: [model()] };
  await assert.rejects(s.send("never"), /incomplete or conflicting/);
  assert.deepEqual([wire.writes, wire.legacy, wire.prompts], [0, 0, 0]);
});

const legacyAuto = { currentModeId: "default", availableModes: agyModes.map(id => ({ id, name: id })) };

for (const confirm of [false, true]) {
  test("agy requires evidence after a legacy Auto switch · confirmed " + confirm, async t => {
    const { s, wire } = fake(t, undefined, { mode: "auto" }, "agy");
    wire.modes = legacyAuto;
    if (confirm) wire.onLegacy = () => wire.mode("auto");
    if (confirm) await s.start();
    else await assert.rejects(s.start(), /incomplete or conflicting/);
    assert.deepEqual([wire.writes, wire.legacy, wire.prompts], [0, 1, 0]);
  });
}

test("agy rejects ambiguous config even with a valid legacy mode list", async t => {
  const mode = autoMode("default", agyModes);
  const { s, wire } = fake(t, [mode, { ...mode, id: "policy" }], { mode: "auto" }, "agy");
  wire.modes = legacyAuto;
  await assert.rejects(s.start(), /incomplete or conflicting/);
  assert.deepEqual([wire.writes, wire.legacy, wire.prompts], [0, 0, 0]);
});

test("agy binds early current mode to the actual session before attempting a write", async t => {
  const { s, wire } = fake(t, [autoMode("default", agyModes)], { mode: "auto" }, "agy");
  wire.beforeCatalog = () => wire.mode("plan");
  await assert.rejects(s.start(), /incomplete or conflicting/);
  assert.deepEqual([wire.writes, wire.legacy, wire.prompts], [0, 0, 0]);
});

test("agy confirms an early-only config when a current-mode notification precedes the setter reply", async t => {
  const { s, wire } = fake(t, undefined, { mode: "auto" }, "agy");
  wire.beforeCatalog = () => {
    wire.mode("plan", "other");
    wire.update([autoMode("default", agyModes)]);
  };
  wire.set = () => {
    wire.mode("auto");
    return { configOptions: [autoMode("auto", agyModes), model()] };
  };
  await s.start();
  assert.equal(s.summary().mode, "auto");
  assert.equal(s.summary().model, "a");
  assert.deepEqual([wire.writes, wire.legacy, wire.prompts], [1, 0, 0]);
});

for (const conflict of ["update", "reply", "current"]) {
  test("agy cannot erase contradictory mode evidence during pin · " + conflict, async t => {
    const { s, wire } = fake(t, [autoMode("default", agyModes)], { mode: "auto" }, "agy");
    const yes = autoMode("auto", agyModes), no = autoMode("default", ["default"]);
    wire.set = () => {
      if (conflict === "current") wire.mode("plan");
      if (conflict === "update") wire.update([no]);
      wire.update([yes]);
      return { configOptions: conflict === "reply" ? [yes, no] : [yes] };
    };
    await assert.rejects(s.start(), /incomplete or conflicting/);
    assert.deepEqual([wire.writes, wire.legacy, wire.prompts], [1, 0, 0]);
  });
}

test("agy cannot send after an unconfirmed settings reply erases mode information", async t => {
  const { s, wire } = fake(t, [model(), autoMode("auto", agyModes)], { mode: "auto" }, "agy");
  await s.start();
  wire.set = () => ({});
  await assert.rejects(s.configure("model", "b"), /did not confirm/);
  await assert.rejects(s.send("never"), /Pinned mode changed/);
  assert.equal(wire.prompts, 0);
});

for (const [agent, mode, other] of [["codex", "read-only", "agent-full-access"], ["muse", "onRequest", "allowAll"], ["agy", "plan", "auto"]]) {
  const catalog = (current: string) => [autoMode(current, [mode, other])];
  for (const phase of ["new", "resume"]) test(agent + " · conflicting early access on " + phase + " blocks dispatch", async t => {
    const { s, wire } = fake(t, catalog(mode), { mode }, agent);
    if (phase === "resume") {
      await s.start();
      await wire.drop();
      wire.resume = { configOptions: catalog(mode) };
    }
    wire.beforeCatalog = () => wire.update(catalog(other));
    await assert.rejects(phase === "new" ? s.start() : s.send("never"), /permission mode/);
    assert.deepEqual([wire.writes, wire.legacy, wire.prompts], [0, 0, 0]);
  });
  test(agent + " · silent legacy access switches never confirm a selectable permission", async t => {
    const { s, wire } = fake(t, undefined, { mode }, agent);
    wire.modes = { currentModeId: other, availableModes: [mode, other].map(id => ({ id, name: id })) };
    await assert.rejects(s.start(), /permission mode/);
    assert.deepEqual([wire.writes, wire.legacy, wire.prompts], [0, 1, 0]);
  });
  test(agent + " · changed permission during setter stays invalid after restore", async t => {
    const { s, wire } = fake(t, catalog(other), { mode }, agent);
    wire.set = () => {
      wire.mode(other);
      wire.mode(mode);
      return { configOptions: catalog(mode) };
    };
    await assert.rejects(s.start(), /permission mode/);
    assert.deepEqual([wire.writes, wire.legacy, wire.prompts], [1, 0, 0]);
  });
}
