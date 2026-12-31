import type { DatabaseSync } from "node:sqlite";
import { installClaims } from "./claims.ts";
import { installMail } from "./worker-mail.ts";
import { installRules } from "./subscriptions.ts";
import type { TeamActor, TeamEvent, TeamLookup, TeamTask } from "../../plugin/types/index.d.ts";

export const PAGE_SIZE = 20;
export const MAX_EVENTS = 100_000;
export const WARN_EVENTS = 90_000;
const MAX_WATCHES = 100;
const MESSAGE_BACKPRESSURE = 20_000;
export const FORMAT = 4;

export type Meta = { board: string; cwd: string; identity: string; epoch: number; revision: number };

export function initialize(db: DatabaseSync, board: string, cwd: string, identity: string) {
  db.exec(`
    CREATE TABLE meta (singleton INTEGER PRIMARY KEY CHECK(singleton=1), board TEXT NOT NULL,
      cwd TEXT NOT NULL, identity TEXT NOT NULL, epoch INTEGER NOT NULL, revision INTEGER NOT NULL) STRICT;
    CREATE TABLE tasks (id INTEGER PRIMARY KEY, state TEXT NOT NULL, data TEXT NOT NULL) STRICT;
    CREATE TABLE versions (task INTEGER REFERENCES tasks(id), revision INTEGER, data TEXT NOT NULL,
      PRIMARY KEY(task, revision)) STRICT;
    CREATE TABLE requests (actor TEXT, request TEXT, digest TEXT NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY(actor, request)) STRICT;
    CREATE TABLE events (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL,
      id INTEGER REFERENCES tasks(id), generation INTEGER, attempt INTEGER, revision INTEGER NOT NULL,
      correlation TEXT NOT NULL, superseded INTEGER NOT NULL DEFAULT 0) STRICT;
    CREATE UNIQUE INDEX ready_generation ON events(id,generation) WHERE kind='task.ready';
    CREATE INDEX task_history ON events(id,seq);
    CREATE TABLE watches (consumer TEXT, id INTEGER REFERENCES tasks(id), PRIMARY KEY(consumer,id)) STRICT;
    CREATE TABLE inbox (consumer TEXT, seq INTEGER REFERENCES events(seq), read INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(consumer,seq)) STRICT;
    CREATE INDEX unread ON inbox(consumer,read);
    CREATE TABLE messages (seq INTEGER PRIMARY KEY REFERENCES events(seq), body TEXT NOT NULL,
      replyTo INTEGER REFERENCES messages(seq)) STRICT;
  `);
  installRules(db);
  db.exec(`
    CREATE TABLE attempts (task INTEGER REFERENCES tasks(id), attempt INTEGER, instance TEXT NOT NULL,
      prompt TEXT NOT NULL, run TEXT NOT NULL, outcome TEXT NOT NULL, result TEXT,
      PRIMARY KEY(task, attempt), UNIQUE(instance, prompt)) STRICT;
    CREATE UNIQUE INDEX active_worker ON attempts(instance) WHERE outcome IN ('running','unknown');
  `);
  installClaims(db);
  installMail(db);
  db.exec(`
    CREATE TABLE worker_receipts (prompt TEXT, request TEXT, digest TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY(prompt,request)) STRICT;
    PRAGMA user_version=${FORMAT};
  `);
  db.prepare("INSERT INTO meta VALUES (1,?,?,?,1,0)").run(board, cwd, identity);
}

// Each running turn may still need both an unknown event and its explicit resolution.
export function eventLimit(db: DatabaseSync) {
  const row = db.prepare(`SELECT coalesce(sum(CASE outcome WHEN 'running' THEN 2 ELSE 1 END),0) AS reserved
    FROM attempts WHERE outcome IN ('running','unknown')`).get();
  return MAX_EVENTS - Number(row!.reserved);
}

export function metadata(db: DatabaseSync): Meta {
  const format = db.prepare("PRAGMA user_version").get()?.user_version;
  if (format === 0 && !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
    throw new Error("INCOMPLETE: incomplete initialization. Use Create board to finish setup.");
  }
  if (format !== FORMAT) {
    throw new Error("SCHEMA: unsupported board version or incomplete initialization. Restore a compatible backup.");
  }
  const row = db.prepare("SELECT board,cwd,identity,epoch,revision FROM meta WHERE singleton=1").get();
  if (!row) throw new Error("CORRUPT: board metadata missing");
  return row as Meta;
}

