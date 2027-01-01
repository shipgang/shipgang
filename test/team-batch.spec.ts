import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { teamPrompt } from "../plugin/shared/team-prompt.ts";
import type { TeamSnapshot } from "../plugin/types/index.d.ts";
import { prepared, promptHash } from "./team-fixture.ts";

async function queueSetup(t: TestContext, agent = "commands", skew = false) {
  const a = await prepared(t, agent, skew);
  for (const id of [2, 3]) await a.mutate({ op: "assign", id, instance: a.instance });
  const view = (queue: number[]): Promise<TeamSnapshot> => a.call("team_view", { tab: "board", queue });
  const grant = async (ids = [1, 2, 3]) => {
    const p = await view(ids);
    assert.ok(p.preview, p.batchIssue ?? "No batch preview");
    const action = { ...await a.ref(), op: "grant_batch", batch: p.preview.batch, digest: promptHash(JSON.stringify(p.preview)) };
    return { action, offer: p.preview };
  };
  const accept = async (id: number) => a.control({ op: "apply", ...await a.ref(), requestId: randomUUID(), action: { op: "accept", id } });
  const state = async () => (await a.page()).current!.batch!;
  const control = async (op: string) => {
    const { batch, version } = await state();
    return { op, ...await a.ref(), batch, version };
  };
  return { ...a, view, grant, accept, state, controlBatch: control };
}

test("batch: invalidating future turns cannot extend the preview's elapsed deadline for mail or answers", async t => {
  const a = await queueSetup(t, "tools-mail", true);
  const { action } = await a.grant([1, 2]);
  writeFileSync(join(a.home, "skew"), "");
  await a.control(action);
  const waiting = await a.until("needs_input");
  const { instance, promptId, pending } = a.row(waiting);
  assert.ok(pending && promptId);
  await a.mutate({ op: "edit", id: 3, patch: { title: "Independent edit" } });
  assert.equal((await a.state()).status, "stopped");
  writeFileSync(join(a.home, "expired"), "");
  await a.mutate({ op: "run_message", id: 1, promptId, body: "Too late" }, true);
  await a.control({ op: "reply_run", ...await a.ref(), id: 1, instance, promptId, requestId: pending.id, answer: "late" }, true);
  const retired = await a.until("quarantined");
  assert.equal(retired.tasks[0].state, "unknown");
  assert.equal(retired.run?.result?.stop, "deadline");
  assert.equal((await a.page(2)).run, undefined);
});

test("batch: the running turn keeps its own elapsed timer when an edit disarms the queue", async t => {
  const a = await queueSetup(t, "team-question", true);
  const { action } = await a.grant([1, 2]);
  writeFileSync(join(a.home, "skew"), "");
  await a.control(action);
  await a.until("needs_input");
  await a.mutate({ op: "edit", id: 3, patch: { title: "Independent edit" } });
  assert.equal((await a.state()).status, "stopped");
  const retired = await a.until("quarantined");
  assert.equal(retired.run?.result?.stop, "deadline");
  assert.equal((await a.page(2)).run, undefined);
});

test("batch: only exact signed consent; one durable debit per approved task, human acceptance gates the next", async t => {
  const a = await queueSetup(t);
  for (const ids of [[2], [2, 1], [1, 1], [999]]) assert.ok((await a.view(ids)).batchIssue);
  const { action, offer } = await a.grant();
  assert.deepEqual((await a.grant()).offer, offer);
  assert.equal(offer.limit, 3);
  assert.equal(offer.slots, 1);
  assert.equal((await a.page()).run, undefined);
  await a.mutate(action, true);
  await a.control({ ...action, digest: promptHash(JSON.stringify({ ...offer, slots: 2 })) }, true);
  await a.control(action);
  await a.control(action, true);
  await a.until("idle");
  const first = await a.page();
  assert.equal(first.tasks[0].state, "in_review");
  assert.equal(first.run!.deadline, offer.deadline);
  assert.equal(first.run!.result!.text, offer.items[0].prompt);
  assert.equal(first.run!.batch?.ordinal, 1);
  assert.equal((await a.page(2)).run, undefined);
  assert.equal((await a.page(3)).run, undefined);
  const pause = await a.controlBatch("pause_batch");
  await a.control(pause);
  await a.accept(1);
  assert.equal((await a.state()).status, "paused");
  assert.equal((await a.page(2)).tasks[0].state, "ready");
  assert.equal((await a.page(2)).run, undefined);
  await a.control(await a.controlBatch("resume_batch"));
  await a.control(pause, true);
  await a.until("idle");
  await a.accept(2);
  await a.until("idle");
  for (const id of [2, 3]) {
    const run = (await a.page(id)).run!;
    assert.equal(run.promptId, offer.items[id - 1].promptId);
    assert.equal(run.result!.text, offer.items[id - 1].prompt);
    assert.deepEqual(run.batch, { id: offer.batch, digest: action.digest, ordinal: id, limit: 3 });
  }
  await a.accept(3);
  assert.equal((await a.state()).status, "finished");
  assert.equal((await a.state()).spent, 3);
  await a.control(action, true);
});

