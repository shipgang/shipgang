import type { DatabaseSync } from "node:sqlite";
import type { TeamDispatch, TeamEvent, TeamResult, TeamRun, TeamSnapshot, TeamTask } from "../../plugin/types/index.d.ts";
import { endMail, readProposal } from "./worker-mail.ts";
import { staleClaims } from "./claims.ts";
import { Journal, loadTasks, saveTasks, type Meta } from "./journal.ts";

const MAX_TEXT = 30_000;
const MAX_ERROR = 2_000;
const MAX_STOP = 128;
const MAX_RUN_BYTES = 16_384;
const MAX_DETAIL_BYTES = 98_304;
const MAX_REASON = 512;
const MAX_EVIDENCE = 4096;
const visible = (text: string) => /[^\s\p{Cc}\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cs}\u2800]/u.test(text);
const readable = (text: string) => text.replace(/(?!\n)[\p{Cc}\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\u2800]/gu, "\uFFFD");

function isReviewable(result: TeamResult): boolean {
  return result.stop === "end_turn" && !result.error && visible(result.text.slice(0, MAX_TEXT));
}

type Dispatch = Extract<TeamDispatch, { op: "dispatch" }>;
type Resolution = Extract<TeamDispatch, { op: "resolve_run" }>;

export function detail(db: DatabaseSync, task: TeamTask): TeamSnapshot["run"] {
  const row = db.prepare("SELECT run,result FROM attempts WHERE task=? AND attempt=?").get(task.id, task.attempt);
  if (!row) return;
  const run: TeamRun = JSON.parse(String(row.run));
  if (!row.result) return run;
  // Preserve the redacted original on disk; hidden output must not make the pane unreadable.
  const result: TeamResult = JSON.parse(String(row.result));
  const text = readable(result.text);
  if (text !== result.text) result.truncated = true;
  result.text = text;
  result.stop = readable(result.stop).replaceAll("\n", " ");
  if (result.error) result.error = readable(result.error);
  if (result.usage) result.usage = Object.fromEntries(Object.entries(result.usage)
    .filter(([key, n]) => !key.includes("\n") && key === readable(key) && Number.isFinite(n)));
  return { ...run, result };
}

// Leave space for live worker rows and a pending permission added by the owner.
export function fitDetail(page: TeamSnapshot) {
  const bytes = Buffer.byteLength(JSON.stringify(page));
  if (bytes <= MAX_DETAIL_BYTES) return;
  const result = page.run?.result;
  if (!result) throw new Error("SIZE: task detail exceeds page budget");
  const { text } = result;
  const budget = MAX_DETAIL_BYTES - bytes + Buffer.byteLength(JSON.stringify(text));
  let low = 0, high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const prefix = text.slice(0, middle).toWellFormed();
    if (Buffer.byteLength(JSON.stringify(prefix)) <= budget) low = middle;
    else high = middle - 1;
  }
  result.text = text.slice(0, low).replace(/[\uD800-\uDBFF]$/, "");
  result.truncated = true;
  if (Buffer.byteLength(JSON.stringify(page)) > MAX_DETAIL_BYTES) throw new Error("SIZE: task detail exceeds page budget");
}

function record(db: DatabaseSync, task: TeamTask, run: TeamRun, revision: number, actor: TeamEvent["actor"], kind: string) {
  task.revision = revision;
  saveTasks(db, [task], revision);
  new Journal(db, actor, revision, run.promptId).emit(kind, task);
}

export function dispatch(db: DatabaseSync, meta: Meta, action: Dispatch, run: TeamRun) {
  const tasks = new Map(loadTasks(db).map(task => [task.id, task]));
  const task = tasks.get(action.id);
  if (!task) throw new Error("MISSING: no such task");
  if (task.state !== "ready" || !visible(task.brief) || task.missing.length ||
      task.depends.some(id => tasks.get(id)?.state !== "done")) {
    throw new Error("INVALID_STATE: dispatch requires a ready task, brief and accepted dependencies");
  }
  if (task.revision !== action.taskRevision || task.generation !== action.generation || !task.assignee ||
      task.assignee !== action.instance || run.instance !== task.assignee || run.id !== task.id ||
      run.epoch !== meta.epoch || run.generation !== task.generation || run.attempt !== task.attempt + 1) {
    throw new Error("STALE: refresh task and worker before dispatch");
  }
  if (!action.offer.trim() || !run.promptId.trim() || !run.transcript.trim() || !run.agent.trim() || !run.policy.trim() ||
      !Number.isSafeInteger(run.deadline) || run.deadline <= Date.now() || !Number.isFinite(new Date(run.deadline).getTime())) {
    throw new Error("INVALID: missing run binding or expired deadline");
  }
  if (db.prepare("SELECT 1 FROM attempts WHERE instance=? AND outcome IN ('running','unknown')").get(run.instance)) {
    throw new Error("BUSY: worker already has an unresolved attempt");
  }
  const data = JSON.stringify(run);
  if (Buffer.byteLength(data) > MAX_RUN_BYTES) throw new Error("SIZE: worker metadata exceeds budget");
  const inserted = db.prepare(`INSERT INTO attempts(task,attempt,instance,prompt,run,outcome) VALUES(?,?,?,?,?,'running')
    ON CONFLICT(instance,prompt) DO NOTHING`).run(task.id, run.attempt, run.instance, run.promptId, data);
  if (!inserted.changes) throw new Error("CONFLICT: worker prompt already recorded");
  if (run.batch) {
    const { id, ordinal, limit, digest } = run.batch;
    const binding = JSON.stringify([run.epoch, digest, limit, run.deadline]);
    const prior = db.prepare("SELECT revision, digest FROM requests WHERE actor='batch' AND request=?").get(id);
    if (!Number.isSafeInteger(limit) || limit > 3 || ordinal !== Number(prior?.revision ?? 0) + 1 || ordinal > limit ||
        (prior && prior.digest !== binding)) {
      throw new Error("STALE: invalid batch debit");
    }
    // The attempt and its debit must survive a crash together. No grant survives takeover.
    db.prepare("INSERT OR REPLACE INTO requests VALUES('batch',?,?,?)").run(id, binding, ordinal);
  }
  task.attempt = run.attempt;
  task.state = "running";
  task.reason = "";
  record(db, task, run, meta.revision + 1, "user", "task.started");
}