export function unread(db: DatabaseSync, actor: TeamActor) {
  return Number(db.prepare("SELECT count(*) AS n FROM inbox WHERE consumer=? AND read=0").get(actor)!.n);
}

export function latest(db: DatabaseSync) {
  return Number(db.prepare("SELECT coalesce(max(seq),0) AS seq FROM events").get()!.seq);
}

export function loadTasks(db: DatabaseSync): TeamTask[] {
  return db.prepare("SELECT data FROM tasks ORDER BY id").all().map(r => JSON.parse(String(r.data)));
}

export function saveTasks(db: DatabaseSync, tasks: TeamTask[], revision: number) {
  const save = db.prepare("INSERT INTO tasks VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state, data=excluded.data");
  const history = db.prepare("INSERT INTO versions VALUES(?,?,?)");
  const invalidate = db.prepare("UPDATE events SET superseded=1 WHERE id=? AND kind='task.ready' AND superseded=0 AND generation<>?");
  for (const task of tasks) {
    if (task.revision !== revision) continue;
    const data = JSON.stringify(task);
    save.run(task.id, task.state, data);
    history.run(task.id, revision, data);
    invalidate.run(task.id, task.state === "ready" ? task.generation : -1);
  }
}

// Inbox fan-out is local and committed with the event. There is no delivery I/O to retry.
export class Journal {
  private db: DatabaseSync;
  private actor: TeamEvent["actor"];
  private limit?: number;
  private revision: number;
  private correlation: string;
  emitted = false;

  constructor(db: DatabaseSync, actor: TeamEvent["actor"], revision: number, correlation: string) {
    this.db = db;
    this.actor = actor;
    this.revision = revision;
    this.correlation = correlation;
  }

  private deliver(consumer: TeamEvent["actor"], seq: number) {
    const insert = this.db.prepare("INSERT OR IGNORE INTO inbox(consumer,seq) VALUES(?,?)");
    insert.run(consumer, seq);
  }

  emit(kind: string, task?: Pick<TeamTask, "id" | "generation" | "attempt">) {
    const seq = Number(this.db.prepare(`INSERT INTO events(at,actor,kind,id,generation,attempt,revision,correlation)
      VALUES(?,?,?,?,?,?,?,?)`).run(Date.now(), this.actor, kind, task?.id ?? null, task?.generation ?? null,
      task?.attempt ?? null, this.revision, this.correlation).lastInsertRowid);
    this.emitted = true;
    if (seq > (this.limit ??= eventLimit(this.db))) throw new Error("QUOTA: board event limit reached");
    if (task) {
      this.db.prepare("INSERT OR IGNORE INTO inbox(consumer,seq) SELECT consumer,? FROM subscriptions WHERE topic=?").run(seq, kind);
    }
    if (task && kind === "task.ready") {
      for (const row of this.db.prepare("DELETE FROM watches WHERE id=? RETURNING consumer").all(task.id)) {
        this.deliver(row.consumer as TeamActor, seq);
      }
    }
    const outcome = this.actor === "team" && (kind.startsWith("task.") || kind === "worker.block");
    if (outcome || (kind === "task.submitted" && this.actor === "claude")) this.deliver("user", seq);
    return seq;
  }

  watch(id: number, cancel: boolean) {
    const db = this.db;
    const task = db.prepare("SELECT state FROM tasks WHERE id=?").get(id);
    if (!task) throw new Error("MISSING: no such task");
    if (cancel) {
      if (!db.prepare("DELETE FROM watches WHERE consumer=? AND id=?").run(this.actor, id).changes) {
        throw new Error("MISSING: no active watch");
      }
    } else if (task.state === "ready") {
      const row = db.prepare("SELECT seq FROM events WHERE id=? AND kind='task.ready' AND superseded=0").get(id);
      if (!row) throw new Error("CORRUPT: no current ready event");
      this.deliver(this.actor, Number(row.seq));
    } else {
      db.prepare("INSERT OR IGNORE INTO watches VALUES(?,?)").run(this.actor, id);
      if (Number(db.prepare("SELECT count(*) AS n FROM watches WHERE consumer=?").get(this.actor)!.n) > MAX_WATCHES) {
        throw new Error("QUOTA: too many active watches");
      }
    }
  }

