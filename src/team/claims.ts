import type { DatabaseSync } from "node:sqlite";
import type { ClaimAction, TeamActor, TeamClaim, TeamRun, TeamTask } from "../../plugin/types/index.d.ts";
import { claimPaths, overlaps } from "./claim-paths.ts";

// Journal owns schema installation, so only depend on its write port.
type Journal = { emit(kind: string, task: TeamTask): number };
type Meta = { cwd: string; identity: string; epoch: number };
type Actor = TeamActor | TeamRun;
const PAGE_SIZE = 20;
const LEASE_MS = 1_800_000;
const MAX_LIVE_PATHS = 256;
const STALE_HEADROOM = 256;
const MAX_OPEN_PATHS = MAX_LIVE_PATHS + STALE_HEADROOM;
const MAX_ATTEMPT_PATHS = 32;
const MAX_REASON = 512;

export function installClaims(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE claims (claim INTEGER PRIMARY KEY REFERENCES events(seq), workspace TEXT NOT NULL,
      id INTEGER NOT NULL REFERENCES tasks(id), attempt INTEGER NOT NULL, generation INTEGER NOT NULL,
      owner TEXT NOT NULL, instance TEXT, prompt TEXT, sources TEXT NOT NULL, paths TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1, expires INTEGER NOT NULL, stale INTEGER NOT NULL DEFAULT 0,
      closed INTEGER REFERENCES events(seq), reason TEXT) STRICT;
    CREATE INDEX active_claims ON claims(workspace,claim) WHERE closed IS NULL;
  `);
}

const OPEN_CLAIMS = `SELECT c.claim,c.id,c.attempt,c.owner,c.instance,c.sources,c.paths,c.version,c.expires,
    c.stale OR c.expires<=? OR c.attempt<>json_extract(t.data,'$.attempt') AS stale
    FROM claims c JOIN tasks t ON t.id=c.id WHERE c.workspace=? AND c.closed IS NULL `;

export function listClaims(db: DatabaseSync, meta: Meta, offset: number, id?: number): TeamClaim[] {
  const rows = db.prepare(OPEN_CLAIMS + (id === undefined ? "" : "AND c.id=? ") + "ORDER BY c.claim DESC LIMIT ? OFFSET ?")
    .all(Date.now(), meta.identity, ...(id === undefined ? [] : [id]), PAGE_SIZE + 1, offset);
  if (!rows.length) return [];
  let fs: ReturnType<typeof claimPaths> | undefined;
  try { fs = claimPaths(meta); } catch { /* Keep unreadable workspaces visible for reconciliation. */ }
  return rows.map(row => {
    const paths: string[] = JSON.parse(String(row.paths));
    return {
      claim: Number(row.claim), id: Number(row.id), attempt: Number(row.attempt), owner: row.owner as TeamClaim["owner"],
      ...(row.instance != null && { instance: String(row.instance) }), paths,
      version: Number(row.version), expires: Number(row.expires),
      stale: !!row.stale || !fs || fs.recheck(JSON.parse(String(row.sources)), paths).changed,
    };
  });
}

export function staleClaims(db: DatabaseSync, run: TeamRun): void {
  db.prepare(`UPDATE claims SET stale=1,version=version+1 WHERE closed IS NULL AND stale=0 AND owner='team'
    AND id=? AND attempt=? AND generation=? AND instance=? AND prompt=?`)
    .run(run.id, run.attempt, run.generation, run.instance, run.promptId);
}

function boundTask(db: DatabaseSync, meta: Meta, actor: Actor, id: number) {
  const row = db.prepare("SELECT data,state FROM tasks WHERE id=?").get(id);
  if (!row) throw new Error("MISSING: no such task");
  const task: TeamTask = JSON.parse(String(row.data));
  if (actor === "user" || actor === "claude") return task;
  const attempt = db.prepare(`SELECT run FROM attempts WHERE task=? AND attempt=? AND instance=?
    AND prompt=? AND outcome='running'`).get(id, task.attempt, actor.instance, actor.promptId);
  const run: TeamRun | undefined = attempt && JSON.parse(String(attempt.run));
  if (row.state !== "running" || task.state !== "running" || task.id !== id || task.assignee !== actor.instance ||
      !run?.mcp || !actor.mcp || run.id !== id || actor.id !== id || run.attempt !== task.attempt || actor.attempt !== task.attempt ||
      run.epoch !== meta.epoch || actor.epoch !== meta.epoch || run.generation !== task.generation ||
      actor.generation !== task.generation || run.instance !== actor.instance || run.promptId !== actor.promptId ||
      !Number.isSafeInteger(run.deadline) || run.deadline !== actor.deadline || run.deadline <= Date.now()) {
    throw new Error("STALE: worker binding changed or expired");
  }
  return task;
}

export class ClaimConflict extends Error {}

function acquire(db: DatabaseSync, meta: Meta, journal: Journal, actor: Actor, task: TeamTask, input: string[]) {
  const fs = claimPaths(meta);
  const paths = fs.resolve(input);
  const keys = paths.map(fs.key);
  if (keys.some((name, i) => keys.slice(0, i).some(other => overlaps(name, other)))) {
    throw new Error("INVALID_PATH: overlapping paths in one claim");
  }
  const requested = [...new Set([...keys, ...input.map(path => fs.key(fs.spelling(path)))])];
  const run = typeof actor === "object" ? actor : undefined;
  let live = 0, open = 0, attempt = 0;
  const active = db.prepare(OPEN_CLAIMS + "ORDER BY c.claim LIMIT ?");
  for (const row of active.all(Date.now(), meta.identity, MAX_OPEN_PATHS + 1)) {
    const previous: string[] = JSON.parse(String(row.paths));
    open += previous.length;
    if (open > MAX_OPEN_PATHS) throw new Error("QUOTA: reconcile excess open claims first");
    const { held, changed } = fs.recheck(JSON.parse(String(row.sources)), previous);
    if (!row.stale && !changed) live += previous.length;
    if (run && row.owner === "team" && row.id === run.id && row.attempt === run.attempt) attempt += previous.length;
    if (requested.some(name => held.some(other => overlaps(name, other)))) {
      journal.emit("claim.conflict", task);
      throw new ClaimConflict("CLAIM_CONFLICT: claim #" + row.claim + " by " + row.owner + " on task #" + row.id +
        (changed ? " overlaps. STALE: reconcile the changed target before retrying." :
          " overlaps. Contact its owner or reconcile before retrying."));
    }
  }
  // Conflicts need receipts even at capacity. Expiry never frees a reservation.
  if (attempt + paths.length > MAX_ATTEMPT_PATHS) throw new Error("QUOTA: path limit for this attempt reached");
  if (open + paths.length > MAX_OPEN_PATHS) throw new Error("QUOTA: reconcile stale claims first");
  if (live + paths.length > MAX_LIVE_PATHS) throw new Error("QUOTA: release or revoke existing claims first");
  const seq = journal.emit("claim.acquired", task);
  db.prepare(`INSERT INTO claims(claim,workspace,id,attempt,generation,owner,instance,prompt,sources,paths,expires)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(seq, meta.identity, task.id, task.attempt, task.generation,
    typeof actor === "string" ? actor : "team", run?.instance ?? null, run?.promptId ?? null,
    JSON.stringify(input), JSON.stringify(paths), Math.min(Date.now() + LEASE_MS, run?.deadline ?? Infinity));
}