function current(db: DatabaseSync, binding: Pick<TeamRun, "id" | "instance" | "promptId">, state: "running" | "unknown") {
  const row = db.prepare(`SELECT t.data,a.run FROM tasks t JOIN attempts a ON t.id=a.task
    WHERE t.id=? AND t.state=? AND a.outcome=? AND a.instance=? AND a.prompt=?`)
    .get(binding.id, state, state, binding.instance, binding.promptId);
  if (!row) throw new Error("STALE: no matching " + state + " attempt");
  const task: TeamTask = JSON.parse(String(row.data));
  const run: TeamRun = JSON.parse(String(row.run));
  if (task.state !== state || task.id !== binding.id || task.id !== run.id || task.assignee !== run.instance ||
      run.instance !== binding.instance || run.promptId !== binding.promptId || task.generation !== run.generation ||
      task.attempt !== run.attempt) throw new Error("STALE: attempt binding changed");
  return { task, run };
}

function finish(db: DatabaseSync, task: TeamTask, run: TeamRun, revision: number, actor: TeamEvent["actor"], result?: TeamResult) {
  db.prepare("UPDATE attempts SET outcome=?, result=coalesce(result,?) WHERE task=? AND attempt=?")
    .run(task.state, result ? JSON.stringify(result) : null, task.id, task.attempt);
  if (run.mcp) {
    endMail(db, run);
    staleClaims(db, run);
  }
  const kind = task.state === "in_review" ? "task.submitted" : "task." + task.state;
  record(db, task, run, revision, actor, kind);
}

// The turn collector supplies redacted output, not a preview or a transcript excerpt.
export function complete(db: DatabaseSync, meta: Meta, binding: TeamRun, output: TeamResult) {
  const { task, run } = current(db, binding, "running");
  if (binding.epoch !== meta.epoch || run.epoch !== meta.epoch || binding.generation !== run.generation ||
      binding.attempt !== run.attempt) throw new Error("STALE: attempt no longer current");
  const text = output.text.slice(0, MAX_TEXT).replace(/[\uD800-\uDBFF]$/, "");
  const result: TeamResult = {
    text, truncated: output.truncated || output.text.length > text.length,
    stop: output.stop.slice(0, MAX_STOP), error: output.error?.slice(0, MAX_ERROR), usage: output.usage,
  };
  const proposal = run.mcp ? readProposal(db, run) : undefined;
  if (proposal?.reason && result.stop === "end_turn" && !result.error) {
    task.state = "failed";
    task.reason = "Worker reported a blocker · review before retrying";
  } else if (isReviewable(result) || (proposal?.evidence && result.stop === "end_turn" && !result.error)) {
    task.state = "in_review";
    task.submittedBy = "team";
    task.evidence = "Team attempt " + run.attempt + (result.truncated ? " · truncated; check transcript" : " · see result");
  } else if (result.stop === "cancelled") {
    task.state = "cancelled";
    task.reason = "Team run cancelled";
  } else {
    task.state = "unknown";
    task.reason = "No confirmed Team outcome; reconcile before retrying";
  }
  finish(db, task, run, meta.revision + 1, "team", result);
  return task.state;
}

export function recover(db: DatabaseSync, meta: Meta) {
  for (const row of db.prepare("SELECT run FROM attempts WHERE outcome='running'").all()) {
    const run: TeamRun = JSON.parse(String(row.run));
    const { task } = current(db, run, "running");
    task.state = "unknown";
    task.reason = "Owner changed during Team run; verify it has stopped and reconcile";
    finish(db, task, run, meta.revision + 1, "team");
  }
}

export function resolveRun(db: DatabaseSync, meta: Meta, action: Resolution) {
  const { task, run } = current(db, action, "unknown");
  if (action.stopped !== true || !visible(action.reason) || action.reason.length > MAX_REASON) {
    throw new Error("INVALID: confirm the previous run stopped and give a reason");
  }
  task.reason = action.reason;
  if (action.evidence === undefined) task.state = "failed";
  else {
    if (!visible(action.evidence) || action.evidence.length > MAX_EVIDENCE) throw new Error("INVALID: supply usable evidence");
    task.state = "in_review";
    task.evidence = action.evidence;
    task.submittedBy = "user";
  }
  finish(db, task, run, meta.revision + 1, "user");
}