test("batch: pre-grant edits stale consent, mid-grant edits revoke queued turns without undoing results", async t => {
  const a = await queueSetup(t);
  const old = await a.grant();
  await a.mutate({ op: "edit", id: 2, patch: { brief: "changed" } });
  await a.control({ ...old.action, ...await a.ref() }, true);
  const next = await a.grant();
  assert.notEqual(next.offer.batch, old.offer.batch);
  await a.control(next.action);
  await a.until("idle");
  await a.mutate({ op: "edit", id: 3, patch: { depends: [2] } });
  assert.equal((await a.state()).status, "stopped");
  await a.accept(1);
  assert.equal((await a.page(2)).run, undefined);
  assert.equal((await a.page(1)).tasks[0].state, "done");
});

test("batch: Stop targets its pending question and releases no additional budget", async t => {
  const a = await queueSetup(t, "team-question");
  const { action } = await a.grant();
  await a.control(action);
  await a.until("needs_input");
  const stop = await a.controlBatch("stop_batch");
  await a.control({ ...stop, batch: randomUUID() }, true);
  await a.control(stop);
  await a.until("quarantined");
  assert.equal((await a.state()).status, "stopped");
  assert.equal((await a.state()).spent, 1);
  assert.equal((await a.page(2)).run, undefined);
});

test("batch: worker blocker ends grant; restart retains the debit but not authority", async t => {
  const a = await queueSetup(t, "tools-block");
  const { action } = await a.grant();
  await a.control(action);
  await a.until("idle");
  assert.equal((await a.state()).status, "stopped");
  assert.equal((await a.page()).tasks[0].state, "failed");
  await a.control({ op: "close_worker", instance: a.instance, ...await a.ref() });
  const ref = await a.ref();
  await a.control({ op: "leave", ...ref });
  await a.control({ op: "start", board: ref.board, cwd: a.cwd });
  await a.control({ op: "confirm", ...ref });
  assert.equal(await a.state(), undefined);
  assert.equal((await a.page()).run?.batch?.ordinal, 1);
  await a.control({ ...action, ...await a.ref() }, true);
});

test("losing only the tool connection immediately ends mail and claims without approving the ACP run", async t => {
  const a = await prepared(t, "tools-drop");
  const run = await a.run();
  const pending = a.row(await a.until("needs_input")).pending!;
  const mail = { op: "run_message", id: 1, promptId: run.promptId, body: "Unseen" };
  await a.mutate(mail);
  const cursor = (await a.page()).current!.latest;
  await a.control({ op: "reply_run", ...run, ...await a.ref(), requestId: pending.id, answer: "ok" });
  // The worker closes its tools, then asks again: two pipes, so either event may be first.
  const seen: string[] = [];
  for (let after = cursor; !seen.includes("session.tools_lost");) {
    const { events, cursor: next } = await a.call("team_wait", { board: "work", epoch: 1, cursor: after, timeout_ms: 3000 });
    assert.ok(events.length, "no tools_lost within 3 s, after " + seen.join(", "));
    seen.push(...events.map((e: { kind: string }) => e.kind));
    after = next;
  }
  assert.deepEqual(seen.filter(kind => kind !== "session.needs_input"), ["session.tools_lost"]);
  assert.equal((await a.call("team_read", { tab: "inbox" })).events[0].undelivered, true);
  assert.equal((await a.call("team_read", { tab: "claims" })).claims[0].stale, true);
  assert.equal((await a.page()).tasks[0].state, "running");
  await a.mutate(mail, true);
  await a.control({ op: "stop_run", ...run, ...await a.ref() });
});

