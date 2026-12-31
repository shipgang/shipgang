import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { TeamActor, TeamEvent, TeamRun, TeamTask } from "../plugin/types/index.d.ts";
import { initialize, Journal, latest, loadTasks, metadata, readEvents, saveTasks, unread } from "../src/team/journal.ts";
import { decorateMail, endMail, readProposal, sendToWorker, workerMail } from "../src/team/worker-mail.ts";

type WorkerEvent = Pick<TeamEvent, "seq" | "actor" | "body" | "replyTo" | "read">;

function setup(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  initialize(db, "test", "/trial", "1:1");
  const meta = metadata(db);
  const journal = (actor: TeamEvent["actor"]) => new Journal(db, actor, meta.revision, randomUUID());
  function start(id: number, attempt = 1, instance: string = randomUUID(), deadline = Date.now() + 60_000) {
    const run: TeamRun = { id, attempt, instance, generation: attempt, epoch: meta.epoch, promptId: randomUUID(),
      deadline, agent: "test", policy: "ask", transcript: "/private/transcript" };
    const task: TeamTask = { id, attempt, generation: run.generation, revision: attempt, assignee: instance, state: "running",
      title: "task", brief: "brief " + id, criteria: "check " + id, priority: 0, owner: "private", depends: [],
      missing: [], reason: "", evidence: "" };
    saveTasks(db, [task], task.revision);
    db.prepare("INSERT INTO attempts(task,attempt,instance,prompt,run,outcome) VALUES(?,?,?,?,?,'running')")
      .run(id, attempt, instance, run.promptId, JSON.stringify(run));
    return run;
  }
  function send(run: TeamRun, actor: TeamActor, body: string, replyTo?: number) {
    sendToWorker(db, meta, journal(actor), actor, { op: "run_message", id: run.id, promptId: run.promptId, body, replyTo });
    return latest(db);
  }
  const worker = (run: TeamRun, action: Parameters<typeof workerMail>[4]) => workerMail(db, meta, journal("team"), run, action);
  function page(run: TeamRun, after?: number) {
    return worker(run, { op: "inbox", after }) as { events: WorkerEvent[]; cursor: number; more: boolean };
  }
  function inbox(actor: TeamActor) {
    const events = readEvents(db, { inbox: actor });
    decorateMail(db, actor, events);
    return events;
  }
  return { db, meta, start, journal, send, worker, page, inbox };
}

test("messages are private to the named peer and attempt; replies cannot switch either endpoint", t => {
  const { db, start, worker, send, page, inbox, journal } = setup(t);
  const run = start(1), other = start(2);
  const seq = send(run, "claude", "private question");
  assert.deepEqual(page(other).events, []);
  assert.equal(page(run).events[0].actor, "claude");
  assert.equal(unread(db, "claude"), 0);
  const receipt = inbox("claude")[0];
  assert.equal(receipt.kind, "worker.sent");
  assert.equal(receipt.promptId, run.promptId);
  assert.equal(receipt.instance, run.instance);
  assert.equal(receipt.delivered, false);
  assert.equal(receipt.undelivered, false);
  const answer = { op: "send", to: "claude", body: "private answer", replyTo: seq } as const;
  assert.throws(() => worker(other, answer), /MISSING/);
  assert.throws(() => worker(run, { ...answer, to: "user" }), /MISSING/);
  assert.throws(() => worker(other, { op: "ack", seq }), /MISSING/);
  assert.throws(() => send(run, "claude", "own message", seq), /MISSING/);
  const reply = worker(run, answer) as { seq: number };
  assert.equal(unread(db, "claude"), 1);
  assert.deepEqual(inbox("user"), []);
  const [incoming, sent] = inbox("claude");
  assert.equal(incoming.kind, "worker.message");
  assert.equal(incoming.actor, "team");
  assert.equal(incoming.seq, reply.seq);
  assert.equal(incoming.body, answer.body);
  assert.equal(incoming.replyTo, seq);
  assert.equal(incoming.instance, run.instance);
  assert.equal(incoming.promptId, run.promptId);
  assert.equal(sent.delivered, true);
  for (const target of [reply.seq, seq]) {
    assert.throws(() => journal("claude").message("wrong channel", target), /MISSING/);
  }
  assert.throws(() => worker(run, { op: "ack", seq: reply.seq }), /MISSING/);
  assert.throws(() => worker(run, { ...answer, replyTo: reply.seq }), /MISSING/);
  assert.throws(() => send(run, "user", "wrong peer", reply.seq), /MISSING/);
  assert.throws(() => send(other, "claude", "wrong run", reply.seq), /MISSING/);
  send(run, "claude", "follow-up", reply.seq);
  assert.equal(page(run, seq).events[0].replyTo, reply.seq);
  worker(other, { op: "send", to: "user", body: "for user only" });
  assert.deepEqual(inbox("user").map(e => e.body), ["for user only"]);
  assert.equal(inbox("claude").length, 3);
  for (const event of readEvents(db, {})) {
    assert.equal(event.body, undefined);
    assert.equal(event.replyTo, undefined);
    assert.equal(event.promptId, undefined);
  }
});

