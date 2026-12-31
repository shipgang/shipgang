import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { TeamAction, TeamActor, TeamDispatch, TeamResult, TeamRun } from "../plugin/types/index.d.ts";
import { hiddenCharacters } from "../plugin/shared/characters.ts";
import { Board } from "../src/team/board.ts";
import { MAX_EVENTS } from "../src/team/journal.ts";
import { openStorage } from "../src/team/storage.ts";

async function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "sg-attempts-"));
  const boards: Board[] = [];
  t.after(async () => {
    for (const board of boards) await board.close();
    rmSync(root, { recursive: true, force: true });
  });
  const open = async (create = false) => {
    const board = await Board.open(root, "trial", root, create);
    boards.push(board);
    return board;
  };
  const board = await open(true);
  const instance = randomUUID();
  apply(board, { op: "plan", tasks: [{ title: "root", brief: "do this" },
    { title: "child", brief: "then this", depends: [1] }, { title: "other", brief: "independent" }] });
  apply(board, { op: "assign", id: 1, instance }, "claude");
  return { board, root, instance, open, storage: () => openStorage(root, "trial", false) };
}

function apply(board: Board, action: TeamAction, actor: TeamActor = "user") {
  return board.apply({ ...board.status(actor), action, requestId: randomUUID() }, actor);
}

const detail = (board: Board, id = 1) => board.view({ tab: "board", id }, "user");
const task = (board: Board, id = 1) => detail(board, id).tasks[0];
const success: TeamResult = { stop: "end_turn", text: "redacted worker output", truncated: false, usage: { inputTokens: 64 } };

function offer(board: Board, id = 1) {
  const { current, tasks: [task] } = detail(board, id);
  const instance = task.assignee ?? randomUUID();
  const action: Extract<TeamDispatch, { op: "dispatch" }> = { ...current!, op: "dispatch", id, instance,
    offer: randomUUID(), promptHash: "checked-by-transport", generation: task.generation, taskRevision: task.revision };
  const run: TeamRun = { id, instance, epoch: action.epoch, generation: task.generation, attempt: task.attempt + 1,
    promptId: randomUUID(), agent: "local", policy: "ask", sandbox: "read-only", model: "test",
    transcript: "/trial/log", deadline: Date.now() + 60_000 };
  return { action, run };
}

function start(board: Board, id = 1) {
  const { action, run } = offer(board, id);
  board.dispatch(action, run);
  return run;
}

function resolution(board: Board, run: TeamRun): Extract<TeamDispatch, { op: "resolve_run" }> {
  return { ...board.status("user"), op: "resolve_run", id: run.id, instance: run.instance, promptId: run.promptId,
    stopped: true, reason: "checked for side effects" };
}

test("a batch debit rolls back with a refused intent; skips, duplicates and exhaustion cannot start", async t => {
  const { board, instance } = await setup(t);
  apply(board, { op: "assign", id: 3, instance });
  const first = offer(board);
  const batch = { id: randomUUID(), ordinal: 1, digest: "reviewed", limit: 1 };
  assert.throws(() => board.dispatch(first.action, { ...first.run, batch: { ...batch, ordinal: 2 } }), /STALE/);
  assert.equal(detail(board).run, undefined);
  board.dispatch(first.action, { ...first.run, batch });
  board.complete(first.run, success);
  const next = offer(board, 3);
  for (const invalid of [batch, { ...batch, ordinal: 2 }, { ...batch, ordinal: 2, limit: 2 }, { ...batch, ordinal: 2, limit: 2, digest: "swapped" }]) {
    assert.throws(() => board.dispatch(next.action, { ...next.run, batch: invalid }), /STALE/);
    assert.equal(detail(board, 3).run, undefined);
  }
});

test("assignment renews ready once and validates live workers only on fresh, unreplayed writes", async t => {
  const { board, instance } = await setup(t);
  assert.equal(task(board).generation, 2);
  apply(board, { op: "assign", id: 1, instance });
  assert.equal(task(board).generation, 2);
  const action = { op: "assign", id: 1, instance: null } as const;
  const input = { ...board.status("user"), requestId: randomUUID(), action };
  let checks = 0;
  const check = () => { checks++; };
  assert.throws(() => board.apply(input, "user", () => { throw new Error("offline"); }), /offline/);
  assert.equal(task(board).assignee, instance);
  board.apply(input, "user", check);
  assert.equal(board.apply(input, "user", check).replay, true);
  assert.throws(() => board.apply({ ...input, requestId: randomUUID() }, "user", check), /STALE/);
  assert.equal(checks, 1);
  assert.equal(task(board).assignee, undefined);
  assert.equal(task(board).generation, 3);
  const ready = board.view({ tab: "inbox", id: 1 }, "user").events;
  assert.deepEqual(ready.map(e => [e.generation, e.superseded]), [[3, false], [2, true], [1, true]]);
  assert.throws(() => start(board), /STALE/);
  assert.throws(() => apply(board, { op: "assign", id: 1, instance: "alias" }), /INVALID/);
  apply(board, { op: "assign", id: 2, instance });
  assert.equal(task(board, 2).generation, 0);
  assert.throws(() => start(board, 2), /INVALID_STATE/);
  apply(board, { op: "assign", id: 1, instance });
  apply(board, { op: "edit", id: 1, patch: { brief: "  \n" } });
  assert.throws(() => start(board), /INVALID_STATE/);
});

