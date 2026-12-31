import type { DatabaseSync } from "node:sqlite";
import type { TeamAction, TeamActor, TeamRules, TeamTopic } from "../../plugin/types/index.d.ts";

export const TOPICS = ["task.ready", "task.blocked", "task.done", "task.rejected", "task.reopened", "task.invalidated",
  "claim.conflict", "claim.acquired", "claim.released", "claim.revoked"] as const satisfies readonly TeamTopic[];

export function installRules(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE consumers (consumer TEXT PRIMARY KEY, version INTEGER NOT NULL, cursor INTEGER NOT NULL) STRICT;
    INSERT INTO consumers VALUES('user',0,0),('claude',0,0);
    CREATE TABLE subscriptions (topic TEXT, consumer TEXT REFERENCES consumers(consumer), PRIMARY KEY(topic,consumer)) STRICT;
    INSERT INTO subscriptions VALUES('task.ready','user');
  `);
}

export function readRules(db: DatabaseSync, actor: TeamActor): TeamRules {
  const row = db.prepare("SELECT version,cursor FROM consumers WHERE consumer=?").get(actor);
  if (!row) throw new Error("CORRUPT: missing Team consumer");
  const topics = db.prepare("SELECT topic FROM subscriptions WHERE consumer=? ORDER BY topic").all(actor);
  return { version: Number(row.version), cursor: Number(row.cursor), topics: topics.map(t => t.topic as TeamTopic) };
}

export function subscribe(db: DatabaseSync, actor: TeamActor, action: Extract<TeamAction, { op: "subscribe" }>) {
  if (!TOPICS.includes(action.topic)) throw new Error("INVALID: unknown subscription");
  const update = db.prepare("UPDATE consumers SET version=version+1 WHERE consumer=? AND version=?");
  if (!update.run(actor, action.version).changes) throw new Error("STALE: refresh notification settings");
  const sql = action.enabled ? "INSERT OR IGNORE INTO subscriptions VALUES(?,?)" : "DELETE FROM subscriptions WHERE topic=? AND consumer=?";
  db.prepare(sql).run(action.topic, actor);
}

export function checkpoint(db: DatabaseSync, actor: TeamActor, after: number, seq: number, pageSize: number) {
  if (seq <= after || seq - after > pageSize) throw new Error("CURSOR: save one processed page at a time");
  const count = db.prepare("SELECT count(*) AS n FROM events WHERE seq>? AND seq<=?").get(after, seq);
  if (count?.n !== seq - after) throw new Error("GAP: missing feed events; refresh the board snapshot");
  const update = db.prepare("UPDATE consumers SET cursor=? WHERE consumer=? AND cursor=?");
  if (!update.run(seq, actor, after).changes) throw new Error("STALE: feed checkpoint changed");
}