  message(body: string, replyTo?: number) {
    if (replyTo !== undefined && !this.db.prepare(`SELECT 1 FROM messages JOIN inbox USING(seq) JOIN events USING(seq)
      WHERE seq=? AND consumer=? AND kind='message.received'`).get(replyTo, this.actor)) throw new Error("MISSING: reply requires an incoming message");
    const recipient = this.actor === "user" ? "claude" : "user";
    // Alerts stay bounded by (consumer, seq) and the event cap. A subscriber cannot veto graph commits.
    if (unread(this.db, recipient) >= MESSAGE_BACKPRESSURE) {
      throw new Error("QUOTA: " + recipient + " must acknowledge pending mail before receiving more messages");
    }
    const seq = this.emit("message.received");
    this.db.prepare("INSERT INTO messages VALUES(?,?,?)").run(seq, body, replyTo ?? null);
    this.deliver(recipient, seq);
  }

  ack(seq: number) {
    const ack = this.db.prepare("UPDATE inbox SET read=1 WHERE seq=? AND consumer=?");
    if (!ack.run(seq, this.actor).changes) throw new Error("MISSING: no such inbox item");
  }
}

export function lookupUserEvent(db: DatabaseSync, input: TeamLookup) {
  const kind = input.kind === "plan" ? "task.created" : input.kind === "run_message" ? "worker.sent" : "message.received";
  const events = db.prepare(`SELECT e.seq,e.id FROM requests r JOIN events e
    ON e.actor=r.actor AND e.correlation=r.request AND e.revision=r.revision
    WHERE r.actor='user' AND r.request=? AND r.digest NOT LIKE 'cancel:%' AND e.kind=? LIMIT 2`)
    .all(input.requestId, kind);
  if (events.length !== 1) return { found: false };
  const { seq, id } = events[0];
  // Reattaching also advances the epoch. Older format-4 takeovers recorded only the word "takeover".
  const owner = db.prepare("SELECT correlation FROM events WHERE kind='board.takeover' AND seq<? ORDER BY seq DESC LIMIT 1").get(seq);
  const epoch = owner?.correlation === "takeover"
    ? db.prepare("SELECT 1+count(*) AS epoch FROM events WHERE kind='board.takeover' AND seq<?").get(seq)?.epoch
    : Number(owner?.correlation ?? 1);
  if (epoch !== input.epoch || (input.kind === "plan" && !id)) return { found: false };
  return { found: true, seq: Number(seq), ...(input.kind === "plan" && { task: Number(id) }) };
}

export function readEvents(db: DatabaseSync, options: { inbox?: TeamActor; offset?: number; after?: number; id?: number; kind?: string; instance?: string; attempts?: boolean }) {
  const { inbox, offset, after, id } = options;
  const { kind, instance, attempts } = options;
  const worker = attempts ? "CASE WHEN e.kind LIKE 'session.%' THEN e.correlation ELSE a.instance END" : "NULL";
  const sequence = inbox ? "i.seq" : "e.seq";
  const rows = db.prepare(`SELECT e.seq,e.at,e.actor,e.kind,e.id,e.generation,e.attempt,e.revision,e.superseded, ${worker} AS instance
      ${inbox ? ",i.read,m.body,m.replyTo" : ""} FROM events e
      ${inbox ? "JOIN inbox i ON i.seq=e.seq LEFT JOIN messages m ON e.seq=m.seq" : ""}
      ${attempts ? "LEFT JOIN attempts a ON a.task=e.id AND a.attempt=e.attempt AND (e.kind LIKE 'worker.%' OR e.actor='team' OR e.correlation=a.prompt)" : ""}
      WHERE ${sequence} > ? ${inbox ? "AND i.consumer=?" : ""} ${id === undefined ? "" : "AND e.id=?"}
      ${kind ? "AND e.kind=?" : ""} ${instance ? "AND " + worker + "=?" : ""}
      ORDER BY ${sequence} ${after === undefined ? "DESC" : "ASC"} LIMIT ? OFFSET ?`)
    .all(after ?? 0, ...(inbox ? [inbox] : []), ...(id === undefined ? [] : [id]), ...(kind ? [kind] : []), ...(instance ? [instance] : []), PAGE_SIZE + 1, offset ?? 0);
  return rows.map(row => {
    const event: TeamEvent = {
      seq: Number(row.seq), at: Number(row.at), actor: row.actor as TeamEvent["actor"],
      kind: String(row.kind), revision: Number(row.revision),
    };
    for (const key of ["id", "generation", "attempt", "replyTo"] as const) {
      if (row[key] != null) event[key] = Number(row[key]);
    }
    if (row.instance) event.instance = String(row.instance);
    if (typeof row.body === "string") event.body = row.body;
    event.superseded = !!row.superseded;
    if (inbox) event.read = !!row.read;
    return event;
  });
}