test("dispatch fences stale identity, graph and worker; completion tolerates unrelated revisions only", async t => {
  const { board, instance, open } = await setup(t);
  apply(board, { op: "assign", id: 3, instance });
  const { action, run } = offer(board);
  const before = board.status("user");
  const reader = await open();
  assert.throws(() => reader.dispatch(action, run), /READ_ONLY/);
  for (const patch of [{ epoch: 2 }, { revision: 0 }, { board: "elsewhere" }, { taskRevision: 0 }, { generation: 1 },
    { instance: randomUUID() }, { id: 3 }]) {
    assert.throws(() => board.dispatch({ ...action, ...patch }, run), /STALE/);
  }
  const wrong = [{ epoch: 2 }, { attempt: 2 }, { id: 3 }, { generation: 1 }, { instance: randomUUID() }];
  for (const patch of [...wrong, { deadline: 1 }, { deadline: Infinity }, { promptId: "" }]) {
    assert.throws(() => board.dispatch(action, { ...run, ...patch }), /STALE|INVALID/);
  }
  assert.deepEqual(board.status("user"), before);
  board.dispatch(action, run);
  assert.deepEqual(detail(reader).run, run);
  assert.equal(task(board).state, "running");
  assert.throws(() => board.dispatch(action, run), /STALE/);
  assert.throws(() => start(board, 3), /BUSY/);
  assert.throws(() => apply(board, { op: "assign", id: 1, instance: null }), /INVALID_STATE/);
  assert.throws(() => apply(board, { op: "edit", id: 1, patch: { brief: "replace" } }), /INVALID_STATE/);
  apply(board, { op: "edit", id: 3, patch: { title: "rename" } });
  const running = board.status("user");
  for (const patch of [...wrong, { promptId: randomUUID() }]) {
    assert.throws(() => board.complete({ ...run, ...patch }, success), /STALE/);
  }
  assert.throws(() => reader.complete(run, success), /READ_ONLY/);
  assert.deepEqual(board.status("user"), running);
  const wait = board.wait("trial", 1, running.latest, 1000, new AbortController().signal);
  board.complete(run, success);
  assert.throws(() => board.complete(run, success), /STALE/);
  const event = (await wait).events[0];
  assert.deepEqual([event.actor, event.kind, event.attempt, event.generation], ["team", "task.submitted", 1, 2]);
  assert.equal(board.status("user").unread, running.unread + 1);
  assert.equal(board.view({ tab: "inbox" }, "user").events[0].seq, event.seq);
  assert.equal(task(board).submittedBy, "team");
  assert.deepEqual(detail(board).run, { ...run, result: success });
  assert.equal(task(board, 2).state, "waiting");
  for (const tab of ["board", "feed", "inbox"] as const) {
    const page = board.view({ tab }, "user");
    assert.equal(page.run, undefined);
    assert.ok(!JSON.stringify(page).includes(success.text));
  }
  assert.throws(() => apply(board, { op: "accept", id: 1 }, "claude"), /FORBIDDEN/);
  apply(board, { op: "accept", id: 1 });
  assert.equal(task(board, 2).state, "ready");
});