test("pages are bounded and stable across interleaved mail; a read is not an acknowledgement", t => {
  const { start, send, page, worker, inbox } = setup(t);
  const a = start(1), b = start(2);
  const seqs = Array.from({ length: 11 }, () => {
    send(b, "claude", "other");
    return send(a, "user", "界".repeat(4096));
  });
  const first = page(a);
  assert.equal(first.more, true);
  assert.deepEqual(page(a), first);
  const collected: number[] = [];
  let cursor = 0;
  for (;;) {
    const result = page(a, cursor);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) < 65_536);
    assert.ok(result.cursor > cursor);
    assert.equal(result.cursor, result.events.at(-1)?.seq);
    collected.push(...result.events.map(e => e.seq));
    cursor = result.cursor;
    if (!result.more) break;
  }
  assert.deepEqual(collected, seqs);
  assert.deepEqual(page(a, cursor), { events: [], cursor, more: false });
  assert.throws(() => page(a, -1), /CURSOR/);
  assert.ok(inbox("user").every(e => e.read && !e.delivered));
  worker(a, { op: "ack", seq: seqs[0] });
  assert.equal(page(a).events[0].read, true);
  assert.equal(inbox("user").filter(e => e.delivered).length, 1);
});

test("ending a binding flags only unacknowledged receipts, including on retry with the same instance", t => {
  const { db, start, worker, send, inbox, page, journal } = setup(t);
  const run = start(1), other = start(2);
  const pending = send(run, "user", "not acknowledged");
  const acknowledged = send(run, "claude", "acknowledged");
  send(other, "user", "unrelated");
  worker(run, { op: "ack", seq: acknowledged });
  worker(run, { op: "submit", evidence: "first attempt" });
  endMail(db, { ...run, promptId: randomUUID() });
  assert.equal(page(run).events.length, 2);
  endMail(db, run);
  assert.throws(() => page(run), /STALE/);
  assert.throws(() => send(run, "user", "late"), /STALE/);
  assert.throws(() => worker(run, { op: "ack", seq: pending }), /STALE/);
  const failed = inbox("user").find(e => e.seq === pending)!;
  assert.equal(failed.undelivered, true);
  assert.equal(failed.delivered, false);
  assert.equal(failed.read, false);
  assert.equal(inbox("user").find(e => e.id === other.id)?.undelivered, false);
  assert.equal(inbox("claude")[0].delivered, true);
  assert.equal(inbox("claude")[0].undelivered, false);
  journal("user").ack(pending);
  endMail(db, run);
  assert.equal(inbox("user").find(e => e.seq === pending)?.read, true);
  db.exec("UPDATE attempts SET outcome='failed' WHERE task=1");
  const retry = start(1, 2, run.instance);
  assert.deepEqual(page(retry).events, []);
  assert.deepEqual(readProposal(db, retry), {});
  assert.deepEqual(readProposal(db, run), { evidence: "first attempt" });
  assert.throws(() => worker(retry, { op: "ack", seq: pending }), /MISSING/);
  assert.throws(() => worker(retry, { op: "send", to: "user", body: "late reply", replyTo: pending }), /MISSING/);
  send(retry, "user", "new");
  assert.deepEqual(page(retry).events.map(e => e.body), ["new"]);
});

test("worker read is scoped and evidence and block proposals never change a task or release its slot", t => {
  const { db, start, worker } = setup(t);
  const run = start(1), other = start(2);
  const before = loadTasks(db);
  assert.deepEqual(worker(run, { op: "read" }), { id: 1, attempt: 1, brief: "brief 1", criteria: "check 1" });
  worker(run, { op: "block", reason: "need input" });
  worker(run, { op: "submit", evidence: "checked" });
  assert.throws(() => worker(run, { op: "submit", evidence: "overwrite" }), /QUOTA/);
  assert.throws(() => worker(run, { op: "block", reason: "overwrite" }), /QUOTA/);
  assert.deepEqual(readProposal(db, run), { evidence: "checked", reason: "need input" });
  assert.deepEqual(readProposal(db, other), {});
  assert.deepEqual(readProposal(db, { ...run, instance: other.instance }), {});
  assert.deepEqual(loadTasks(db), before);
  assert.equal(db.prepare("SELECT outcome FROM attempts WHERE task=1").get()?.outcome, "running");
  assert.deepEqual(readEvents(db, {}).map(e => e.kind), ["worker.submit", "worker.block"]);
  assert.deepEqual(readEvents(db, { inbox: "user" }).map(e => e.kind), ["worker.block"]);
  assert.equal(unread(db, "claude"), 0);
});

