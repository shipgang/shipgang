import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { build } from "esbuild";

const root = join(import.meta.dirname, "..");
// Resolve the hook's host-style extensionless imports without a live Claude session.
const source = await build({ entryPoints: [join(root, "plugin/hooks/reports.ts")], bundle: true, format: "esm", write: false,
  plugins: [{ name: "fake-engine", setup(builder) {
    builder.onResolve({ filter: /^claude-code$/ }, () => ({ path: "claude-code", namespace: "mock" }));
    builder.onLoad({ filter: /.*/, namespace: "mock" }, () => ({ contents:
      "export const atom = () => null, read = $ => $.plan, update = ($, _, change) => $.plan = change($.plan);" }));
  } }],
});
const { beginReport, reportHooks, resetReports, trackNative } = await import("data:text/javascript;base64," + Buffer.from(source.outputFiles[0].contents).toString("base64"));

const receipt = { slot: "reviewer", launch: "launch", type: "shipgang:inspector", cwd: "/project", description: "Team · Reviewer-test",
  since: 120, until: 130, report: true };
const inspector = { cwd: receipt.cwd, description: receipt.description, id: "review", startTime: 123, taskStatus: "running", spawnedBy: "shipgang", kind: "local_agent", type: "shipgang:inspector" };
const instance = "7900c180-678d-4f3a-b807-b82416c03068";
function fixture(t) {
  const hooks = {};
  reportHooks((name, ...args) => { hooks[name] = args.at(-1); });
  const calls = [], notices = [], timers = new Set();
  const $ = {
    plan: { attempts: { reviewer: { launch: receipt.launch, agent: "claude", result: "started" } } },
    agent: { list: t.mock.fn(async () => [inspector]) },
    clock: { after(_, expire) { timers.add(expire); return { cancel() { timers.delete(expire); } }; } },
    plugin: { root: join(root, "plugin") },
    process: { run: async (args, init) => { calls.push({ args, init }); return { stdout: instance, exitCode: 0 }; } },
    ui: { toast(message) { notices.push(message); } },
  };
  const end = resetReports;
  t.after(end);
  const complete = async (fields = {}, engine = $) => {
    const event = { agentId: inspector.id, answer: "# Findings", reason: "answer", isAborted: false, ...fields };
    assert.equal(await hooks["turn.complete"](engine, event, e => e), event);
  };
  return { $, calls, notices, timers, complete, end };
}

for (const fast of [false, true]) test("native report opt-in saves exactly once, completion " + (fast ? "before" : "after") + " launch receipt", async t => {
  const { $, calls, notices, complete, timers } = fixture(t);
  const engine = { ...$ };
  await complete({ agentId: undefined });
  await complete({ agentId: "unrelated" });
  assert.equal($.agent.list.mock.callCount(), 0);
  const finish = beginReport();
  if (fast) await complete();
  assert.equal(calls.length, 0);
  await trackNative($, inspector.id, receipt);
  finish();
  if (!fast) await complete({}, engine);
  assert.equal(timers.size, 0);
  assert.equal((fast ? $ : engine).plan.attempts.reviewer.report, "reports/" + instance + ".md");
  assert.equal((fast ? engine : $).plan.attempts.reviewer.report, undefined);
  await trackNative($, inspector.id, receipt);
  await complete({ answer: "later turn" });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ["node", join(root, "plugin/dist/report.mjs")]);
  assert.equal(calls[0].init.stdin, "# Findings");
  assert.equal(notices.length, 1);
  assert.ok(notices[0].endsWith("reports/" + instance + ".md"));
});

test("overlapping launches discard unclaimed answers and reject stale, foreign, nested or non-reader identities", async t => {
  const { $, calls, complete } = fixture(t);
  const a = beginReport(), b = beginReport();
  a(); a();
  await complete({ answer: "unclaimed" });
  b();
  await trackNative($, inspector.id, receipt);
  assert.equal(calls.length, 0);
  $.agent.list = async () => [{ ...inspector, startTime: 321 }];
  await complete();
  for (const [i, change] of [{ spawnedBy: "other" }, { parentId: "child" }, { kind: "in_process_teammate" },
    { type: "shipgang:isolated-builder" }, { taskStatus: "killed" }].entries()) {
    const id = String(i);
    $.agent.list = async () => [{ ...inspector, id, ...change }];
    await trackNative($, id, receipt);
    await complete({ agentId: id });
  }
  assert.deepEqual(calls, []);
});

