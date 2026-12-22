import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TeamAction, TeamActor, TeamMutation } from "../types/index.d.ts";
import { openStorage } from "../src/team/storage.ts";
import { Board } from "../src/team/board.ts";

async function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sg-board-"));
  const cwd = mkdtempSync(join(root, "work-"));
  const live: Board[] = [];
  t.after(async () => {
    for (const board of live) await board.close();
    rmSync(root, { recursive: true, force: true });
  });
  const open = async (create = false) => {
    const board = await Board.open(root, "trial", cwd, create);
    live.push(board);
    return board;
  };
  const board = await open(true);
  const input = (action: TeamAction): TeamMutation => ({ ...board.status("user"), action, requestId: randomUUID() });
  const apply = (action: TeamAction, actor: TeamActor = "user") => board.apply(input(action), actor);
  const tasks = () => board.view({ tab: "board" }, "user").tasks;
  const inbox = (actor: TeamActor) => board.view({ tab: "inbox" }, actor).events;
  const complete = (id: number) => {
    apply({ op: "submit", id, evidence: "test passed" }, "claude");
    apply({ op: "accept", id });
  };
  return { board, open, root, cwd, input, apply, tasks, inbox, complete };
}

test("diamond: readiness, watches and downstream invalidation survive commit and takeover", async t => {
  const { board, open, apply, tasks, inbox, complete } = await setup(t);
  apply({ op: "plan", tasks: [{ title: "API" }, { title: "backend", depends: [1] }, { title: "frontend", depends: [1] },
    { title: "integrate", depends: [2,3] }, { title: "review", depends: [4] }] }, "claude");
  apply({ op: "watch", id: 4 }, "claude");
  apply({ op: "watch", id: 4 });
  complete(1);
  complete(2);
  assert.deepEqual(tasks()[3].missing, [3]);
  apply({ op: "submit", id: 3, evidence: "incomplete" }, "claude");
  assert.throws(() => apply({ op: "accept", id: 3 }, "claude"), /FORBIDDEN/);
  apply({ op: "reject", id: 3, reason: "fix header" });
  assert.equal(tasks()[3].state, "waiting");
  apply({ op: "retry", id: 3 });
  complete(3);
  assert.equal(tasks()[3].state, "ready");
  apply({ op: "edit", id: 4, patch: { title: "integration" } });
  apply({ op: "watch", id: 4 }, "claude");
  const ready = (a: TeamActor) => inbox(a).filter(e => e.kind === "task.ready" && e.id === 4);
  for (const actor of ["user", "claude"] as const) {
    assert.equal(ready(actor).length, 1);
    assert.equal(ready(actor)[0].superseded, false);
    assert.deepEqual(board.view({ tab: "rules" }, actor).watches, []);
  }
  complete(4);
  complete(5);
  assert.equal(ready("user")[0].superseded, true);
  assert.deepEqual(board.view({ tab: "board", id: 1 }, "user").impact, [2,3,4,5]);
  apply({ op: "reopen", id: 1, reason: "new API" });
  assert.deepEqual(tasks().map(t => t.state), ["ready", "waiting", "waiting", "waiting", "waiting"]);
  const last = board.status("user");
  await board.close();
  const recovered = await open();
  assert.equal(recovered.status("user").mode, "pending");
  recovered.confirm(last);
  assert.equal(recovered.status("user").unread, last.unread);
  assert.equal(recovered.status("user").epoch, last.epoch + 1);
  assert.deepEqual(recovered.view({ tab: "board" }, "user").tasks.map(t => t.state), ["ready", "waiting", "waiting", "waiting", "waiting"]);
});

