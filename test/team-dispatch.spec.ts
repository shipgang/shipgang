import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { teamPrompt } from "../plugin/shared/team-prompt.ts";
import { prepared, promptHash } from "./team-fixture.ts";

test("only a signed exact review runs once; the prompt omits labels, mail and other tasks", async t => {
  const a = await prepared(t, "commands");
  const old = await a.review();
  const model = await a.call("team_read", { tab: "board", id: 1 });
  assert.equal(model.pool, undefined);
  assert.ok(!JSON.stringify(await a.call("team_read", { tab: "workers" })).includes(old.offer!));
  await a.mutate(old, true);
  await a.control({ ...old, op: "apply", action: old }, true);
  await a.mutate({ op: "edit", id: 1, patch: { brief: "Only report.\n  Preserve spaces." } });
  await a.control(old, true);
  const current = await a.review();
  assert.match(await a.control({ ...current, promptHash: old.promptHash }, true), /prompt differs/);
  for (const invalid of [{ offer: old.offer }, { id: 2 }, { instance: randomUUID() }, { generation: old.generation },
    { taskRevision: old.taskRevision }, { prompt: "not reviewed" }]) await a.control({ ...current, ...invalid }, true);
  await a.mutate({ op: "message", body: "not instructions" });
  const before = await a.page();
  assert.equal(before.tasks[0].attempt, 0);
  const ticket = a.sign(current);
  const received = await a.call("team_control", ticket);
  await a.call("team_control", ticket, true);
  await a.control(current, true);
  const after = await a.until("idle");
  assert.equal(after.tasks[0].attempt, 1);
  assert.equal(after.tasks[0].state, "in_review");
  assert.equal(after.tasks[0].submittedBy, "team");
  assert.equal(after.run?.promptId, received.promptId);
  assert.equal(after.run?.result?.text, teamPrompt(before.tasks[0], before.current!.cwd));
  assert.doesNotMatch(after.run!.result!.text, /instructions|Label only|Other task/);
  assert.equal((await a.page(2)).tasks[0].state, "waiting");
  assert.equal((await a.call("team_view", { tab: "inbox" })).events.filter((e: {kind:string}) => e.kind === "task.submitted").length, 1);
  assert.equal((await a.call("team_change", a.assignment)).replay, true);
  await a.control({ ...await a.ref(), op: "apply", requestId: randomUUID(), action: { op: "accept", id: 1 } });
  assert.equal((await a.page(2)).tasks[0].state, "ready");
});

test("SIGKILL during a pending Team turn leaves a surviving worker unbound and its attempt unknown after takeover", async t => {
  const a = await prepared(t, "survivor");
  const b = await a.connect();
  const reviewed = await a.review();
  const { promptId } = await a.control(reviewed);
  const pending = await a.until("needs_input");
  const requestId = a.row(pending).pending!.id;
  const ref = await a.ref();
  const open = { op: "start", board: ref.board, cwd: a.cwd };
  await b.control(open);
  const page = () => b.call("team_view", { tab: "board", id: 1 });
  assert.equal((await page()).current.mode, "reader");
  const closed = new Promise<void>(done => { a.client.onclose = done; });
  const pid = a.transport.pid;
  assert.ok(pid && pid > 1);
  process.kill(pid, "SIGKILL");
  await closed;
  assert.equal((await page()).current.mode, "reader");
  await b.control({ op: "leave", ...ref });
  await b.control(open);
  const before = await page();
  assert.equal(before.current.mode, "pending");
  assert.equal(before.tasks[0].state, "running");
  await b.control({ op: "confirm", ...ref });
  const after = await page();
  assert.equal(after.tasks[0].state, "unknown");
  assert.equal(after.run.promptId, promptId);
  assert.deepEqual(after.pool.rows, []);
  await b.control(reviewed, true);
  await b.control({ ...await b.ref(), op: "reply_run", id: 1, instance: a.instance, promptId, requestId, answer: "never" }, true);
  assert.equal((await page()).tasks[0].attempt, 1);
  const marker = join(a.home, "survivor");
  await t.waitFor(() => assert.ok(existsSync(marker)), { interval: 30, timeout: 4000 });
  assert.equal(readFileSync(marker, "utf8"), promptId);
  assert.equal((await page()).tasks[0].state, "unknown");
});

test("worker output outlives transport, is not preview text, and cannot be drained via agent tools", async t => {
  const a = await prepared(t, "excerpt");
  const run = await a.run();
  const p = await a.until("idle");
  assert.equal(p.run?.promptId, run.promptId);
  assert.match(p.run!.result!.text, /x{5000} suffix/);
  assert.doesNotMatch(JSON.stringify(p), /secret1234567|private thought/);
  assert.doesNotMatch(JSON.stringify(await a.call("team_read", { tab: "feed" })), /prefix|suffix/);
  await a.call("agent_wait", { session: "dedicated-excerpt", wait_ms: 0 }, true);
  assert.match(readFileSync(p.run!.transcript, "utf8"), /TEAM/);
  await a.control({ op: "close_worker", instance: a.instance, ...await a.ref() });
  const ref = await a.ref();
  await a.control({ op: "leave", ...ref });
  await a.control({ op: "start", board: ref.board, cwd: a.cwd });
  await a.control({ op: "confirm", ...ref });
  assert.deepEqual((await a.page()).run, p.run);
});