test("native cancellation, refusal, error, no answer and lost helper receipts never produce a false success or retry", async t => {
  const { $, calls, notices, complete, end } = fixture(t);
  for (const change of [{ reason: "error" }, { reason: "refusal" }, { isAborted: true }, { answer: " " }]) {
    await trackNative($, inspector.id, receipt);
    await complete(change);
    await end();
  }
  assert.deepEqual(calls, []);
  $.process.run = async () => { calls.push("sent"); throw new Error("private path"); };
  await trackNative($, inspector.id, receipt);
  await complete();
  await complete();
  assert.deepEqual(calls, ["sent"]);
  assert.equal(notices.length, 5);
  assert.ok(notices.slice(0, 4).every(message => message.startsWith("Report not saved")));
  assert.match(notices[4], /^Report unconfirmed/);
  assert.doesNotMatch(notices[4], /private/);
});

test("native verification times out and cannot attach to a later or duplicate completion", async t => {
  const { $, timers, complete, calls, notices } = fixture(t);
  await trackNative($, inspector.id, receipt);
  const lookup = Promise.withResolvers();
  $.agent.list = async () => lookup.promise;
  const late = complete();
  await complete({ answer: "duplicate" });
  assert.equal(timers.size, 1);
  for (const expire of timers) expire();
  await late;
  lookup.resolve([inspector]);
  assert.equal(calls.length, 0);
  assert.equal(notices.length, 1);
});

for (const taskStatus of ["completed", "running"]) test("native timeout clears " + taskStatus + " reports once without capturing a later answer", async t => {
  const { $, calls, complete, timers } = fixture(t);
  $.agent.list = async () => [{ ...inspector, taskStatus }];
  const schedule = $.clock.after;
  let timeout;
  $.clock.after = (ms, fn) => { timeout = ms; return schedule(ms, fn); };
  await trackNative($, inspector.id, receipt);
  assert.equal(timers.size, 1);
  if (taskStatus === "completed") assert.equal(timeout, 30_000);
  else assert.ok(Number.isFinite(timeout) && timeout > 30_000);
  for (const expire of timers) await expire();
  await complete();
  assert.deepEqual(calls, []);
  assert.equal($.plan.attempts.reviewer.report, "Not saved · check /tasks");
});

for (const finishFirst of [true, false]) test("late roster binds exact Map and report identity, completion first: " + finishFirst, async t => {
  const { $, timers, calls, complete } = fixture(t);
  $.agent.list = async () => [{ ...inspector, id: "other" }];
  const tick = async () => {
    const [expire] = timers;
    timers.delete(expire);
    await expire();
  };
  await trackNative($, inspector.id, receipt);
  await tick();
  assert.equal($.plan.attempts.reviewer.report, undefined);
  $.agent.list = async () => [inspector];
  if (finishFirst) await complete();
  await tick();
  assert.equal($.plan.attempts.reviewer.nativeKey, "native:123:review");
  await complete();
  assert.equal($.plan.attempts.reviewer.report, "reports/" + instance + ".md");
  assert.equal(calls.length, 1);
  assert.equal(timers.size, 0);
});

for (const when of ["before spawn receipt", "before roster", "during recheck"]) test("keeps one completion " + when + " until verified", async t => {
  const { $, timers, calls, complete } = fixture(t);
  const finish = beginReport();
  const lookup = Promise.withResolvers();
  let reads = 0;
  $.agent.list = async () => ++reads <= (when === "before spawn receipt" ? 2 : 1) ? [] : lookup.promise;
  if (when === "before spawn receipt") await complete();
  await trackNative($, inspector.id, receipt);
  finish();
  if (when === "before roster") await complete();
  const [expire] = timers;
  timers.delete(expire);
  const checking = expire();
  if (when === "during recheck") await complete();
  await complete({ answer: "duplicate" });
  assert.equal(calls.length, 0);
  assert.equal($.plan.attempts.reviewer.nativeKey, undefined);
  lookup.resolve([{ ...inspector, taskStatus: "completed" }]);
  await checking;
  assert.equal($.plan.attempts.reviewer.nativeKey, "native:123:review");
  assert.equal($.plan.attempts.reviewer.report, "reports/" + instance + ".md");
  assert.deepEqual(calls.map(c => c.init.stdin), ["# Findings"]);
  assert.equal(timers.size, 0);
});