for (const agent of ["tools-mail", "tools-late"]) {
  test(agent + ": session/new spawns the bundled worker, scoped mail and claims end with its attempt", async t => {
    const a = await prepared(t, agent);
    const claims = async () => (await a.call("team_read", { tab: "claims" }) as TeamSnapshot).claims!;
    const inbox = async (pane: boolean) => (await a.call(pane ? "team_view" : "team_read", { tab: "inbox" }) as TeamSnapshot).events;
    const review = await a.review();
    const before = await a.page();
    assert.equal(a.row(before).mcp, agent === "tools-late" ? "pending" : "available");
    await a.control({ ...review, promptHash: promptHash(teamPrompt(before.tasks[0], before.current!.cwd)) }, true);
    const run = await a.run();
    const waiting = await a.until("needs_input");
    const filter = { tab: "feed", id: 1, kind: "session.needs_input", instance: a.instance };
    const notices = await a.call("team_read", filter);
    assert.equal(notices.events.length, 1);
    assert.equal(notices.events[0].attempt, 1);
    assert.doesNotMatch(JSON.stringify(notices), /Read mail|Fixture ready/);
    assert.equal((await a.call("team_read", { ...filter, instance: randomUUID() })).events.length, 0);
    assert.equal(run.promptId, review.offer);
    assert.equal(a.row(waiting).mcp, "available");
    assert.ok(waiting.run?.mcp && waiting.run.pid);
    const [claim] = await claims();
    assert.equal(claim.version, 2);
    assert.equal(claim.stale, false);
    assert.equal((await claims()).length, 1);
    assert.equal((await inbox(true)).some(e => e.kind.startsWith("claim.")), false);
    await a.mutate({ op: "subscribe", topic: "claim.conflict", enabled: true, version: 0 });
    const conflict = { ...await a.ref(), requestId: randomUUID(), action: { op: "claim", id: 3, paths: ["test"] } };
    await a.call("team_change", conflict, true);
    const latest = (await a.page()).current!.latest;
    await a.call("team_change", conflict, true);
    assert.equal((await a.page()).current!.latest, latest);
    const sent = (await inbox(true)).filter(e => e.body === "Fixture ready");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].promptId, run.promptId);
    const mail = { op: "run_message", id: 1, promptId: run.promptId, body: "Private note" };
    await a.mutate({ ...mail, replyTo: sent[0].seq }, true);
    await a.mutate({ ...mail, promptId: randomUUID() }, true);
    await a.mutate(mail);
    const receipt = { op: "apply", ...await a.ref(), requestId: randomUUID(), action: { ...mail, body: "Human", replyTo: sent[0].seq } };
    await a.control(receipt);
    await a.control({ ...receipt, requestId: randomUUID(), action: { ...mail, body: "Ignore" } });
    await a.control({ ...await a.ref(), ...run, op: "reply_run", requestId: a.row(waiting).pending!.id, answer: "yes" });
    const result = await a.until("idle");
    assert.equal(result.tasks[0].state, "in_review");
    assert.equal(result.proposal?.evidence, "Checked 3 messages");
    assert.equal((await a.page(2)).tasks[0].state, "waiting");
    assert.equal((await claims())[0].stale, true);
    const user = await inbox(true);
    assert.equal(user.find(e => e.body === "Ignore")?.undelivered, true);
    assert.equal(user.find(e => e.body === "Human")?.delivered, true);
    assert.ok(user.some(e => e.body === "Reply: Human"));
    assert.doesNotMatch(JSON.stringify(user), /Private note/);
    const model = await inbox(false);
    assert.equal(model.filter(e => e.kind === "claim.conflict").length, 1);
    assert.ok(model.some(e => e.body === "Reply: Private note"));
    assert.doesNotMatch(JSON.stringify(model), /Human|Fixture ready/);
    assert.doesNotMatch(JSON.stringify(await a.call("team_read", { tab: "feed" })), /Private note|Human|Fixture ready/);
    assert.equal((await a.control(receipt)).replay, true);
    await a.mutate(mail, true);
    await a.control({ op: "apply", ...await a.ref(), requestId: randomUUID(), action: { op: "reject", id: 1, reason: "Check again" } });
    await a.mutate({ op: "retry", id: 1 });
    await a.run();
    const blocked = await a.until("idle");
    assert.equal(blocked.tasks[0].state, "failed");
    assert.deepEqual(blocked.proposal, { reason: "Missing fixture" });
  });
}
