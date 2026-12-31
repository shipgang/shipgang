import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { cpus, release, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { Board } from "../src/team/board.ts";
import type { TeamAction, TeamActor, TeamEvent, TeamRun, WorkerCall } from "../plugin/types/index.d.ts";

// Outside npm test. node test/team-endurance.ts runs ten minutes plus seeding and is the gate; --smoke is a shorter
// wiring check. Run the file directly: under node --test the flag can be lost and the full workload runs.
const smoke = process.argv.includes("--smoke");
const seconds = smoke ? 12 : 600;
const workers = 12;
const fixture = 10_000;
const limits = { readP95: 250, writeP95: 500, ready: 1000, notifier: 10_000, rssMiB: 128,
  items: 50, bytes: 128 * 1024, drain: 60_000 };
const now = () => performance.now();
const mib = (n: number) => n / 1048576;

// Each thread consumes its own inbox. Only the board owner can commit a worker call.
function respond() {
  const port = parentPort!;
  let round = 0;
  port.on("message", ({ events }: { events: TeamEvent[] }) => {
    assert.equal(events.length, 1);
    const [request] = events;
    assert.equal(request.actor, "user");
    assert.equal(request.body, "ping " + workerData + "/" + round++);
    port.postMessage({ requestId: randomUUID(), action: { op: "send", to: "user",
      body: "reply " + request.body, replyTo: request.seq } } satisfies WorkerCall);
  });
  port.postMessage("ready");
}

function stats(samples: number[]) {
  assert.ok(samples.length);
  const sorted = samples.toSorted((a, b) => a - b);
  const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1];
  return { n: samples.length, p50: percentile(.5), p95: percentile(.95), peak: percentile(1) };
}

function seed(board: Board, cwd: string) {
  const ref = { board: "bench", epoch: 1, revision: 0 };
  function apply(action: TeamAction, actor: TeamActor = "user", requestId: string = randomUUID()) {
    const receipt = board.apply({ ...ref, action, requestId }, actor);
    assert.equal(receipt.replay, false);
    ref.revision = receipt.revision;
  }
  let edges = 0;
  for (let start = 1; start <= 1000; start += 50) {
    apply({ op: "plan", tasks: Array.from({ length: 50 }, (_, n) => {
      const id = start + n;
      const depends = id <= 20 ? [] : Array.from({ length: id <= 120 ? 6 : 5 }, (_, i) => id - i - 1);
      edges += depends.length;
      return { title: "Task " + id, brief: "sample ".repeat(60), criteria: "check fixture", depends };
    }) });
  }
  assert.equal(edges, 5000);
  const runs = Array.from({ length: workers }, (_, i) => {
    const id = i + 1, instance = randomUUID();
    apply({ op: "assign", id, instance });
    const run: TeamRun = { id, instance, agent: "fake", policy: "ask", promptId: randomUUID(), mcp: true,
      epoch: 1, attempt: 1, generation: 2, deadline: Date.now() + 1200_000, transcript: join(cwd, String(id)) };
    board.dispatch({ ...ref, id, instance, op: "dispatch", offer: randomUUID(), promptHash: "0".repeat(64),
      generation: run.generation, taskRevision: ref.revision }, run);
    ref.revision++;
    return run;
  });
  for (let i = board.status("user").latest; i < fixture; i++) apply({ op: "message", body: "fixture " + i });
  assert.equal(board.status("user").latest, fixture);
  return { runs, apply };
}

type RecordKey = { kind: string; request: string; id?: number; generation?: number; body?: string; replyTo?: number };

async function verify(root: string, expected: RecordKey[]) {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(root, "teams", "bench", "board.sqlite"), { readOnly: true });
  try {
    assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
    assert.equal(db.prepare("PRAGMA foreign_key_check").get(), undefined);
    function scalar(sql: string) { return Object.values(db.prepare(sql).get()!)[0]; }
    assert.equal(scalar("SELECT count(*) FROM tasks"), 1000);
    assert.equal(scalar("SELECT sum(json_array_length(data,'$.depends')) FROM tasks"), 5000);
    assert.equal(scalar("SELECT count(*) FROM events"), fixture + expected.length + workers);
    assert.equal(scalar("SELECT cursor FROM consumers WHERE consumer='claude'"), fixture + expected.length);
    assert.equal(scalar("SELECT count(*) FROM attempts WHERE outcome='in_review'"), workers);
    assert.equal(scalar("SELECT count(*) FROM worker_mail WHERE inbound=1 AND delivered=1 AND undelivered=0"), seconds);
    assert.equal(scalar("SELECT count(*) FROM worker_receipts"), seconds);
    assert.equal(scalar("SELECT count(*) FROM events e LEFT JOIN inbox i ON e.seq=i.seq AND i.consumer='user' WHERE e.kind='task.ready' AND i.seq IS NULL"), 0);
    const rows = db.prepare(`SELECT e.seq,e.kind,e.correlation,e.id,e.generation,m.body,m.replyTo,i.consumer
      FROM events e LEFT JOIN messages m USING(seq) LEFT JOIN inbox i USING(seq)
      WHERE e.seq>? AND e.seq<=? ORDER BY e.seq`).iterate(fixture, fixture + expected.length);
    let checked = 0;
    for (const row of rows) {
      const key = expected[checked++];
      assert.equal(row.seq, fixture + checked);
      assert.equal(row.correlation, key.request);
      assert.equal(row.kind, key.kind);
      assert.equal(row.id, key.id ?? null);
      if (key.generation) assert.equal(row.generation, key.generation);
      assert.equal(row.body, key.body ?? null);
      assert.equal(row.replyTo, key.replyTo ?? null);
      assert.equal(row.consumer, key.kind === "task.edited" ? null : key.kind === "message.received" ? "claude" : "user");
    }
    assert.equal(checked, expected.length);
    return checked;
  } finally { db.close(); }
}