test("delayed identity refuses conflicts and stops after two rechecks", async t => {
  const { $, calls, complete, timers, end } = fixture(t);
  for (const change of [null, { cwd: "/other" }, { description: "unrelated" }, { startTime: 119 }, { startTime: 131 }, { spawnedBy: "other" }]) {
    let reads = 0;
    $.agent.list = async () => ++reads > 1 && change ? [{ ...inspector, ...change }] : [];
    await trackNative($, inspector.id, receipt);
    await complete();
    for (const expire of timers) { timers.delete(expire); await expire(); }
    assert.equal(reads, change ? 2 : 3);
    $.agent.list = async () => [inspector];
    await complete();
    assert.equal($.plan.attempts.reviewer.nativeKey, undefined);
    assert.equal($.plan.attempts.reviewer.report, "Not saved · check /tasks");
    assert.equal(calls.length, 0);
    end();
  }
});

test("nonzero helper exit rejects even a valid-looking path", async t => {
  const { $, notices, complete } = fixture(t);
  $.process.run = async () => ({ exitCode: 1, stdout: instance });
  const finish = beginReport();
  await complete();
  await trackNative($, inspector.id, receipt);
  finish();
  await complete();
  assert.equal($.plan.attempts.reviewer.report, "Not saved · check /tasks");
  assert.match(notices[0], /^Report not saved/);
});

test("an early completion still being verified when tracking is armed receives the completion engine", async t => {
  const { $, calls, complete, timers } = fixture(t);
  const lookup = Promise.withResolvers();
  const engine = { ...$, agent: { list: () => lookup.promise } };
  const finish = beginReport();
  const checking = complete({}, engine);
  await trackNative($, inspector.id, receipt);
  finish();
  lookup.resolve([inspector]);
  await checking;
  assert.equal(timers.size, 0);
  assert.equal(calls.length, 1);
  assert.equal(engine.plan.attempts.reviewer.report, "reports/" + instance + ".md");
  assert.equal($.plan.attempts.reviewer.report, undefined);
});

for (const stale of [null, { cwd: "/foreign" }, { startTime: 124 }]) test("pre-receipt read finishes after verified recheck: " + JSON.stringify(stale), async t => {
  const { $, calls, complete, timers } = fixture(t);
  const lookup = Promise.withResolvers();
  const finish = beginReport();
  const checking = complete({}, { ...$, agent: { list: () => lookup.promise } });
  $.agent.list = async () => [];
  await trackNative($, inspector.id, receipt);
  finish();
  $.agent.list = async () => [inspector];
  const [olderReadDeadline, expire] = timers;
  assert.ok(olderReadDeadline && expire);
  timers.delete(expire);
  await expire();
  assert.equal($.plan.attempts.reviewer.nativeKey, "native:123:review");
  assert.equal(calls.length, 0);
  lookup.resolve(stale ? [{ ...inspector, ...stale }] : []);
  await checking;
  await complete({ answer: "later turn" });
  assert.deepEqual(calls.map(c => c.init.stdin), stale ? [] : ["# Findings"]);
  assert.equal(timers.size, 0);
});

test("a later launch in the same slot never receives an earlier receipt", async t => {
  const { $, complete, calls } = fixture(t);
  await trackNative($, inspector.id, receipt);
  $.plan.attempts.reviewer.launch = "new-launch";
  await complete();
  assert.equal(calls.length, 1);
  assert.equal($.plan.attempts.reviewer.report, undefined);
});

test("the installed native helper needs no node_modules, takes no file name, and rejects symlinked homes", t => {
  const folder = mkdtempSync(join(tmpdir(), "shipgang report install "));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const dist = join(folder, "dist");
  mkdirSync(dist);
  const helper = join(dist, "report.mjs");
  copyFileSync(join(root, "plugin/dist/report.mjs"), helper);
  const run = home => spawnSync(process.execPath, [helper, "../../other"], {
    cwd: folder, env: { HOME: folder, SHIPGANG_HOME: home }, encoding: "utf8", timeout: 5000,
    input: "# Result\nTOKEN=secret\n../../other.md",
  });
  const home = join(folder, "native");
  const result = run(home);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout.trim(), /^[a-f0-9-]{36}$/);
  const report = join(home, "reports", result.stdout.trim() + ".md");
  assert.equal(statSync(report).mode & 0o777, 0o600);
  assert.equal(readFileSync(report, "utf8"), "# Result\nTOKEN=[redacted]\n../../other.md");
  const alias = join(folder, "alias");
  symlinkSync(home, alias);
  for (const unsafe of [alias, join(alias, "other")]) {
    const denied = run(unsafe);
    assert.equal(denied.status, 1);
    assert.doesNotMatch(denied.stderr, /secret|alias/);
  }
  assert.deepEqual(readdirSync(home), ["reports"]);
  assert.equal(readdirSync(join(home, "reports")).length, 1);
});