test("stale writers, duplicate request IDs, invalid batches and readers cannot partially commit", async t => {
  const { board, input, open, tasks } = await setup(t);
  const action = input({ op: "plan", tasks: [{ title: "a" }] });
  const stale = input({ op: "plan", tasks: [{ title: "b" }] });
  assert.deepEqual(board.apply(action, "claude"), { revision: 1, replay: false });
  assert.deepEqual(board.apply(action, "claude"), { revision: 1, replay: true });
  assert.throws(() => board.apply(stale, "claude"), /STALE/);
  assert.throws(() => board.apply({ ...action, action: stale.action }, "claude"), /CONFLICT/);
  const reader = await open();
  assert.equal(reader.status("user").mode, "reader");
  const before = board.status("user");
  assert.equal(before.unread, 1);
  assert.equal(reader.status("user").unread, 0);
  const cycle = input({ op: "plan", tasks: [{ title: "b", depends: [3] }, { title: "c", depends: [2] }] });
  assert.throws(() => reader.apply(cycle, "user"), /READ_ONLY/);
  assert.throws(() => board.apply(cycle, "user"), /CYCLE/);
  assert.deepEqual(board.status("user"), before);
  assert.equal(tasks().length, 1);
  board.apply(input({ op: "block", id: 1, reason: "wait" }), "user");
  assert.equal(reader.view({ tab: "board" }, "user").tasks[0].state, "blocked");
  await board.close();
  assert.throws(() => reader.confirm(before), /EXPIRED/);
  const takeover = await open();
  assert.throws(() => takeover.confirm(before), /STALE/);
  takeover.confirm(takeover.status("user"));
  assert.throws(() => takeover.apply(action, "claude"), /STALE/);
});

test("events wake after commit only, cursor reads and timeout do not consume private messages", async t => {
  const { board, apply, inbox } = await setup(t);
  const signal = new AbortController();
  const wait = (cursor: number, ms = 5000) => board.wait("trial", 1, cursor, ms, signal.signal);
  const pending = wait(0);
  apply({ op: "message", body: "not shared in feed" });
  const first = await pending;
  assert.equal(first.events.length, 1);
  assert.ok(!JSON.stringify(first).includes("not shared"));
  assert.deepEqual(await wait(0), first);
  assert.equal(inbox("claude")[0].body, "not shared in feed");
  assert.equal(inbox("user").length, 0);
  assert.throws(() => apply({ op: "ack", seq: first.cursor }), /MISSING/);
  assert.throws(() => apply({ op: "message", body: "self", replyTo: first.cursor }), /MISSING/);
  assert.equal((await wait(first.cursor, 1)).unread, 1);
  const abort = wait(first.cursor);
  signal.abort();
  await assert.rejects(abort, /abort/i);
  apply({ op: "message", body: "received", replyTo: first.cursor }, "claude");
  apply({ op: "ack", seq: first.cursor }, "claude");
  assert.equal(board.status("claude").unread, 0);
  assert.equal(inbox("user")[0].replyTo, first.cursor);
  assert.equal(inbox("user")[0].body, "received");
  await assert.rejects(board.wait("trial", 1, 999, 0, new AbortController().signal), /CURSOR/);
});

test("mail and watches do not stale a pending approval or spuriously wake a feed listener", async t => {
  const { board, input, apply } = await setup(t);
  apply({ op: "plan", tasks: [{ title: "review" }, { title: "after", depends: [1] }] });
  apply({ op: "submit", id: 1, evidence: "checked" }, "claude");
  const accept = input({ op: "accept", id: 1 });
  const cursor = board.status("user").latest;
  const wait = board.wait("trial", 1, cursor, 3000, new AbortController().signal);
  apply({ op: "watch", id: 2 }, "claude");
  await new Promise(resolve => setImmediate(resolve));
  apply({ op: "message", body: "a question" }, "claude");
  const page = await wait;
  assert.equal(page.events[0]?.kind, "message.received");
  apply({ op: "ack", seq: page.cursor });
  assert.equal(board.status("user").revision, accept.revision);
  board.apply(accept, "user");
  assert.equal(board.status("claude").unread, 1);
});