test("unknown needs user confirmation and an explicit retry; preserve prior results and reject late output", async t => {
  const { board, storage, instance } = await setup(t);
  const first = start(board);
  const lost = { ...success, stop: "lost", error: "connection dropped" };
  board.complete(first, lost);
  const unknown = board.status("user");
  assert.equal(task(board).state, "unknown");
  assert.equal(board.view({ tab: "inbox" }, "user").events[0].kind, "task.unknown");
  assert.throws(() => apply(board, { op: "retry", id: 1 }), /INVALID_STATE/);
  assert.throws(() => apply(board, { op: "assign", id: 1, instance: null }), /INVALID_STATE/);
  assert.throws(() => start(board), /INVALID_STATE/);
  const resolve = resolution(board, first);
  assert.throws(() => apply(board, resolve as unknown as TeamAction, "claude"), /INVALID_ACTION/);
  for (const patch of [{ stopped: false }, { reason: " " }, { evidence: "" }, { instance: randomUUID() },
    { promptId: randomUUID() }, { revision: 0 }, { id: 3 }, { epoch: 2 }]) {
    assert.throws(() => board.resolveRun({ ...resolve, ...patch } as typeof resolve), /STALE|INVALID/);
  }
  assert.deepEqual(board.status("user"), unknown);
  board.resolveRun(resolve);
  assert.equal(task(board).state, "failed");
  assert.equal(task(board).reason, resolve.reason);
  assert.deepEqual(detail(board).run?.result, lost);
  assert.throws(() => start(board), /INVALID_STATE/);
  apply(board, { op: "retry", id: 1 });
  const next = offer(board);
  assert.throws(() => board.dispatch(next.action, { ...next.run, promptId: first.promptId }), /CONFLICT/);
  const second = start(board);
  assert.equal(second.instance, instance);
  assert.equal(second.attempt, 2);
  assert.equal(second.generation, first.generation + 1);
  assert.equal(detail(board).run?.result, undefined);
  assert.throws(() => board.complete(first, success), /STALE/);
  board.complete(second, { ...success, stop: "cancelled" });
  assert.equal(task(board).state, "cancelled");
  assert.equal(task(board, 2).state, "waiting");
  assert.equal(board.view({ tab: "inbox" }, "user").events[0].kind, "task.cancelled");
  await board.close();
  const stored = await storage();
  try {
    const rows = stored.db.prepare("SELECT outcome,result FROM attempts ORDER BY attempt").all();
    assert.deepEqual(rows.map(row => row.outcome), ["failed", "cancelled"]);
    assert.deepEqual(JSON.parse(String(rows[0].result)), lost);
  } finally { await stored.close(); }
});

test("empty, invisible, contradictory or nonstandard stops never imply a successful review", async t => {
  const { board } = await setup(t);
  for (const patch of [{ text: " \n" }, { text: "\u200B\u202E" }, { error: "failure" }, { stop: "max_tokens" }, { stop: "timeout" }]) {
    const run = start(board);
    board.complete(run, { ...success, ...patch });
    assert.equal(task(board).state, "unknown");
    assert.equal(task(board).submittedBy, undefined);
    board.resolveRun(resolution(board, run));
    apply(board, { op: "retry", id: 1 });
  }
  const run = start(board);
  board.complete(run, { ...success, truncated: true });
  assert.equal(task(board).state, "in_review");
  assert.match(task(board).evidence, /truncated/);
  assert.equal(detail(board).run?.result?.truncated, true);
});

test("only confirmed takeover marks running unknown and accepts evidence against the original prompt", async t => {
  const { board, open } = await setup(t);
  const run = start(board);
  const before = board.status("user");
  await board.close();
  const pending = await open();
  assert.equal(task(pending).state, "running");
  assert.throws(() => pending.complete(run, success), /READ_ONLY/);
  assert.throws(() => pending.resolveRun(resolution(pending, run)), /READ_ONLY/);
  pending.confirm(before);
  assert.equal(task(pending).state, "unknown");
  assert.deepEqual(detail(pending).run, run);
  assert.equal(pending.status("user").unread, before.unread + 1);
  assert.throws(() => pending.complete(run, success), /STALE/);
  const resolve = resolution(pending, run);
  assert.throws(() => pending.resolveRun({ ...resolve, epoch: run.epoch }), /STALE/);
  pending.resolveRun({ ...resolve, evidence: "inspected output" });
  assert.equal(task(pending).state, "in_review");
  assert.equal(task(pending).submittedBy, "user");
  assert.equal(task(pending).reason, resolve.reason);
  assert.equal(task(pending).evidence, "inspected output");
  assert.equal(task(pending, 2).state, "waiting");
  assert.throws(() => pending.resolveRun(resolution(pending, run)), /STALE/);
});

