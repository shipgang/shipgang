import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TeamRun, WorkerCall } from "../../plugin/types/index.d.ts";
import { applyClaim, ClaimConflict } from "./claims.ts";
import { Journal, latest, type Meta } from "./journal.ts";
import { workerMail } from "./worker-mail.ts";

const MAX_WRITES = 256;

export function workerCall(db: DatabaseSync, meta: Meta, run: TeamRun, input: WorkerCall) {
  const { requestId, action } = input;
  const { promptId } = run;
  const journal = new Journal(db, "team", meta.revision, requestId);
  if (!run.mcp || run.epoch !== meta.epoch || run.deadline <= Date.now()) throw new Error("STALE: no worker capability");
  // Validate the live attempt even on a replay; an old channel gets no receipt.
  const task = workerMail(db, meta, journal, run, { op: "read" });
  if (action.op === "read") return { value: task, emitted: false };
  if (action.op === "inbox") return { value: workerMail(db, meta, journal, run, action), emitted: false };
  const digest = createHash("sha256").update(JSON.stringify(action)).digest("hex");
  const prior = db.prepare("SELECT digest,result FROM worker_receipts WHERE prompt=? AND request=?").get(promptId, requestId);
  if (prior) {
    if (prior.digest !== digest) throw new Error("CONFLICT: worker request reused");
    return { value: JSON.parse(String(prior.result)), emitted: false };
  }
  const count = db.prepare("SELECT count(*) AS n FROM worker_receipts WHERE prompt=?").get(promptId);
  if (Number(count?.n) >= MAX_WRITES) throw new Error("QUOTA: worker write limit reached");
  let value: unknown;
  if (action.op === "claim" || "claim" in action) {
    try {
      applyClaim(db, meta, journal, run, action.op === "claim" ? { ...action, id: run.id } : action);
      value = action.op === "claim" ? { claim: latest(db), version: 1 } : { claim: action.claim, version: action.version + 1 };
    } catch (error) {
      if (!(error instanceof ClaimConflict)) throw error;
      value = { conflict: true };
    }
  } else value = workerMail(db, meta, journal, run, action);
  db.prepare("INSERT INTO worker_receipts VALUES(?,?,?,?)").run(promptId, requestId, digest, JSON.stringify(value));
  return { value, emitted: journal.emitted };
}