test("full journal still permits takeover, acknowledgment and an offline backup verified by reopening", async t => {
  const { board, open, root, cwd, apply } = await setup(t);
  apply({ op: "plan", tasks: [{ title: "must survive" }] });
  const item = board.view({ tab: "inbox" }, "user").events[0];
  await board.close();
  const storage = await openStorage(root, "trial", false);
  storage.db.exec("INSERT INTO events(seq,at,actor,kind,revision,correlation) VALUES(100000,0,'user','test.limit',1,'test')");
  await storage.close();
  const full = await open();
  const pending = full.status("user");
  assert.equal(pending.remaining, 0);
  full.confirm(pending);
  const current = full.status("user");
  assert.equal(current.mode, "owner");
  assert.throws(() => full.apply({ ...current, requestId: randomUUID(), action: { op: "submit", id: 1, evidence: "no" } }, "user"), /QUOTA/);
  full.apply({ ...current, requestId: randomUUID(), action: { op: "ack", seq: item.seq } }, "user");
  await full.close();
  const backup = mkdtempSync(join(root, "backup-"));
  const folder = join(backup, "teams", "trial");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  copyFileSync(join(root, "teams", "trial", "board.sqlite"), join(folder, "board.sqlite"));
  const restored = await Board.open(backup, "trial", cwd, false);
  try {
    restored.confirm(restored.status("user"));
    assert.equal(restored.status("user").unread, 0);
    assert.equal(restored.view({ tab: "board" }, "user").tasks[0].state, "ready");
  } finally { await restored.close(); }
});

test("inbox paging follows the recipient sequence, not feed gaps or read status", async t => {
  const { board, apply } = await setup(t);
  for (let i = 1; i <= 25; i++) {
    apply({ op: "message", body: "item " + i });
    apply({ op: "message", body: "other" }, "claude");
  }
  apply({ op: "ack", seq: 43 }, "claude");
  const first = board.view({ tab: "inbox" }, "claude");
  const second = board.view({ tab: "inbox", offset: first.next }, "claude");
  assert.equal(first.more, true);
  assert.equal(second.more, false);
  assert.equal(first.events[3].read, true);
  assert.deepEqual([...first.events, ...second.events].map(e => e.body), Array.from({ length: 25 }, (_, i) => "item " + (25 - i)));
});