export function applyClaim(db: DatabaseSync, meta: Meta, journal: Journal, actor: Actor, action: ClaimAction): void {
  if (action.op === "claim") {
    const task = boundTask(db, meta, actor, action.id);
    return acquire(db, meta, journal, actor, task, action.paths);
  }
  const row = db.prepare("SELECT * FROM claims WHERE workspace=? AND claim=? AND closed IS NULL").get(meta.identity, action.claim);
  if (!row || row.version !== action.version) throw new Error("STALE: refresh claims");
  if (typeof actor !== "string" && row.stale) throw new Error("STALE: worker claim ended");
  const task = boundTask(db, meta, actor, Number(row.id));
  const subject = { ...task, attempt: Number(row.attempt), generation: Number(row.generation) };
  const own = typeof actor === "string" ? actor === row.owner : row.owner === "team" && actor.attempt === row.attempt &&
    actor.instance === row.instance && actor.promptId === row.prompt;
  if (action.op === "revoke_claim") {
    if (actor !== "user") throw new Error("FORBIDDEN: only the user may revoke a claim");
    if (typeof action.reason !== "string" || action.reason.length > MAX_REASON || /[\p{Cc}\p{Cs}]/u.test(action.reason) ||
        !/[^\s\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}⠀]/u.test(action.reason)) {
      throw new Error("REASON_REQUIRED: provide a visible reason for revocation");
    }
  } else if (!own) throw new Error("FORBIDDEN: only the claim owner may renew or release it");
  if (action.op === "renew_claim") {
    if (row.stale || Number(row.expires) <= Date.now() || task.attempt !== row.attempt) {
      throw new Error("STALE: reconcile the old claim before acquiring a new one");
    }
    if (claimPaths(meta).recheck(JSON.parse(String(row.sources)), JSON.parse(String(row.paths))).changed) {
      throw new Error("STALE: claim target changed");
    }
    const expires = Math.min(Date.now() + LEASE_MS, typeof actor === "string" ? Infinity : actor.deadline);
    db.prepare("UPDATE claims SET version=version+1,expires=? WHERE claim=?").run(expires, action.claim);
    journal.emit("claim.renewed", subject);
    return;
  }
  const revoke = action.op === "revoke_claim";
  const seq = journal.emit(revoke ? "claim.revoked" : "claim.released", subject);
  db.prepare("UPDATE claims SET version=version+1,closed=?,reason=? WHERE claim=?")
    .run(seq, revoke ? action.reason : null, action.claim);
}