async function exercise(board: Board, cwd: string, threads: Worker[]) {
  const { runs, apply } = seed(board, cwd);
  await Promise.all(runs.map(async run => {
    const thread = new Worker(new URL(import.meta.url), { workerData: run.id });
    threads.push(thread);
    assert.equal((await once(thread, "message"))[0], "ready");
  }));
  const signal = new AbortController().signal;
  let cursor = 0;
  const expected: RecordKey[] = [];
  const details: number[] = [];
  const reads: number[] = [], writes: number[] = [], ready: number[] = [], alerts: number[] = [];
  const checkpoints: number[] = [], lag: number[] = [], pending: number[] = [];
  let bytes = 0, items = 0, replay: number[] | undefined;
  function measure<T extends { events: unknown[]; tasks?: unknown[] }>(start: number, result: T) {
    bytes = Math.max(bytes, Buffer.byteLength(JSON.stringify(result)));
    items = Math.max(items, result.events.length, result.tasks?.length ?? 0);
    reads.push(now() - start);
    return result;
  }
  async function consume(drop = false) {
    const page = measure(now(), await board.wait("bench", 1, cursor, 0, signal));
    assert.ok(page.events.length);
    const seqs = page.events.map(e => e.seq);
    if (drop) { replay = seqs; return; }
    if (replay) { assert.deepEqual(seqs, replay); replay = undefined; }
    for (const event of page.events) {
      assert.equal(event.seq, ++cursor);
      if (cursor > fixture) assert.equal(event.kind, expected[cursor - fixture - 1].kind);
    }
    assert.equal(page.cursor, cursor);
    const start = now();
    apply({ op: "checkpoint", after: cursor - page.events.length, seq: cursor }, "claude");
    checkpoints.push(now() - start);
  }
  while (cursor < fixture) await consume();
  for (const run of runs) {
    board.worker(run, { action: { op: "read" }, requestId: randomUUID() });
    board.view({ tab: "board", id: run.id }, "user");
    board.view({ tab: "inbox" }, "claude");
  }
  reads.length = checkpoints.length = bytes = items = 0;
  const base = process.memoryUsage.rss();
  let peak = base, backlog = 0, disconnected = false, reconnects = 0;
  let unread = board.status("user").unread;
  const after = runs.map(() => 0);
  const replies: Promise<WorkerCall>[] = [];
  const started = now();
  const sleepUntil = async (ms: number) => {
    const remaining = started + ms - now();
    if (remaining > 0) await delay(Math.ceil(remaining));
  };
  function notify() {
    assert.equal(board.status("user").unread, unread);
    const end = now();
    for (const time of pending.splice(0)) alerts.push(end - time);
  }
  let nextNotice = 5000;
  for (let i = 0; i < seconds * 10; i++) {
    await sleepUntil(i * 100);
    lag.push(now() - started - i * 100);
    const index = i % workers, run = runs[index], phase = Math.floor(i / workers) % 10;
    const request = randomUUID(), id = run.id;
    let start = now();
    if (phase === 0) {
      const body = "ping " + id + "/" + Math.floor(i / 120);
      apply({ op: "run_message", id, promptId: run.promptId, body }, "user", request);
      writes.push(now() - start);
      expected.push({ kind: "worker.sent", request, id, body });
      const inbox = measure(now(), board.worker(run, { requestId: randomUUID(), action: { op: "inbox", after: after[index] } }) as
        { events: TeamEvent[]; cursor: number });
      after[index] = inbox.cursor;
      assert.equal(inbox.cursor, fixture + expected.length);
      replies[index] = once(threads[index], "message", { signal: AbortSignal.timeout(30_000) }).then(([value]) => value);
      threads[index].postMessage(inbox);
    } else if (phase === 1) {
      const input = await replies[index];
      assert.ok(input.action.op === "send");
      assert.equal(input.action.replyTo, after[index]);
      start = now();
      const receipt = board.worker(run, input) as { seq: number };
      writes.push(now() - start);
      expected.push({ kind: "worker.message", request: input.requestId, id, body: input.action.body, replyTo: after[index] });
      assert.equal(receipt.seq, fixture + expected.length);
      unread++;
      pending.push(start);
    } else if (phase % 2 === 0) {
      const root = 13 + ready.length % 8;
      apply({ op: "edit", id: root, patch: { brief: "edit " + i } }, "user", request);
      writes.push(now() - start);
      const generation = 2 + Math.floor(ready.length / 8);
      expected.push({ kind: "task.edited", request, id: root, generation }, { kind: "task.ready", request, id: root, generation });
      const [notice] = measure(now(), board.view({ tab: "inbox", id: root }, "user")).events;
      ready.push(now() - start);
      assert.equal(notice.seq, fixture + expected.length);
      assert.equal(notice.generation, generation);
      assert.ok(!notice.read && !notice.superseded);
      unread++;
      pending.push(start);
    } else {
      const body = "message " + i;
      apply({ op: "message", body }, "user", request);
      writes.push(now() - start);
      expected.push({ kind: "message.received", request, body });
    }
    const query = [{ tab: "board", offset: i % 50 * 20 }, { tab: "board", id },
      { tab: "inbox" }, { tab: "feed" }] as const;
    measure(now(), board.view(query[i % 4], "claude"));
    if (i % 4 === 1) details.push(reads.at(-1)!);
    backlog = Math.max(backlog, fixture + expected.length - cursor);
    if (i === seconds * 5) {
      await consume(true); // Lose a received page before checkpointing it.
      disconnected = true;
    } else if (i === seconds * 5 + (smoke ? 20 : 300)) {
      const saved = measure(now(), board.view({ tab: "rules" }, "claude")).rules!.cursor;
      assert.equal(saved, cursor);
      cursor = saved;
      disconnected = false;
      reconnects++;
      await consume();
    } else if (!disconnected && i % 25 === 24) await consume();
    if (now() - started >= nextNotice) { notify(); nextNotice += 5000; }
    peak = Math.max(peak, process.memoryUsage.rss());
  }
  await sleepUntil(seconds * 1000);
  const elapsed = now() - started;
  notify();
  const remaining = fixture + expected.length - cursor;
  const drainStart = now();
  while (cursor < fixture + expected.length) {
    assert.ok(now() - drainStart <= limits.drain, "subscriber failed to drain within 60s");
    await consume();
    peak = Math.max(peak, process.memoryUsage.rss());
  }
  const drain = now() - drainStart;
  assert.equal(board.status("user").latest, cursor);
  assert.equal(reconnects, 1);
  assert.equal(replay, undefined);
  assert.equal(writes.length, seconds * 10);
  assert.equal(alerts.length, ready.length + seconds);
  const read = stats(reads), write = stats(writes), durable = stats(ready), notifier = stats(alerts);
  const rssMiB = mib(peak - base);
  console.log({ elapsed, rate: writes.length * 1000 / elapsed, read, write, durable, notifier,
    detail: stats(details), scheduleLag: stats(lag), checkpoint: stats(checkpoints), items, bytes, baseMiB: mib(base), peakMiB: mib(peak), rssMiB,
    backlog, remaining, reconnects, drain, cursor });
  const passed = elapsed < seconds * 1000 + 100 && read.p95 <= limits.readP95 && stats(details).p95 <= limits.readP95 &&
    write.p95 <= limits.writeP95 && stats(checkpoints).p95 <= limits.writeP95 && durable.peak <= limits.ready &&
    notifier.peak <= limits.notifier && rssMiB <= limits.rssMiB && bytes <= limits.bytes && items <= limits.items && drain <= limits.drain;
  return { runs, passed, expected };
}

async function main() {
  console.log({ smoke, seconds, workers, limits, node: process.version, os: [process.platform, release(), process.arch],
    cpu: cpus()[0].model, cores: cpus().length, ramMiB: mib(totalmem()) });
  const root = mkdtempSync(join(tmpdir(), "sg-team-endurance-"));
  const threads: Worker[] = [];
  let board: Board | undefined;
  let teardown = 0;
  try {
    const cwd = mkdtempSync(join(root, "work-"));
    board = await Board.open(root, "bench", cwd, true);
    const { runs, expected, passed } = await exercise(board, cwd, threads);
    teardown = now();
    for (const run of runs) board.complete(run, { stop: "end_turn", text: "fixture", truncated: false });
    await board.close();
    console.log({ verified: await verify(root, expected), passed });
    assert.ok(passed, "endurance limits exceeded");
  } finally {
    try {
      await Promise.all(threads.map(t => t.terminate()));
      await board?.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
      assert.ok(!existsSync(root));
      console.log({ teardownMs: teardown ? now() - teardown : undefined, threadsStopped: threads.length, removed: true });
    }
  }
}

if (isMainThread) await main();
else respond();