test("queued permission decisions are scoped to the current attempt and request, not the roster", async t => {
  const a = await prepared(t, "two-perms");
  const run = await a.run();
  const first = await a.until("needs_input");
  const pending = a.row(first).pending!;
  assert.equal(pending.kind, "permission");
  assert.equal((await a.call("team_status", {})).attention, 1);
  assert.equal((await a.call("team_view", { tab: "inbox" })).pool.rows[0].task, 1);
  assert.equal(a.row(await a.page(2)).pending, undefined);
  assert.doesNotMatch(JSON.stringify(await a.call("team_read", { tab: "workers" })), /write A|rawInput|choices/);
  await a.call("agent_reply", { session: "dedicated-two-perms", answer: "allow" }, true);
  const reply = { ...await a.ref(), ...run, op: "reply_run", requestId: pending.id, answer: "allow" };
  await a.mutate(reply, true);
  await a.control({ ...reply, promptId: randomUUID() }, true);
  await a.control({ ...reply, id: 2 }, true);
  await a.control({ ...reply, answer: "allow_always" }, true);
  await a.control(reply);
  await a.control(reply, true);
  const second = a.row(await a.until("needs_input")).pending!;
  assert.notEqual(second.id, pending.id);
  await a.control({ ...reply, requestId: second.id, answer: "reject" });
  const result = await a.until("idle");
  assert.match(result.run!.result!.text, /answers a,r/);
  assert.equal(result.run!.result!.usage?.inputTokens, 111);
});

for (const agent of ["team-question", "masked-permission"]) {
  test("Team input policy: " + agent, async t => {
    const a = await prepared(t, agent);
    const run = await a.run();
    const pending = a.row(await a.until("needs_input")).pending!;
    assert.doesNotMatch(pending.text, /abcdefghi/);
    const reply = { ...await a.ref(), ...run, op: "reply_run", requestId: pending.id };
    if (agent === "masked-permission") {
      assert.deepEqual(pending.choices, ["reject"]);
      await a.control({ ...reply, answer: "allow" }, true);
      await a.control({ ...reply, answer: "reject" });
    } else await a.control({ ...reply, answer: "blue" });
    assert.match((await a.until("idle")).run!.result!.text, agent === "team-question" ? /blue/ : /selected: r/);
  });
}

test("stopping the exact attempt survives concurrent edits, but cannot release a busy worker early", async t => {
  const a = await prepared(t, "slow");
  const run = await a.run();
  const ref = await a.ref();
  const busy = await a.until("running");
  assert.equal(busy.tasks[0].state, "running");
  await a.control({ ...ref, instance: run.instance, op: "close_worker" }, true);
  await a.mutate({ op: "assign", id: 3, instance: a.instance }, true);
  await a.mutate({ op: "submit", id: 1, evidence: "no" }, true);
  await a.mutate({ op: "edit", id: 3, patch: { title: "elsewhere" } });
  await a.control({ ...ref, ...run, op: "stop_run", promptId: randomUUID() }, true);
  await a.control({ ...ref, ...run, op: "stop_run" });
  const p = await a.until("quarantined");
  assert.equal(p.tasks[0].state, "cancelled");
  assert.equal(p.run!.result!.stop, "cancelled");
});

for (const agent of ["crash", "no-stop", "secret-error"]) {
  test("uncertain attempt requires retirement and human reconciliation: " + agent, async t => {
    const a = await prepared(t, agent);
    const run = await a.run();
    if (agent === "no-stop") await a.control({ ...await a.ref(), ...run, op: "stop_run" });
    const p = await a.until("quarantined");
    assert.equal(p.tasks[0].state, "unknown");
    assert.doesNotMatch(JSON.stringify(p), /private123/);
    if (agent === "crash") assert.equal((await a.call("team_read", { tab: "feed", instance: a.instance, kind: "session.lost" })).events.length, 1);
    await a.mutate({ op: "retry", id: 1 }, true);
    const resolve = { ...await a.ref(), ...run, op: "resolve_run", reason: "inspected worktree", stopped: true };
    await a.control(resolve, true);
    await a.control({ ...await a.ref(), instance: run.instance, op: "close_worker" });
    await a.mutate(resolve, true);
    await a.control({ ...resolve, stopped: false }, true);
    await a.control({ ...resolve, promptId: randomUUID() }, true);
    await a.control(resolve);
    assert.equal((await a.page()).tasks[0].state, "failed");
    await a.mutate({ op: "retry", id: 1 });
    assert.equal((await a.page()).tasks[0].state, "ready");
    assert.equal((await a.page()).tasks[0].attempt, 1);
  });
}

test("a disconnected tool server only accepts a reviewed plain prompt and grants no worker mailbox", async t => {
  const a = await prepared(t, "tools-offline");
  const before = await a.page();
  assert.equal(a.row(before).mcp, "unsupported");
  const review = await a.review();
  const withTools = teamPrompt(before.tasks[0], before.current!.cwd, review.offer);
  assert.match(await a.control({ ...review, promptHash: promptHash(withTools) }, true), /prompt differs/);
  assert.equal((await a.page()).tasks[0].attempt, 0);
  const { promptId } = await a.control(review);
  assert.notEqual(promptId, review.offer);
  const end = await a.until("idle");
  assert.equal(end.run?.mcp, undefined);
  assert.equal(end.run?.result?.text, teamPrompt(before.tasks[0], before.current!.cwd));
  assert.equal(end.tasks[0].state, "in_review");
  assert.equal(end.tasks[0].attempt, 1);
  assert.equal((await a.page(2)).tasks[0].state, "waiting");
  await a.mutate({ op: "run_message", id: 1, promptId, body: "Not available" }, true);
});