test("ordinary events cannot consume space needed for completion, recovery and resolution", async t => {
  const { board, open, storage } = await setup(t);
  apply(board, { op: "assign", id: 3, instance: randomUUID() });
  await board.close();
  const fixture = await storage();
  fixture.db.prepare("INSERT INTO events(seq,at,actor,kind,revision,correlation) VALUES(?,0,'user','test.limit',1,'test')")
    .run(MAX_EVENTS - 7);
  await fixture.close();
  const owner = await open();
  owner.confirm(owner.status("user"));
  const first = start(owner);
  const second = start(owner, 3);
  assert.equal(owner.status("user").remaining, 0);
  assert.throws(() => apply(owner, { op: "message", body: "too full" }), /QUOTA/);
  assert.throws(() => apply(owner, { op: "plan", tasks: [{ title: "no room" }] }), /QUOTA/);
  owner.complete(first, { ...success, stop: "deadline" });
  const last = owner.status("user");
  assert.equal(last.remaining, 0);
  await owner.close();
  const takeover = await open();
  takeover.confirm(last);
  assert.equal(takeover.status("user").unread, last.unread + 1);
  assert.equal(takeover.status("user").remaining, 0);
  assert.equal(task(takeover, 3).state, "unknown");
  for (const run of [first, second]) takeover.resolveRun(resolution(takeover, run));
  assert.equal(takeover.status("user").latest, MAX_EVENTS);
});

test("insufficient recovery capacity aborts before dispatch and leaves no intent", async t => {
  const { board, open, storage } = await setup(t);
  await board.close();
  const fixture = await storage();
  fixture.db.prepare("INSERT INTO events(seq,at,actor,kind,revision,correlation) VALUES(?,0,'user','test.limit',1,'test')")
    .run(MAX_EVENTS - 3);
  await fixture.close();
  const owner = await open();
  owner.confirm(owner.status("user"));
  const before = owner.status("user");
  assert.throws(() => start(owner), /QUOTA/);
  assert.deepEqual(owner.status("user"), before);
  assert.equal(task(owner).state, "ready");
  assert.equal(task(owner).attempt, 0);
  await owner.close();
  const stored = await storage();
  try { assert.equal(stored.db.prepare("SELECT 1 FROM attempts").get(), undefined); }
  finally { await stored.close(); }
});

test("interrupted Team completion: hot journal undoes missing, reordered and torn database writes", async t => {
  const { board, root } = await setup(t);
  const { action, run } = offer(board);
  const batch = { id: randomUUID(), ordinal: 1, digest: "reviewed", limit: 1 };
  board.dispatch(action, { ...run, batch });
  const before = board.status("user");
  const file = join(root, "teams", "trial", "board.sqlite");
  // Closing another fd in the writer process can release SQLite's POSIX locks.
  function capture(name: string, journal = false) {
    execFileSync(process.execPath, ["-e",
      'const fs = require("node:fs"); for (const suffix of process.argv.slice(3)) fs.copyFileSync(process.argv[1] + suffix, process.argv[2] + suffix)',
      file, join(root, name), "", ...(journal ? ["-journal"] : [])]);
  }
  capture("stable");
  const exec = DatabaseSync.prototype.exec;
  const hook = t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) {
    if (sql === "BEGIN IMMEDIATE") exec.call(this, "PRAGMA cache_size=1; PRAGMA cache_spill=ON");
    if (sql === "COMMIT") capture("dirty", true);
    return exec.call(this, sql);
  });
  const output = { ...success, text: "Z".repeat(30_000) };
  try { board.complete(run, output); }
  finally { hook.mock.restore(); }
  assert.equal(detail(board).run?.result?.text, output.text);
  await board.close();
  const stable = readFileSync(join(root, "stable"));
  const dirty = readFileSync(join(root, "dirty"));
  const journal = readFileSync(join(root, "dirty-journal"));
  const pageWord = stable.readUInt16BE(16);
  const pageSize = pageWord === 1 ? 65_536 : pageWord;
  assert.ok(dirty.length > stable.length);
  assert.ok(journal.length > pageSize);
  const changed: number[] = [];
  for (let i = 0; i < stable.length; i++) if (dirty[i] !== stable[i]) changed.push(i);
  assert.ok(new Set(changed.map(i => Math.floor(i / pageSize))).size >= 2, "expected spills into multiple existing pages");

  // Model a durable rollback journal with different subsets of database writes reaching storage.
  const reordered = Buffer.from(stable);
  const torn = Buffer.from(dirty);
  const lastPage = Math.floor(changed.at(-1)! / pageSize) * pageSize;
  dirty.copy(reordered, lastPage, lastPage, lastPage + pageSize);
  const sectorSize = 512;
  const split = changed.find((n, i) => i > 0 && Math.floor(n / sectorSize) === Math.floor(changed[i - 1] / sectorSize));
  assert.ok(split, "expected multiple changes in a single sector");
  stable.copy(torn, split, split, (Math.floor(split / sectorSize) + 1) * sectorSize);
  assert.notDeepEqual(torn, dirty);
  for (const [name, bytes] of Object.entries({ stable, dirty, reordered, torn })) {
    const home = join(root, name + "-copy");
    const dir = join(home, "teams", "trial");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const dbPath = join(dir, "board.sqlite");
    writeFileSync(dbPath, bytes, { mode: 0o600, flag: "wx" });
    writeFileSync(dbPath + "-journal", journal, { mode: 0o600, flag: "wx" });
    const copy = await Board.open(home, "trial", root, false);
    try {
      const pending = copy.status("user");
      assert.equal(pending.revision, before.revision);
      assert.equal(pending.latest, before.latest);
      assert.equal(task(copy).state, "running");
      assert.deepEqual(detail(copy).run, { ...run, batch });
      copy.confirm(pending);
      assert.equal(task(copy).state, "unknown");
      assert.equal(task(copy, 2).state, "waiting");
      assert.equal(detail(copy).run?.result, undefined);
    } finally { await copy.close(); }
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
      assert.equal(db.prepare("PRAGMA foreign_key_check").get(), undefined);
      assert.equal(db.prepare("SELECT count(*) AS n FROM attempts").get()?.n, 1);
      assert.equal(db.prepare("SELECT revision FROM requests WHERE actor='batch' AND request=?").get(batch.id)?.revision, 1);
      assert.equal(db.prepare("SELECT 1 FROM events WHERE kind='task.submitted'").get(), undefined);
    } finally { db.close(); }
  }
});

