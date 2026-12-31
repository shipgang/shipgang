import type { DatabaseSync } from "node:sqlite";
import type { RunMessage, TeamActor, TeamEvent, TeamRun, TeamTask, WorkerOp } from "../../plugin/types/index.d.ts";

// Journal installs and decorates mail; depend only on its write port here.
type Journal = { emit(kind: string, task: TeamTask): number };
type Meta = Pick<TeamRun, "epoch">;
type MailOp = Exclude<WorkerOp, { op: "claim" | "renew_claim" | "release_claim" }>;
type Proposal = { evidence?: string; reason?: string };
const MAX_MESSAGES = 64;
const MAX_UNREAD = 20_000;
const MAX_TEXT = 4096;
const MAX_REASON = 512;
// Four maximum-size UTF-8 bodies fit in a 64 KiB response.
const PAGE_SIZE = 4;

export function installMail(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE worker_mail (seq INTEGER PRIMARY KEY REFERENCES messages(seq),
      task INTEGER NOT NULL, attempt INTEGER NOT NULL, peer TEXT NOT NULL CHECK(peer IN ('user','claude')),
      inbound INTEGER NOT NULL, delivered INTEGER NOT NULL DEFAULT 0, undelivered INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY(task,attempt) REFERENCES attempts(task,attempt)) STRICT;
    CREATE INDEX worker_inbox ON worker_mail(task,attempt,inbound,seq);
    CREATE TABLE worker_proposals (task INTEGER, attempt INTEGER, evidence TEXT, reason TEXT,
      ended INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(task,attempt),
      FOREIGN KEY(task,attempt) REFERENCES attempts(task,attempt)) STRICT;
  `);
}

function active(db: DatabaseSync, meta: Meta, target: Pick<TeamRun, "id" | "promptId">) {
  const row = db.prepare(`SELECT t.data,a.run,a.instance,a.attempt FROM tasks t JOIN attempts a ON t.id=a.task
    LEFT JOIN worker_proposals p USING(task,attempt)
    WHERE t.id=? AND a.prompt=? AND t.state='running' AND a.outcome='running' AND coalesce(p.ended,0)=0`)
    .get(target.id, target.promptId);
  if (!row) throw new Error("STALE: worker binding is not active");
  const task: TeamTask = JSON.parse(String(row.data));
  const run: TeamRun = JSON.parse(String(row.run));
  if (task.state !== "running" || task.id !== target.id || task.id !== run.id || task.attempt !== row.attempt ||
      task.attempt !== run.attempt || task.generation !== run.generation || task.assignee !== row.instance ||
      run.instance !== row.instance || run.promptId !== target.promptId || run.epoch !== meta.epoch ||
      !Number.isSafeInteger(run.deadline) || run.deadline <= Date.now()) throw new Error("STALE: worker binding changed or expired");
  return { task, run };
}

function checkText(text: string, limit: number) {
  if (typeof text !== "string" || text.length > limit || !/[^\s\p{Cc}\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cs}\u2800]/u.test(text) ||
      /(?![\n\t])[\p{Cc}\p{Cs}]/u.test(text)) throw new Error("INVALID: expected bounded visible text");
}

function message(db: DatabaseSync, journal: Journal, task: TeamTask, peer: TeamActor,
  inbound: boolean, body: string, replyTo?: number) {
  checkText(body, MAX_TEXT);
  if (peer !== "user" && peer !== "claude") throw new Error("INVALID: expected a Team recipient");
  const { id, attempt } = task;
  if (replyTo !== undefined && !db.prepare(`SELECT 1 FROM worker_mail
    WHERE seq=? AND task=? AND attempt=? AND peer=? AND inbound=?`).get(replyTo, id, attempt, peer, Number(!inbound))) {
    throw new Error("MISSING: reply requires a message from this recipient on this attempt");
  }
  const count = db.prepare("SELECT count(*) AS n FROM worker_mail WHERE task=? AND attempt=? AND inbound=?")
    .get(id, attempt, Number(inbound));
  if (Number(count!.n) >= MAX_MESSAGES) throw new Error("QUOTA: message limit for this attempt reached");
  if (!inbound && Number(db.prepare("SELECT count(*) AS n FROM inbox WHERE consumer=? AND read=0").get(peer)!.n) >= MAX_UNREAD) {
    throw new Error("QUOTA: recipient must acknowledge pending mail");
  }
  const seq = journal.emit(inbound ? "worker.sent" : "worker.message", task);
  db.prepare("INSERT INTO messages VALUES(?,?,?)").run(seq, body, replyTo ?? null);
  db.prepare("INSERT INTO worker_mail(seq,task,attempt,peer,inbound) VALUES(?,?,?,?,?)")
    .run(seq, id, attempt, peer, Number(inbound));
  // A sender's receipt is already read unless the binding ends without an acknowledgement.
  db.prepare("INSERT INTO inbox(consumer,seq,read) VALUES(?,?,?)").run(peer, seq, Number(inbound));
  if (!inbound && replyTo !== undefined) db.prepare("UPDATE worker_mail SET delivered=1 WHERE seq=?").run(replyTo);
  return { seq };
}

export function sendToWorker(db: DatabaseSync, meta: Meta, journal: Journal, actor: TeamActor, action: RunMessage): void {
  const { task } = active(db, meta, action);
  message(db, journal, task, actor, true, action.body, action.replyTo);
}

function inbox(db: DatabaseSync, task: TeamTask, after = 0) {
  if (!Number.isSafeInteger(after) || after < 0) throw new Error("CURSOR: invalid worker inbox cursor");
  const rows = db.prepare(`SELECT w.seq,e.at,w.peer,m.body,m.replyTo,w.delivered FROM worker_mail w
    JOIN messages m USING(seq) JOIN events e USING(seq) WHERE w.task=? AND w.attempt=? AND w.inbound=1
    AND w.seq>? ORDER BY w.seq LIMIT ?`).all(task.id, task.attempt, after, PAGE_SIZE + 1);
  const events = rows.slice(0, PAGE_SIZE).map(row => ({
    seq: Number(row.seq), at: Number(row.at), actor: row.peer, body: row.body, read: !!row.delivered,
    ...(row.replyTo != null && { replyTo: Number(row.replyTo) }),
  }));
  return { events, cursor: events.at(-1)?.seq ?? after, more: rows.length > PAGE_SIZE };
}

export function workerMail(db: DatabaseSync, meta: Meta, journal: Journal, run: TeamRun, action: MailOp): unknown {
  const { task, run: stored } = active(db, meta, run);
  if (run.epoch !== stored.epoch || run.attempt !== stored.attempt || run.instance !== stored.instance ||
      run.generation !== stored.generation || run.deadline !== stored.deadline) throw new Error("STALE: worker binding changed");
  const { id, attempt, brief, criteria } = task;
  switch (action.op) {
    case "read": return { id, attempt, brief, criteria };
    case "inbox": return inbox(db, task, action.after);
    case "ack": {
      const ack = db.prepare("UPDATE worker_mail SET delivered=1 WHERE seq=? AND task=? AND attempt=? AND inbound=1");
      if (!ack.run(action.seq, id, attempt).changes) throw new Error("MISSING: no such worker inbox item");
      return { seq: action.seq };
    }
    case "send": return message(db, journal, task, action.to, false, action.body, action.replyTo);
    case "submit": case "block": {
      const field = action.op === "submit" ? "evidence" : "reason";
      const text = action.op === "submit" ? action.evidence : action.reason;
      checkText(text, action.op === "submit" ? MAX_TEXT : MAX_REASON);
      const added = db.prepare(`INSERT INTO worker_proposals(task,attempt,${field}) VALUES(?,?,?)
        ON CONFLICT(task,attempt) DO UPDATE SET ${field}=excluded.${field} WHERE ${field} IS NULL`).run(id, attempt, text);
      if (!added.changes) throw new Error("QUOTA: proposal already recorded for this attempt");
      return { seq: journal.emit(action.op === "submit" ? "worker.submit" : "worker.block", task) };
    }
    default: throw new Error("INVALID: unknown worker mail operation");
  }
}

export function readProposal(db: DatabaseSync, run: TeamRun): Proposal {
  const row = db.prepare(`SELECT p.evidence,p.reason FROM worker_proposals p JOIN attempts a USING(task,attempt)
    WHERE task=? AND attempt=? AND a.instance=? AND a.prompt=?`).get(run.id, run.attempt, run.instance, run.promptId);
  return { ...(row?.evidence != null && { evidence: String(row.evidence) }), ...(row?.reason != null && { reason: String(row.reason) }) };
}

export function endMail(db: DatabaseSync, run: TeamRun): void {
  const ended = db.prepare(`INSERT INTO worker_proposals(task,attempt,ended)
    SELECT task,attempt,1 FROM attempts WHERE task=? AND attempt=? AND instance=? AND prompt=?
    ON CONFLICT(task,attempt) DO UPDATE SET ended=1 WHERE ended=0`).run(run.id, run.attempt, run.instance, run.promptId);
  if (!ended.changes) return;
  db.prepare("UPDATE worker_mail SET undelivered=1 WHERE task=? AND attempt=? AND inbound=1 AND delivered=0")
    .run(run.id, run.attempt);
  db.prepare(`UPDATE inbox SET read=0 WHERE (consumer,seq) IN
    (SELECT peer,seq FROM worker_mail WHERE task=? AND attempt=? AND undelivered=1)`).run(run.id, run.attempt);
}

export function decorateMail(db: DatabaseSync, actor: TeamActor, events: TeamEvent[]): void {
  const items = events.filter(event => event.kind.startsWith("worker."));
  if (!items.length) return;
  const details = db.prepare(`SELECT a.instance,a.prompt,w.inbound,w.delivered,w.undelivered FROM events e
    JOIN inbox i USING(seq) JOIN attempts a ON a.task=e.id AND a.attempt=e.attempt
    LEFT JOIN worker_mail w ON w.seq=e.seq WHERE e.seq=? AND i.consumer=?`);
  for (const event of items) {
    const row = details.get(event.seq, actor);
    if (!row) continue;
    event.instance = String(row.instance);
    event.promptId = String(row.prompt);
    if (row.inbound) {
      event.delivered = !!row.delivered;
      event.undelivered = !!row.undelivered;
    }
  }
}
