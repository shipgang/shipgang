import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ActiveRun } from "../src/mcp/team-run.ts";
import type { Board } from "../src/team/board.ts";
import type { Session } from "../src/session.ts";
import type { TeamRun, TeamResult } from "../plugin/types/index.d.ts";

function harness() {
  const run: TeamRun = { agent: "test", instance: randomUUID(), promptId: randomUUID(), id: 1,
    epoch: 1, generation: 1, attempt: 1, policy: "fixture", deadline: Date.now() + 10_000, transcript: "fixture" };
  const calls: string[] = [];
  let finish!: (result: TeamResult) => void;
  const session = {
    sendTeam(_text: string, _prompt: string, done: typeof finish) { calls.push("send"); finish = done; },
    releaseTeam(id: string) { assert.equal(id, run.promptId); calls.push("drain"); },
    async cancel(by: string) { calls.push("cancel:" + by); },
    replyTeam() { calls.push("reply"); },
  } as unknown as Session;
  const state = { fail: false };
  const board = { complete(binding: TeamRun, result: TeamResult) {
    assert.equal(binding, run);
    calls.push("commit:" + result.stop);
    if (state.fail) throw new Error("disk full");
    return result.stop === "end_turn" ? "in_review" : "unknown";
  } } as unknown as Board;
  const active = new ActiveRun(run, session, board, () => calls.push("release"));
  active.start("test");
  return { run, calls, active, state, finish: (stop = "end_turn") => finish({ text: "ok", stop, truncated: false }) };
}

test("committed result precedes drain and worker release; late terminal callbacks are inert", () => {
  const { calls, finish } = harness();
  finish();
  finish("lost");
  assert.deepEqual(calls, ["send", "commit:end_turn", "drain", "release"]);
});

test("persistence failure retains the result and prevents worker reuse; explicit close retries storage only", () => {
  const { calls, active, finish, state } = harness();
  state.fail = true;
  finish();
  assert.equal(active.describe().state, "quarantined");
  assert.throws(() => active.beforeClose(), /STORAGE/);
  state.fail = false;
  active.beforeClose();
  active.beforeClose();
  assert.deepEqual(calls, ["send", "commit:end_turn", "commit:end_turn", "commit:end_turn"]);
});

test("an expired request declines input even before the timer callback; late success is uncertain", () => {
  const { run, calls, active, finish } = harness();
  run.deadline = Date.now() - 1;
  assert.throws(() => active.reply("stale", "allow"), /STALE/);
  finish();
  assert.equal(active.describe().state, "quarantined");
  assert.deepEqual(calls, ["send", "cancel:team", "commit:deadline"]);
});

test("a backwards wall clock cannot extend a turn when timers are delayed", t => {
  const { calls, active, finish } = harness();
  const wall = Date.now(), elapsed = performance.now();
  t.mock.method(Date, "now", () => wall - 60_000);
  t.mock.method(performance, "now", () => elapsed + 15_000);
  assert.throws(() => active.reply("late", "yes"), /STALE/);
  finish();
  assert.deepEqual(calls, ["send", "cancel:team", "commit:deadline"]);
});

test("shutdown records unresolved work without accepting late output or restarting it", () => {
  const { calls, active, finish } = harness();
  active.shutdown();
  finish();
  assert.deepEqual(calls, ["send", "commit:shutdown"]);
});