test("a failed result commit leaves only the original intent, ready for takeover reconciliation", async t => {
  const { board, storage, open } = await setup(t);
  await board.close();
  const fixture = await storage();
  fixture.db.exec(`CREATE TRIGGER fail BEFORE INSERT ON inbox WHEN
    (SELECT kind FROM events WHERE seq=NEW.seq)='task.submitted' BEGIN SELECT raise(ABORT,'fixture failure'); END;`);
  await fixture.close();
  const owner = await open();
  owner.confirm(owner.status("user"));
  const run = start(owner);
  const before = owner.status("user");
  assert.throws(() => owner.complete(run, success), /fixture failure/);
  assert.deepEqual(owner.status("user"), before);
  assert.deepEqual(detail(owner).run, run);
  assert.equal(task(owner).state, "running");
  await owner.close();
  const takeover = await open();
  takeover.confirm(before);
  assert.equal(task(takeover).state, "unknown");
  assert.deepEqual(detail(takeover).run, run);
});

test("detail is wire-safe, byte-bounded and does not trim the durable result or copy it to graph versions", async t => {
  const { board, storage } = await setup(t);
  apply(board, { op: "edit", id: 1, patch: { brief: "界".repeat(4096), criteria: "説".repeat(4096) } });
  const run = start(board);
  const text = "unique-answer" + "界".repeat(30_000);
  board.complete(run, { ...success, text });
  const page = detail(board);
  const result = page.run!.result!;
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 98_304);
  assert.equal(result.truncated, true);
  assert.ok(result.text.length > 0 && result.text.length < 30_000);
  assert.ok(text.startsWith(result.text));
  assert.ok(!page.tasks[0].evidence.includes("unique-answer"));
  await board.close();
  const stored = await storage();
  try {
    const row = stored.db.prepare("SELECT result FROM attempts").get();
    assert.deepEqual(JSON.parse(String(row!.result)), { ...success, text: text.slice(0, 30_000), truncated: true });
    assert.equal(stored.db.prepare("SELECT 1 FROM versions WHERE data LIKE '%unique-answer%'").get(), undefined);
  } finally { await stored.close(); }
});

test("hidden, malformed and control characters cannot break result display or fabricate an end_turn", async t => {
  const { board } = await setup(t);
  const run = start(board);
  board.complete(run, { stop: "end_turn\n\u200B", text: "answer\t\u202E\n\u0000\uD800", truncated: false,
    error: "bad\r\u2060", usage: { "\u2800": 1, invalid: Infinity, totalTokens: 3 } });
  const result = detail(board).run!.result!;
  assert.equal(task(board).state, "unknown");
  assert.equal(result.truncated, true);
  assert.ok(result.text.startsWith("answer"));
  assert.ok(!result.stop.includes("\n"));
  assert.deepEqual(result.usage, { totalTokens: 3 });
  for (const field of [result.text, result.error!, result.stop]) {
    assert.equal(hiddenCharacters(field), false);
    assert.doesNotMatch(field, /(?!\n)\p{Cc}/u);
  }
});