test("stale, expired or mismatched run bindings cannot read or write", t => {
  const { db, meta, journal, start, worker, send } = setup(t);
  const run = start(1), expired = start(2, 1, randomUUID(), Date.now() - 1);
  for (const patch of [{ instance: randomUUID() }, { promptId: randomUUID() }, { generation: 2 }, { id: 2 },
    { epoch: 2 }, { attempt: 2 }, { deadline: run.deadline + 1 }, expired]) {
    const bad = { ...run, ...patch };
    assert.throws(() => worker(bad, { op: "read" }), /STALE/);
    assert.throws(() => worker(bad, { op: "submit", evidence: "invalid" }), /STALE/);
  }
  assert.throws(() => send(expired, "user", "late"), /STALE/);
  assert.throws(() => send({ ...run, promptId: randomUUID() }, "user", "stale"), /STALE/);
  assert.throws(() => workerMail(db, { epoch: meta.epoch + 1 }, journal("team"), run, { op: "inbox" }), /STALE/);
  const saved = loadTasks(db)[0];
  const replace = db.prepare("UPDATE tasks SET data=? WHERE id=1");
  for (const patch of [{ attempt: 2 }, { assignee: randomUUID() }, { generation: 2 }, { state: "done" }]) {
    replace.run(JSON.stringify({ ...saved, ...patch }));
    assert.throws(() => worker(run, { op: "read" }), /STALE/);
    assert.throws(() => send(run, "user", "stale"), /STALE/);
  }
  replace.run(JSON.stringify(saved));
  db.exec("UPDATE tasks SET state='unknown' WHERE id=1");
  assert.throws(() => worker(run, { op: "read" }), /STALE/);
  db.exec("UPDATE tasks SET state='running'; UPDATE attempts SET outcome='unknown'");
  assert.throws(() => worker(run, { op: "read" }), /STALE/);
  assert.equal(latest(db), 0);
});

test("recipient backpressure does not acknowledge a rejected reply or block another recipient", t => {
  const { db, journal, start, send, worker, page } = setup(t);
  const run = start(1);
  const seq = send(run, "claude", "question");
  db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<20000)
    INSERT INTO events(at,actor,kind,revision,correlation) SELECT 0,'user','task.blocked',1,'fixture' FROM n;
    INSERT INTO inbox(consumer,seq) SELECT 'claude',seq FROM events WHERE kind='task.blocked';`);
  const reply = { op: "send", to: "claude", body: "reply", replyTo: seq } as const;
  const before = latest(db);
  assert.throws(() => worker(run, reply), /QUOTA/);
  assert.equal(latest(db), before);
  assert.equal(page(run).events[0].read, false);
  worker(run, { op: "send", to: "user", body: "different recipient" });
  journal("claude").ack(before);
  worker(run, reply);
  assert.equal(page(run).events[0].read, true);
});

test("reject invalid text and bound both directions separately without exhausting other attempts", t => {
  const { db, start, worker, send } = setup(t);
  const run = start(1), other = start(2);
  for (const text of [" ", "\u200b", "a\0b", "x".repeat(4097)]) {
    assert.throws(() => worker(run, { op: "submit", evidence: text }), /INVALID/);
    assert.throws(() => worker(run, { op: "send", to: "user", body: text }), /INVALID/);
    assert.throws(() => send(run, "claude", text), /INVALID/);
  }
  assert.throws(() => worker(run, { op: "block", reason: "x".repeat(513) }), /INVALID/);
  assert.equal(latest(db), 0);
  for (let i = 0; i < 64; i++) send(run, "user", "user mail");
  assert.throws(() => send(run, "claude", "one too many"), /QUOTA/);
  const action = { op: "send", to: "claude", body: "from worker" } as const;
  for (let i = 0; i < 64; i++) worker(run, action);
  assert.throws(() => worker(run, { ...action, to: "user" }), /QUOTA/);
  send(other, "user", "still accepted");
  worker(other, action);
  worker(run, { op: "submit", evidence: "preserved quota" });
  assert.equal(latest(db), 131);
});
