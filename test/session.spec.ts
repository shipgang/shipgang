// Offline Session state-machine tests against test/fake-agent.mjs (no Grok, no tokens).
import { fileURLToPath } from "node:url";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { randomBytes } from "node:crypto";
import { Commands } from "../src/turns/commands.ts";

process.env.SHIPGANG_HOME = mkdtempSync(join(tmpdir(), "sg-test-"));
process.env.SHIPGANG_START_TIMEOUT_MS = "1500";
const { Session } = await import("../src/session.ts");
const { render } = await import("../src/mcp/results.ts");

const fake = fileURLToPath(new URL("./fake-agent.mjs", import.meta.url));
const cwd = mkdtempSync(join(tmpdir(), "sg-cwd-"));
// A unique argv tag lets each test count only its own fake processes.
const newTag = () => randomBytes(4).toString("hex");
const agents: ChildProcess[] = [];
function trackChild(message: unknown) {
  const { process: child } = message as { process: ChildProcess };
  child.once("spawn", () => {
    if (child.spawnargs[1] === fake) agents.push(child);
  });
}
subscribe("child_process", trackChild);
after(() => { unsubscribe("child_process", trackChild); });

function procs(tag: string) {
  const matches = agents.filter(child => child.spawnargs[2] === tag);
  assert.ok(matches.length, "no matching fixture spawn observed");
  return matches.filter(child => child.exitCode === null && child.signalCode === null).length;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Close everything even when an assertion fails, or a live fake agent keeps the test process running.
const opened: InstanceType<typeof Session>[] = [];
after(() => Promise.allSettled(opened.map((s) => s.close())));
function open(mode: string, tag = newTag(), extra: Record<string, unknown> = {}, sandbox?: string) {
  const s = new Session("fake", { command: process.execPath, args: [fake, tag], env: { FAKE_MODE: mode }, ...extra }, cwd, sandbox);
  opened.push(s);
  return s;
}

for (const mode of ["bad-stop", "prompt-error"]) {
  test(mode + " is not a successful turn", async () => {
    const s = open(mode);
    await s.start();
    await s.send("go");
    const snap = await s.wait(3000);
    assert.equal(snap?.status, "failed");
    assert.ok(snap?.error);
    assert.equal(s.overview().status, "failed");
    await s.close();
  });
}

test("turn: text, streamed tool output, usage from turn_completed", async () => {
  const s = open("normal");
  await s.start();
  await s.send("go");
  const snap = await s.wait(5000);
  assert.equal(snap!.status, "done");
  assert.equal(snap!.text, "Hello\ndone");
  assert.deepEqual(snap!.usage, { inputTokens: 111, outputTokens: 22 }); // settled by prompt_complete, before the reply
  assert.deepEqual(snap!.activity, ["✓ Execute `npm test`"]);
  await s.close();
  const log = readFileSync(s.transcript.path, "utf8");
  assert.match(log, /⚙ execute {2}run_terminal_command {2}— npm test\n {4}│ line1\n {4}│ line2\n/);
  assert.match(log, / {2}✓ Execute `npm test`\n {4}│ ok\n/);
  assert.match(log, /■ end_turn · [\d.]+s · tokens in 111 \/ out 22/);
  assert.match(log, /agent: fake fake-1/);
  assert.equal(statSync(s.transcript.path).mode & 0o777, 0o600);
});

test("the pane never drains agent_wait or reads agent text", async () => {
  const s = open("normal");
  await s.start();
  await s.send("private brief");
  await sleep(150);
  for (let i = 0; i < 2; i++) {
    const row = s.overview();
    assert.deepEqual(row.recent, ["✓ Execute `npm test`"]);
    assert.doesNotMatch(JSON.stringify(row), /private brief|Hello|line2/);
  }
  const snap = await s.wait(3000);
  assert.equal(snap!.text, "Hello\ndone");
  assert.deepEqual(snap!.activity, s.overview().recent);
  s.transcript.tool({ toolCallId: "after", title: "background work", status: "pending" });
  assert.equal(s.overview().recent[0], "→ background work");
  await s.close();
});

test("sandboxArgs are appended and mode is pinned on start and on resume", async () => {
  const s = open("report", newTag(), { mode: "default", sandboxArgs: { terminal: ["--sandbox"], off: [] } }, "terminal");
  await s.start();
  assert.equal(s.sandboxLabel(), "terminal (args: --sandbox)");
  await s.send("go");
  assert.match((await s.wait(3000))!.text, /^modes=default argv=--sandbox$/);
  s.link!.child!.kill("SIGKILL");
  await sleep(200);
  await s.send("again"); // new process: resume, then set_mode again
  assert.match((await s.wait(3000))!.text, /^modes=default argv=--sandbox$/);
});

test("mode is pinned through the mode config option when the agent offers one", async () => {
  const s = open("config-mode", newTag(), { mode: "full" });
  await s.start();
  await s.send("go");
  assert.match((await s.wait(3000))!.text, /^modes=config:mode=full argv=$/);
});

test("a resume without configOptions pins the mode again on the new process", async () => {
  const s = open("config-mode", newTag(), { mode: "full" });
  await s.start();
  s.link!.child!.kill("SIGKILL");
  await sleep(200);
  await s.send("go");
  assert.match((await s.wait(3000))!.text, /^modes=config:mode=full argv=$/);
});

test("a dedicated worker is never addressable as a manager session", async t => {
  const { Fleet } = await import("../src/mcp/fleet.ts");
  const fleet = new Fleet({ fixture: { command: process.execPath, args: [fake] } });
  t.after(() => fleet.shutdown());
  const worker = fleet.startWorker("fixture", cwd);
  await worker.ready;
  const s = worker.session;
  assert.equal(fleet.sessions.size, 0);
  for (const key of [s.id, s.shortId, s.id.slice(0, 10)]) {
    assert.throws(() => fleet.need(key, true));
    assert.throws(() => fleet.exact(key, "any"));
    await assert.rejects(fleet.send(key, "never"));
  }
  await assert.rejects(fleet.create({ agent: "fixture", cwd }, "user"), /already in use/);
  assert.equal(s.turn, null);
  await worker.close();
  const ordinary = await fleet.create({ agent: "fixture", cwd }, "claude");
  const collision = fleet.startWorker("fixture", cwd);
  await assert.rejects(collision.ready, /already in use/);
  await collision.close();
  assert.equal(fleet.need(ordinary.id), ordinary);
  assert.equal(fleet.history.length, 0);
});

test("worker presence follows unsolicited requests and disconnects without sharing details or resuming", async t => {
  const { Fleet } = await import("../src/mcp/fleet.ts");
  const { TeamWorkers } = await import("../src/mcp/team-workers.ts");
  const fleet = new Fleet({
    idle: { command: process.execPath, args: [fake], env: { FAKE_ID: "idle-session" } },
    request: { command: process.execPath, args: [fake], mode: "default", env: { FAKE_MODE: "idle-request", FAKE_ID: "request-session" } },
  });
  const launches = t.mock.method(fleet, "startWorker");
  const pool = new TeamWorkers(fleet);
  t.after(() => pool.shutdown());
  const ref = { board: "presence", epoch: 1, revision: 0 };
  const current = { ...ref, mode: "owner" as const, cwd, unread: 0, latest: 0 };
  const start = async (agent: string) => {
    const launch = pool.snapshot(current, true).launch!;
    await pool.perform({ ...ref, op: "start_worker", agent, launch }, current);
    const worker = launches.mock.calls.at(-1)!.result!;
    await worker.ready;
    return worker.session;
  };
  const idle = await start("idle");
  assert.equal(pool.snapshot(current, false).rows[0].state, "idle");
  const link = idle.link!;
  assert.ok(link.child!.kill("SIGKILL"));
  await link.closed;
  const offline = pool.snapshot(current, false).rows[0];
  assert.equal(offline.state, "offline");
  assert.equal(idle.link, null);
  const requesting = await start("request");
  const deadline = Date.now() + 3000;
  while (!requesting.pending && Date.now() < deadline) await sleep(10);
  assert.ok(requesting.pending);
  const row = pool.snapshot(current, false).rows[1];
  assert.equal(row.state, "unavailable");
  assert.match(row.reason!, /requested input/);
  assert.doesNotMatch(JSON.stringify(row), /private fixture action/);
  await pool.perform({ ...ref, op: "close_worker", instance: row.instance }, current);
  assert.equal(requesting.pending, null);
  assert.equal(launches.mock.callCount(), 2);
  assert.equal(pool.snapshot(current, false).rows[0].state, "offline");
});

for (const mode of ["hang-init", "hang-new"]) {
  test("closing a worker interrupts " + mode + " without waiting for the ACP timeout", async t => {
    const { Fleet } = await import("../src/mcp/fleet.ts");
    const tag = newTag();
    const fleet = new Fleet({ fixture: { command: process.execPath, args: [fake, tag], env: { FAKE_MODE: mode } } });
    t.after(() => fleet.shutdown());
    const worker = fleet.startWorker("fixture", cwd);
    const cancelled = assert.rejects(worker.ready);
    await sleep(160);
    assert.equal(procs(tag), 1);
    await Promise.all([worker.close(), fleet.shutdown(), cancelled]);
    assert.equal(procs(tag), 0);
    assert.equal(worker.session.link, null);
  });
}

test("closing during a reconnect leaves no agent running", async () => {
  const tag = newTag();
  const s = open("slow-resume", tag);
  await s.start();
  s.link!.child!.kill("SIGKILL");
  await sleep(200);
  // Close before the respawned agent has even answered initialize: the window where close finds no link.
  const sending = s.send("go");
  await s.close();
  await assert.rejects(sending, /closed/);
  await sleep(300);
  assert.equal(procs(tag), 0);
});

test("an agent that ignores the mode config option fails the start", async () => {
  const s = open("config-stuck", newTag(), { mode: "full" });
  await assert.rejects(s.start(), /kept mode "default" after asking for "full"/);
});

test("a failed set_mode fails the start and kills the agent", async () => {
  const tag = newTag();
  const s = open("set-mode-fail", tag, { mode: "default" });
  await assert.rejects(s.start(), /unknown mode/);
  await sleep(200);
  assert.equal(procs(tag), 0);
});

for (const [mode, step] of [["hang-init", "initialize"], ["hang-new", "session/new"]]) {
  test(`hung ${step} ends at the start timeout, names the setting and kills the agent`, async () => {
    const tag = newTag();
    const s = open(mode, tag);
    await assert.rejects(s.start(), new RegExp(step + " timed out after 1500 ms\\. If the agent needs longer .* set SHIPGANG_START_TIMEOUT_MS"));
    await sleep(200);
    assert.equal(procs(tag), 0);
  });
}

test("hung session/resume ends at the start timeout, names the setting and kills the agent", async () => {
  const tag = newTag();
  const s = open("hang-resume", tag);
  await s.start();
  s.link!.child!.kill("SIGKILL");
  await sleep(200);
  await assert.rejects(s.send("go"), /session\/resume timed out after 1500 ms\. If the agent needs longer .* set SHIPGANG_START_TIMEOUT_MS/);
  await sleep(200);
  assert.equal(procs(tag), 0);
});

test("a transcript that lost output is flagged for the pane's row and History, beside the plain path", async t => {
  const { Fleet } = await import("../src/mcp/fleet.ts");
  const fleet = new Fleet({ fixture: { command: process.execPath, args: [fake] } });
  t.after(() => fleet.shutdown());
  const s = await fleet.create({ agent: "fixture", cwd }, "claude");
  const { path } = s.transcript;
  assert.equal(s.overview().transcriptIncomplete, undefined);
  // A directory in the file's place fails every later write.
  rmSync(path);
  mkdirSync(path);
  await s.send("go");
  await s.wait(3000);
  const row = s.overview();
  assert.deepEqual([row.transcript, row.transcriptIncomplete], [path, "EISDIR"]);
  await fleet.close(s, "claude");
  assert.deepEqual([fleet.history[0].transcript, fleet.history[0].transcriptIncomplete], [path, "EISDIR"]);
});

test("crash mid-turn reports lost", async () => {
  const s = open("crash");
  await s.start();
  await s.send("go");
  const snap = await s.wait(3000);
  assert.equal(snap!.status, "lost");
  assert.equal(s.overview().status, "lost");
  assert.equal(snap!.stopReason, "lost");
});

test("failed resume leaves no half-open link; the next send tries resume again", async () => {
  const tag = newTag();
  const s = open("resume-fail", tag);
  await s.start();
  s.link!.child!.kill("SIGKILL");
  await sleep(200);
  await assert.rejects(s.send("one"), /session not found/);
  assert.equal(s.link, null);
  await assert.rejects(s.send("two"), /session not found/);
  await sleep(200);
  assert.equal(procs(tag), 0);
});

test("two sends during a reconnect spawn one agent and start one turn", async () => {
  const tag = newTag();
  const s = open("normal", tag);
  await s.start();
  s.link!.child!.kill("SIGKILL");
  await sleep(200);
  const [a, b] = await Promise.allSettled([s.send("one"), s.send("two")]);
  assert.equal(a.status, "fulfilled");
  assert.equal(b.status, "rejected");
  assert.equal(procs(tag), 1);
  await s.wait(5000);
});

test("concurrent permission requests are queued, not overwritten", async () => {
  const s = open("two-perms");
  await s.start();
  await s.send("go");
  await sleep(100); // let both requests arrive
  assert.equal(s.overview().current, "Permission: write A (+1)");
  let snap = await s.wait(3000);
  assert.equal(snap!.status, "needs_input");
  assert.match(snap!.question!, /write A/);
  assert.equal(snap!.queued, 1);
  s.reply("allow");
  snap = await s.wait(3000);
  assert.match(snap!.question!, /write B/);
  s.reply("reject");
  snap = await s.wait(3000);
  assert.equal(snap!.status, "done");
  assert.match(snap!.text, /answers a,r/);
});

test("Stop declines both outstanding one-shot requests without choosing either option", async () => {
  const s = open("two-perms");
  await s.start();
  await s.sendDirect("go");
  await s.wait(3000);
  await sleep(100);
  const request = s.overview(true).pending!;
  assert.match(s.overview(true).current, /write A \(\+1\)/);
  assert.deepEqual(request.choices, ["allow", "reject"]);
  await s.cancel("user");
  assert.equal(s.pending, null);
  assert.throws(() => s.replyDirect(request.id, "allow"), /stale/);
  await s.wait(3000);
  assert.match(s.overview(true).response!, /^answers ,Hello/);
  await s.close();
});

test("cancel mid-tool ends the turn and marks the call unfinished", async () => {
  const s = open("slow");
  await s.start();
  await s.send("go");
  await sleep(100);
  assert.equal(s.overview().current, "→ sleep 99");
  await s.cancel();
  const snap = await s.wait(3000);
  assert.equal(snap!.stopReason, "cancelled");
  assert.equal(s.overview().stop, "cancelled");
  assert.equal(s.overview().current, "");
  await s.close();
  assert.match(readFileSync(s.transcript.path, "utf8"), / {2}… unfinished: run/);
});

test("always-approve reported by Grok is surfaced", async () => {
  const s = open("yolo");
  await s.start();
  await s.send("go");
  const snap = await s.wait(5000);
  assert.ok(snap!.activity.some((a) => a.includes("always-approve")));
});

for (const mode of ["startup-yolo", "resume-yolo", "yolo", "drift"]) {
  for (const route of ["sendDirect", "send"] as const) {
    test(route + " locks the session after " + mode + " even across disconnect", async () => {
      const s = open(mode, newTag(), { mode: "pinned" });
      const cause = mode === "drift" ? /pinned mode changed/ : /always-approve/;
      const drop = async () => {
        const closed = s.link!.closed;
        s.link!.child!.kill("SIGKILL");
        await closed;
      };
      await s.start();
      if (mode === "resume-yolo") await drop();
      if (mode === "startup-yolo" || mode === "resume-yolo") {
        await assert.rejects(s[route]("never sent"), cause);
        assert.equal(s.turn, null);
      } else {
        await s[route]("first");
        const snap = (await s.wait(3000))!;
        assert.equal(snap.activity.some(line => cause.test(line)), route === "send");
        assert.doesNotMatch(JSON.stringify(snap), /private123/);
      }
      for (const detail of [false, true]) {
        const row = s.overview(detail);
        assert.match(row.accessWarning!, cause);
        assert.equal(row.canSend, false);
        assert.doesNotMatch(JSON.stringify(row), /private123/);
      }
      await drop();
      await assert.rejects(s.sendDirect("never sent"), cause);
      await assert.rejects(s.send("never sent"), cause);
      assert.equal(s.link, null);
      const log = readFileSync(s.transcript.path, "utf8");
      assert.match(log, cause);
      assert.doesNotMatch(log, /private123|never sent/);
    });
  }
}

test("a startup override on another session cannot lock this one", async () => {
  const s = open("foreign-yolo");
  await s.start();
  assert.equal(s.overview().accessWarning, undefined);
  assert.equal(s.overview().canSend, true);
  await s.close();
});

for (const mode of ["prompt-error", "secret-error", "crash", "slow"]) {
  test("only selected detail receives the redacted cause of a direct " + mode, async () => {
    const s = open(mode);
    await s.start();
    await s.sendDirect("first");
    if (mode === "slow") await s.cancel("user");
    const snap = (await s.wait(3000))!;
    assert.equal(snap.error, undefined);
    assert.equal(s.overview().turnError, undefined);
    const detail = s.overview(true);
    assert.equal(detail.stop, mode === "slow" ? "cancelled" : mode === "crash" ? "lost" : "error");
    assert.match(detail.turnError!, mode === "slow" ? /by you/ : mode === "crash" ? /Connection dropped/ : /failed request/);
    assert.doesNotMatch(detail.turnError!, /private123|[\p{Cc}\p{Bidi_Control}]/u);
    if (mode === "secret-error") assert.match(detail.turnError!, /redacted/);
    await s.close();
  });
}

test("cancelling agent_wait after output arrived leaves that output for the next wait", async t => {
  const s = open("slow-text");
  await s.start();
  await s.send("go");
  await t.waitFor(() => assert.match(s.overview(true).response ?? "", /Working/));
  const cancel = new AbortController();
  const waiting = s.wait(5000, cancel.signal);
  cancel.abort();
  assert.equal(await waiting, null);
  const snap = (await s.wait(5000))!;
  assert.equal(snap.status, "done");
  assert.match(snap.text, /^Working/);
});

test("a finished Claude turn stays reserved until agent_wait collects it", async () => {
  const s = open("normal");
  await s.start();
  assert.equal(s.overview(true).canSend, true);
  await s.send("private Claude task");
  const abandoned = AbortSignal.abort();
  assert.equal(await s.wait(3000, abandoned), null);
  await sleep(150);
  for (const detail of [s.overview(true), s.overview(true)]) {
    assert.equal(detail.status, "done");
    assert.equal(detail.origin, "claude");
    assert.equal(detail.canSend, false);
    assert.equal(detail.response, "Hello\ndone");
    assert.doesNotMatch(JSON.stringify(detail), /private Claude task|line2/);
  }
  await assert.rejects(s.sendDirect("not yet"), /agent_wait/);
  await assert.rejects(s.send("not yet"), /agent_wait/);
  assert.equal((await s.wait(0))!.text, "Hello\ndone");
  assert.equal(s.overview(true).response, "Hello\ndone");
  assert.equal(s.overview().canSend, true);
  await s.sendDirect("a direct prompt");
  const snap = (await s.wait(3000))!;
  assert.equal(snap.origin, "user");
  assert.equal(snap.status, "done");
  assert.equal(snap.text, "");
  assert.deepEqual(snap.activity, []);
  assert.equal(s.overview(true).response, "Hello\ndone");
  assert.equal(s.overview().response, undefined);
  const log = readFileSync(s.transcript.path, "utf8");
  assert.match(log, /▶ CLAUDE → FAKE .*\n  private Claude task/);
  assert.match(log, /▶ YOU → FAKE .*\n  a direct prompt/);
  assert.doesNotMatch(log, /not yet/);
  await s.close();
});

test("direct and MCP sends share one reservation; user turns never require a Claude drain", async () => {
  const s = open("normal");
  await s.start();
  const sending = s.sendDirect("from pane");
  assert.equal(s.overview().origin, "user");
  assert.equal(s.overview().canSend, false);
  await assert.rejects(s.send("interleaved"), /running/);
  await sending;
  await sleep(150);
  assert.equal(s.overview().canSend, true);
  await s.send("next Claude turn");
  const snap = (await s.wait(3000))!;
  assert.equal(snap.origin, "claude");
  assert.equal(snap.text, "Hello\ndone");
  assert.deepEqual(snap.activity, ["✓ Execute `npm test`"]);
  await s.close();
});

test("a direct prompt cannot overlap another turn even on reconnect", async () => {
  const s = open("slow-resume");
  await s.start();
  const closed = s.link!.closed;
  s.link!.child!.kill("SIGKILL");
  await closed;
  const sending = s.sendDirect("resume");
  await assert.rejects(s.send("wrong origin"), /running/);
  await assert.rejects(s.sendDirect("double click"), /running/);
  assert.equal((await s.wait(0))!.origin, "user");
  await sending;
  assert.equal((await s.wait(3000))!.text, "");
  await s.close();
  await assert.rejects(s.sendDirect("closed"), /closed/);
});

test("direct replies bind to the visible request, not the next queued permission", async () => {
  const s = open("two-perms");
  await s.start();
  await s.send("go");
  assert.match((await s.wait(3000))!.question!, /write A/);
  await sleep(100); // Wait for both concurrent requests to arrive.
  const first = s.overview(true).pending!;
  assert.equal(first.kind, "permission");
  assert.deepEqual(first.choices, ["allow", "reject"]);
  assert.equal(s.overview(true).pending!.id, first.id);
  assert.equal(s.overview().pending, undefined);
  await assert.rejects(s.sendDirect("allow"), /running/);
  assert.throws(() => s.replyDirect("other", "allow"), /stale/);
  assert.throws(() => s.replyDirect(first.id, "allow_always"), /one-shot/);
  s.replyDirect(first.id, "allow");
  assert.throws(() => s.replyDirect(first.id, "allow"), /stale/);
  assert.throws(() => s.reply("allow"), /agent_wait/);
  assert.match((await s.wait(3000))!.question!, /write B/);
  const second = s.overview(true).pending!;
  assert.notEqual(first.id, second.id);
  s.reply("reject");
  assert.throws(() => s.replyDirect(second.id, "allow"), /stale/);
  assert.match((await s.wait(3000))!.text, /answers a,r/);
  const log = readFileSync(s.transcript.path, "utf8");
  assert.match(log, /YOU answered: allow/);
  assert.match(log, /CLAUDE answered: reject/);
  await s.close();
});

test("a hidden action stays blocked until rejected even when ACP offers allow_once", async () => {
  const s = open("masked-permission");
  await s.start();
  await s.send("go");
  const snap = await s.wait(3000);
  assert.match(snap!.question!, /approval disabled/);
  const p = s.overview(true).pending!;
  assert.deepEqual(p.choices, ["reject"]);
  assert.throws(() => s.reply(" Allow_Once "), /one-shot/);
  assert.throws(() => s.replyDirect(p.id, "allow"), /one-shot/);
  assert.equal(s.overview(true).pending?.id, p.id);
  s.reply("reject");
  assert.equal((await s.wait(3000))!.text, "selected: r");
  assert.doesNotMatch(readFileSync(s.transcript.path, "utf8"), /abcdefghi/);
  await s.close();
});

for (const mode of ["question", "two-perms"]) {
  test(`pane-owned ${mode} requests stay out of agent_wait and agent_reply`, async () => {
    const s = open(mode);
    await s.start();
    await s.sendDirect("go");
    const snap = (await s.wait(3000))!;
    assert.equal(snap.origin, "user");
    assert.equal(snap.status, "needs_input");
    assert.equal(snap.question, undefined);
    assert.equal(snap.queued, 0);
    assert.doesNotMatch(render(snap, s.agent), /Colour|write A|agent_reply/);
    assert.doesNotMatch(s.overview().current, /write A/);
    const first = s.overview(true).pending!;
    assert.match(first.text, mode === "question" ? /Colour/ : /write A/);
    assert.throws(() => s.reply(mode === "question" ? "blue" : "allow"), /Only the user/);
    assert.equal(s.overview(true).pending?.id, first.id);
    if (mode === "question") {
      s.replyDirect(first.id, "blue");
    } else {
      s.replyDirect(first.id, "allow");
      assert.equal((await s.wait(3000))!.question, undefined);
      assert.match(s.overview(true).pending!.text, /write B/);
      assert.throws(() => s.reply("reject"), /Only the user/);
      await s.cancel();
    }
    const done = (await s.wait(3000))!;
    assert.equal(done.status, "done");
    assert.equal(done.text, "");
    assert.equal(s.overview(true).pending, undefined);
    if (mode === "question") assert.match(s.overview(true).response!, /choice: blue$/);
    await s.close();
  });
}

test("direct permission offers only one-shot choices and redacts input", async () => {
  const s = open("reject-only");
  await s.start();
  await s.sendDirect("go");
  await s.wait(3000);
  const p = s.overview(true).pending!;
  assert.deepEqual(p.choices, ["reject"]);
  assert.match(p.text, /OUTSIDE/);
  assert.doesNotMatch(p.text, /abcdefghi|Always/);
  assert.throws(() => s.replyDirect(p.id, "allow"), /one-shot/);
  s.replyDirect(p.id, "reject");
  assert.equal((await s.wait(3000))!.text, "");
  assert.equal(s.overview(true).response, "selected: r");
  await s.close();
});

test("the pane can answer a supported question without changing turn attribution", async () => {
  const s = open("question");
  await s.start();
  await s.send("go");
  const waiting = (await s.wait(3000))!;
  assert.equal(waiting.status, "needs_input");
  assert.equal(waiting.text, "I need your preference before continuing.");
  const p = s.overview(true).pending!;
  assert.equal(p.kind, "question");
  assert.match(p.text, /Colour/);
  assert.doesNotMatch(p.text, /abcdefghi/);
  assert.throws(() => s.replyDirect(p.id, "  "), /empty/);
  s.replyDirect(p.id, "blue");
  const result = (await s.wait(3000))!;
  assert.equal(result.origin, "claude");
  assert.equal(result.text, "choice: blue");
  assert.equal(s.overview(true).pending, undefined);
  await s.close();
});

test("the display limit does not reject the 65th advertised slash command", () => {
  const commands = new Commands();
  commands.replace("session", Array.from({ length: 65 }, (_, i) => ({ name: "run" + (i + 1) })));
  assert.equal(commands.list("session").length, 64);
  commands.check("session", "/run65 with arguments");
  assert.throws(() => commands.check("session", "/run66"), /not advertised/);
});

test("native slash prompts require the current session's live ACP advertisement", async () => {
  const s = open("commands");
  await s.start();
  assert.deepEqual(s.overview(true).commands, ["compact"]);
  await assert.rejects(s.sendDirect("  "), /empty/);
  await assert.rejects(s.sendDirect("   /unknown"), /not advertised/);
  await s.sendDirect("/compact keep tests");
  await s.wait(3000);
  assert.equal(s.overview(true).response, "/compact keep tests");
  assert.deepEqual(s.overview(true).commands, ["help"]);
  await assert.rejects(s.sendDirect("/compact"), /not advertised/);
  const closed = s.link!.closed;
  s.link!.child!.kill("SIGKILL");
  await closed;
  assert.deepEqual(s.overview(true).commands, []);
  await assert.rejects(s.sendDirect("/help"), /not advertised/);
  assert.doesNotMatch(readFileSync(s.transcript.path, "utf8"), /unknown|\/help/);
  await s.close();
});

test("expanded response is bounded, redacted across chunks, and excludes thoughts", async () => {
  const s = open("excerpt");
  await s.start();
  await s.sendDirect("private user brief");
  await s.wait(3000);
  const row = s.overview(true);
  assert.ok(row.response!.length <= 2048);
  assert.match(row.response!, /XAI_API_KEY=\[redacted\]/);
  assert.doesNotMatch(JSON.stringify(row), /secret123|private|suffix/);
  assert.doesNotMatch(row.response!, /(?!\n)[\p{Cc}\p{Bidi_Control}]/u);
  assert.equal(s.overview().response, undefined);
  await s.close();
});