test("after SIGKILL, recover a committed board without sending incomplete boards into an Open/Create loop", async t => {
  const { root, cwd, board, apply, open } = await setup(t);
  apply({ op: "plan", tasks: [{ title: "committed" }] });
  await board.close();
  const script = `
    import { openStorage } from "./src/team/storage.ts";
    import { initialize } from "./src/team/journal.ts";
    const { db } = await openStorage(process.argv[1], "partial", true);
    db.exec("BEGIN IMMEDIATE");
    initialize(db, "partial", process.argv[2], "fixture");
    const trial = await openStorage(process.argv[1], "trial", false);
    trial.db.exec("PRAGMA cache_size=1; BEGIN IMMEDIATE; UPDATE tasks SET data=hex(zeroblob(131072))");
    process.kill(process.pid, "SIGKILL");
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, root, cwd], { cwd: join(import.meta.dirname, "..") });
  assert.equal(child.signal, "SIGKILL", child.stderr.toString());
  const journal = join(root, "teams", "trial", "board.sqlite-journal");
  await assert.rejects(open(true), /Try Open board/);
  assert.ok(existsSync(journal));
  assert.equal((await open()).view({ tab: "board" }, "user").tasks[0].title, "committed");
  assert.ok(!existsSync(journal));

  const file = join(root, "teams", "partial", "board.sqlite");
  const partial = (create: boolean) => Board.open(root, "partial", cwd, create);
  const keep = /Keep the folder and choose another board name/;
  const before = [readFileSync(file), readFileSync(file + "-journal")];
  await assert.rejects(partial(true), /Try Open board/);
  await assert.rejects(partial(false), keep);
  assert.deepEqual([readFileSync(file), readFileSync(file + "-journal")], before);
  writeFileSync(file, "");
  await assert.rejects(partial(true), keep);
  await assert.rejects(partial(false), keep);
  unlinkSync(file);
  await assert.rejects(partial(true), keep);
  await assert.rejects(partial(false), keep);
});

test("interrupted creation can resume an empty file or header but cannot replace committed tasks", async t => {
  const { root, cwd } = await setup(t);
  const storage = await openStorage(root, "partial", true);
  await storage.close();
  const open = (create: boolean) => Board.open(root, "partial", cwd, create);
  await assert.rejects(open(false), /incomplete initialization/);
  await (await open(true)).close();
  const path = join(root, "teams", "empty");
  mkdirSync(path, { mode: 0o700 });
  writeFileSync(join(path, "board.sqlite"), "", { mode: 0o600 });
  const empty = (create: boolean) => Board.open(root, "empty", cwd, create);
  await assert.rejects(empty(false), /INCOMPLETE:.*Create board/);
  const board = await empty(true);
  board.apply({ ...board.status("user"), requestId: randomUUID(), action: { op: "plan", tasks: [{ title: "preserved" }] } }, "user");
  await board.close();
  await assert.rejects(empty(true), /EXISTS/);
  const reopened = await empty(false);
  try { assert.equal(reopened.view({ tab: "board" }, "user").tasks[0].title, "preserved"); }
  finally { await reopened.close(); }
});

test("reader lock retries expire and the next read can recover without reopening", async t => {
  const { board, root, open } = await setup(t);
  await board.close();
  const writer = await openStorage(root, "trial", false);
  try {
    const reader = await open();
    assert.equal(reader.status("user").mode, "reader");
    writer.db.exec("BEGIN EXCLUSIVE");
    const start = performance.now();
    assert.throws(() => reader.status("user"), /locked/);
    const elapsed = performance.now() - start;
    assert.ok(elapsed >= 150 && elapsed < 1500, "reader lock budget: " + elapsed);
    writer.db.exec("ROLLBACK");
    assert.equal(reader.status("user").mode, "reader");
  } finally { await writer.close(); }
});

test("a slow subscriber cannot veto graph writes or delivery to the other consumer", async t => {
  const { board, root, open, apply } = await setup(t);
  apply({ op: "plan", tasks: [{ title: "review" }] });
  apply({ op: "subscribe", topic: "task.blocked", enabled: true, version: 0 }, "claude");
  await board.close();
  const storage = await openStorage(root, "trial", false);
  try {
    storage.db.exec(`BEGIN;
      WITH RECURSIVE n(i) AS (VALUES(3) UNION ALL SELECT i+1 FROM n WHERE i<20002)
      INSERT INTO events(seq,at,actor,kind,revision,correlation)
        SELECT i,0,'user','task.blocked',1,'fixture' FROM n;
      INSERT INTO inbox(consumer,seq) SELECT 'claude',seq FROM events WHERE seq>=3;
      COMMIT;`);
  } finally { await storage.close(); }
  const current = await open();
  current.confirm(current.status("user"));
  const write = (action: TeamAction, actor: TeamActor = "user") => current.apply({
    ...current.status(actor), requestId: randomUUID(), action,
  }, actor);
  assert.equal(current.status("claude").unread, 20000);
  write({ op: "block", id: 1, reason: "stop" });
  assert.equal(current.view({ tab: "board" }, "user").tasks[0].state, "blocked");
  assert.equal(current.status("claude").unread, 20001);
  const latest = current.status("user").latest;
  assert.throws(() => write({ op: "message", body: "too many" }), /QUOTA/);
  assert.equal(current.status("user").latest, latest);
  write({ op: "message", body: "opposite direction" }, "claude");
  assert.equal(current.view({ tab: "inbox" }, "user").events[0].body, "opposite direction");
  write({ op: "ack", seq: latest }, "claude");
  write({ op: "ack", seq: 3 }, "claude");
  write({ op: "message", body: "room again" });
  assert.equal(current.status("claude").unread, 20000);
});

test("ready notice detail follows actual membership per actor and generation across policy changes", async t => {
  const { board, apply, inbox } = await setup(t);
  const notice = (actor: TeamActor = "user") => board.view({ tab: "board", id: 1 }, actor).readyNotice;
  const toggle = (enabled: boolean, version: number) => apply({ op: "subscribe", topic: "task.ready", enabled, version });
  toggle(false, 0);
  apply({ op: "plan", tasks: [{ title: "first" }] });
  toggle(true, 1);
  assert.equal(notice(), "missing");
  apply({ op: "watch", id: 1 });
  assert.equal(notice(), "unread");
  assert.equal(notice("claude"), "missing");
  apply({ op: "ack", seq: inbox("user")[0].seq });
  toggle(false, 2);
  assert.equal(notice(), "read");
  apply({ op: "watch", id: 1 });
  assert.equal(inbox("user").length, 1);
  assert.equal(board.status("user").unread, 0);
  apply({ op: "edit", id: 1, patch: { brief: "next generation" } });
  assert.equal(notice(), "missing");
  toggle(true, 3);
  apply({ op: "edit", id: 1, patch: { brief: "subscribed" } });
  assert.equal(notice(), "unread");
  apply({ op: "ack", seq: inbox("user")[0].seq });
  toggle(false, 4);
  assert.equal(notice(), "read");
  assert.equal(inbox("user").length, 2);
});

test("continuous filters are isolated, prospective and deduplicated with ready watches", async t => {
  const { board, apply, input, inbox, complete, open } = await setup(t);
  const rules = (actor: TeamActor) => board.view({ tab: "rules" }, actor).rules!;
  assert.deepEqual(rules("user").topics, ["task.ready"]);
  assert.deepEqual(rules("claude").topics, []);
  const mute = input({ op: "subscribe", topic: "task.ready", enabled: false, version: 0 });
  board.apply(mute, "user");
  assert.equal(board.apply(mute, "user").replay, true);
  assert.throws(() => board.apply({ ...mute, requestId: randomUUID() }, "user"), /STALE/);
  apply({ op: "plan", tasks: [{ title: "api" }, { title: "ui", depends: [1] }, { title: "more", depends: [1] }] });
  assert.equal(inbox("user").length, 0);
  apply({ op: "subscribe", topic: "task.ready", enabled: true, version: 0 }, "claude");
  assert.equal(inbox("claude").length, 0);
  apply({ op: "watch", id: 2 }, "claude");
  apply({ op: "watch", id: 2 });
  complete(1);
  assert.deepEqual(inbox("user").map(e => [e.kind, e.id]), [["task.ready", 2], ["task.submitted", 1]]);
  assert.deepEqual(inbox("claude").map(e => e.id), [3, 2]);
  apply({ op: "subscribe", topic: "task.ready", enabled: false, version: 1 }, "claude");
  apply({ op: "plan", tasks: [{ title: "later" }] });
  assert.equal(inbox("claude").length, 2);
  apply({ op: "submit", id: 2, evidence: "ok" }, "claude");
  assert.equal(inbox("user")[0].kind, "task.submitted");
  await board.close();
  const reopened = await open();
  reopened.confirm(reopened.status("user"));
  assert.deepEqual(reopened.view({ tab: "rules" }, "claude").rules, { version: 2, topics: [], cursor: 0 });
});

test("only explicit contiguous feed checkpoints survive takeover, independently of inbox ack", async t => {
  const { board, open, root, apply } = await setup(t);
  apply({ op: "message", body: "item" });
  apply({ op: "message", body: "second" });
  const signal = new AbortController().signal;
  const first = await board.wait("trial", 1, 0, 0, signal);
  assert.equal(board.view({ tab: "rules" }, "claude").rules!.cursor, 0);
  assert.throws(() => apply({ op: "checkpoint", after: 0, seq: 3 }, "claude"), /CURSOR/);
  apply({ op: "checkpoint", after: 0, seq: first.cursor }, "claude");
  assert.throws(() => apply({ op: "checkpoint", after: 0, seq: 1 }, "claude"), /STALE/);
  assert.equal(board.status("claude").unread, 2);
  assert.equal(board.view({ tab: "rules" }, "user").rules!.cursor, 0);
  await board.close();
  const storage = await openStorage(root, "trial", false);
  storage.db.exec("INSERT INTO events(seq,at,actor,kind,revision,correlation) VALUES(4,0,'user','test.gap',0,'test')");
  await storage.close();
  const current = await open();
  current.confirm(current.status("user"));
  const cursor = current.view({ tab: "rules" }, "claude").rules!.cursor;
  assert.equal(cursor, 2);
  await assert.rejects(current.wait("trial", 2, cursor, 0, signal), /GAP/);
  assert.throws(() => current.apply({ ...current.status("claude"), requestId: randomUUID(),
    action: { op: "checkpoint", after: cursor, seq: 4 } }, "claude"), /GAP/);
});

test("failed migration rolls back new tables, epoch and feed without erasing legacy evidence", async t => {
  const { board, root, apply, open } = await setup(t);
  apply({ op: "plan", tasks: [{ title: "evidence" }] });
  apply({ op: "submit", id: 1, evidence: "unchanged" });
  await board.close();
  const storage = await openStorage(root, "trial", false);
  storage.db.exec("DROP TABLE worker_receipts; DROP TABLE worker_proposals; DROP TABLE worker_mail; DROP TABLE claims; DROP TABLE attempts; DROP TABLE subscriptions; DROP TABLE consumers; CREATE TABLE subscriptions(x); PRAGMA user_version=1");
  await storage.close();
  const pending = await open();
  const before = pending.status("user");
  assert.throws(() => pending.confirm(before, true), /already exists/);
  assert.deepEqual(pending.status("user"), before);
  assert.equal(pending.view({ tab: "board" }, "user").tasks[0].evidence, "unchanged");
  await pending.close();
  const reopened = await openStorage(root, "trial", false);
  try {
    assert.equal(reopened.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='consumers'").get(), undefined);
    assert.equal(reopened.db.prepare("PRAGMA user_version").get()?.user_version, 1);
  } finally { await reopened.close(); }
});

test("replacing a workspace fails closed without changing the committed board", async t => {
  const { board, open, input, cwd } = await setup(t);
  const action = input({ op: "plan", tasks: [{ title: "never" }] });
  renameSync(cwd, cwd + "-old");
  assert.throws(() => board.status("user"), /WORKSPACE: cannot access/);
  mkdirSync(cwd);
  assert.throws(() => board.apply(action, "user"), /WORKSPACE/);
  await board.close();
  await assert.rejects(open(), /WORKSPACE/);
});

test("owner review count spans byte-limited pages and follows the exact board revision", async t => {
  const { board, apply, open } = await setup(t);
  apply({ op: "plan", tasks: Array.from({ length: 23 }, (_, n) => ({ title: String(n), brief: "界".repeat(4000) })) });
  for (const id of [21, 23]) apply({ op: "submit", id, evidence: "review me" }, "claude");
  const first = board.view({ tab: "board" }, "user");
  assert.equal(first.more, true);
  assert.ok(first.tasks.every(task => task.state !== "in_review"));
  assert.equal(first.current?.reviews, 2);
  const reviews = board.view({ tab: "board", state: "in_review" }, "user");
  assert.deepEqual(reviews.tasks.map(task => task.id), [21, 23]);
  assert.equal(reviews.current?.revision, first.current?.revision);
  assert.equal((await open()).view({ tab: "board" }, "user").current?.reviews, undefined);
  apply({ op: "accept", id: 21 });
  const detail = board.view({ tab: "board", id: 21 }, "user");
  assert.notEqual(detail.current?.revision, first.current?.revision);
  assert.equal(detail.current?.reviews, 1);
  apply({ op: "reject", id: 23, reason: "check again" });
  assert.equal(board.view({ tab: "inbox" }, "user").current?.reviews, 0);
});

test("board pagination is bounded by bytes as well as rows", async t => {
  const { board, apply } = await setup(t);
  apply({ op: "plan", tasks: Array.from({ length: 42 }, (_, n) => ({ title: String(n), brief: "界".repeat(4000) })) });
  let offset = 0;
  const ids = [];
  for (;;) {
    const page = board.view({ tab: "board", offset }, "user");
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 128 * 1024);
    assert.ok(page.tasks.length <= 20);
    ids.push(...page.tasks.map(t => t.id));
    if (!page.more) break;
    assert.ok(page.next > offset);
    offset = page.next;
  }
  assert.deepEqual(ids, Array.from({ length: 42 }, (_, n) => n + 1));
});
