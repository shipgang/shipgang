import type { AgentInfo, EngineInterface, On, Timer, TurnCompleteInput } from "claude-code";
import { readWithDeadline } from "./deadline";
import { updatePlan } from "./plan-state";

const SAVE_MS = 5000;
const VERIFY_MS = 3000;
const FIRST_RECHECK_MS = 250;
const LAST_RECHECK_MS = 1250;
const RECHECK_MS = [FIRST_RECHECK_MS, LAST_RECHECK_MS];
const EARLY_MS = 30_000;
const WAIT_MS = 7_200_000;
const LIMIT = 1_048_576;
const MAX_EARLY = 16;
const FAILED = "Report not saved · check /tasks and ShipGang home";

type Receipt = { slot: string; launch: string };
type Launch = Receipt & { type: string; cwd: string; description: string; since: number; until: number; report: boolean };
type Waiting = { start?: number; timer: Timer; launch: Launch; completed?: Completion };
type Completion = { start?: number; answer?: string };
function tracking() {
  return { launching: 0, waiting: new Map<string, Waiting>(), early: new Map<string, Completion>(),
    checking: new Set<string>(), claimed: new Set<string>() };
}
let current = tracking();

// A fast inspector can finish before spawn returns. Only keep early answers during reviewed launches.
export function beginReport(): () => void {
  const state = current;
  state.launching++;
  let pending = true;
  return () => {
    if (!pending) return;
    pending = false;
    state.launching--;
    if (!state.launching) state.early.clear();
  };
}

async function lookup($: EngineInterface, id: string, launch?: Launch) {
  const rows = (await readWithDeadline($, $.agent.list(), VERIFY_MS)).filter(a => a.id === id);
  if (!rows.length) return null;
  const row = rows[0];
  if (rows.length !== 1 || !row || row.spawnedBy !== "shipgang" || row.type !== (launch?.type ?? "shipgang:inspector")
    || row.kind !== "local_agent" || row.parentId || row.teammateId || !Number.isFinite(row.startTime)
    || !["pending", "running", "completed"].includes(row.taskStatus)) return;
  return row;
}

function matches(row: AgentInfo, launch: Launch) {
  return row.type === launch.type && row.cwd === launch.cwd && row.description === launch.description
    && row.startTime >= launch.since && row.startTime <= launch.until;
}

async function locate($: EngineInterface, launch: Launch, row: AgentInfo) {
  const nativeKey = "native:" + row.startTime + ":" + row.id;
  await updatePlan($, p => {
    const previous = p.attempts?.[launch.slot];
    if (previous?.launch !== launch.launch) return p;
    return { ...p, attempts: { ...p.attempts, [launch.slot]: { ...previous, nativeKey } } };
  });
}

async function save($: EngineInterface, answer?: string) {
  if (!answer?.trim()) return { notice: FAILED };
  const root = $.plugin.root;
  try {
    const saved = await $.process.run(["node", root + "/dist/report.mjs"], {
      cwd: root, stdin: answer, timeoutMs: SAVE_MS,
    });
    if (saved.exitCode !== 0) return { notice: FAILED };
    const id = saved.stdout.trim();
    if (!saved.isStdoutTruncated && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) {
      const path = "reports/" + id + ".md";
      return { path, notice: "Report saved · " + path };
    }
  } catch { /* An unknown receipt is never retried. */ }
  return { notice: "Report unconfirmed · check ShipGang home/reports" };
}

async function deliver($: EngineInterface, receipt: Launch, answer?: string) {
  if (!receipt.report || receipt.type !== "shipgang:inspector") return;
  const state = current;
  const result = await save($, answer);
  if (state !== current) return;
  try {
    await updatePlan($, p => {
      const previous = p.attempts?.[receipt.slot];
      if (!previous || previous.launch !== receipt.launch) return p;
      const report = result.path ?? "Not saved · check /tasks";
      return { ...p, attempts: { ...p.attempts, [receipt.slot]: { ...previous, report } } };
    });
  } catch { /* The toast remains available if the launch view is gone. */ }
  $.ui.toast(result.notice);
}

async function verified($: EngineInterface, launch: Launch, row: AgentInfo, completed?: Completion) {
  const state = current;
  if (!matches(row, launch) || completed?.start !== undefined && completed.start !== row.startTime) return deliver($, launch);
  if (launch.report && !completed) {
    const { id, startTime: start } = row;
    const timer = $.clock.after(row.taskStatus === "completed" ? EARLY_MS : WAIT_MS, async () => {
      if (current === state && !state.checking.has(id) && state.waiting.delete(id)) await deliver($, launch);
    });
    state.waiting.set(id, { start, timer, launch });
  }
  await locate($, launch, row);
  if (completed && current === state) await deliver($, launch, completed.answer);
}

function recheck($: EngineInterface, id: string, launch: Launch, completed?: Completion, retry = 0): void | Promise<void> {
  const state = current;
  const delay = RECHECK_MS[retry];
  if (delay === undefined) return deliver($, launch);
  const timer = $.clock.after(delay, async () => {
    if (current !== state || state.waiting.get(id) !== pending) return;
    const found = await lookup($, id, launch).catch(() => undefined);
    if (current !== state || state.waiting.get(id) !== pending) return;
    state.waiting.delete(id);
    if (found === null) return recheck($, id, launch, pending.completed, retry + 1);
    if (!found) return deliver($, launch);
    await verified($, launch, found, pending.completed);
  });
  const pending: Waiting = { timer, launch, completed };
  state.waiting.set(id, pending);
}

export async function trackNative($: EngineInterface, id: string, launch: Launch) {
  const state = current;
  if (!id || state.claimed.has(id)) return;
  const row = await lookup($, id, launch).catch(() => undefined);
  if (current !== state || state.claimed.has(id)) return;
  state.claimed.add(id);
  const completed = state.early.get(id);
  state.early.delete(id);
  // Only an absent row is eligible for bounded re-verification, never a mismatch.
  if (row === null) return recheck($, id, launch, completed);
  if (!row) return deliver($, launch);
  await verified($, launch, row, completed);
}

async function complete($: EngineInterface, event: TurnCompleteInput) {
  const id = event.agentId;
  const state = current;
  if (!id || state.checking.has(id) || state.early.has(id)
    || (!state.waiting.has(id) && (!state.launching || state.claimed.has(id)))) return;
  const initial = state.waiting.get(id);
  const answer = event.reason === "answer" && !event.isAborted && event.answer.length <= LIMIT ? event.answer : undefined;
  // Keep the first completion without interrupting or extending the roster deadline.
  if (initial && initial.start === undefined) {
    if (initial.launch.report) initial.completed ??= { answer };
    return;
  }
  state.checking.add(id);
  initial?.timer.cancel();
  const row = await lookup($, id, initial?.launch).catch(() => undefined);
  state.checking.delete(id);
  if (current !== state) return;
  const pending = state.waiting.get(id);
  if (pending) {
    if (pending.completed) return;
    if (row === null && pending.start === undefined) {
      if (pending.launch.report) pending.completed = { answer };
      return;
    }
    state.waiting.delete(id);
    if (pending !== initial) pending.timer.cancel();
    const { launch, start } = pending;
    // A pre-receipt read may return empty after a newer lookup verified this exact launch.
    if (!initial && row === null && start !== undefined) return deliver($, launch, answer);
    if (!row || !matches(row, launch) || start !== undefined && row.startTime !== start) return deliver($, launch);
    if (start === undefined) await locate($, launch, row);
    if (current === state) await deliver($, launch, answer);
    return;
  }
  if (state.launching && row !== undefined && !state.claimed.has(id) && state.early.size < MAX_EARLY) {
    state.early.set(id, { start: row?.startTime, answer });
  }
}

export function reportHooks(on: On) {
  on("turn.complete", { agentId: /./ }, async ($, e, next) => {
    await complete($, e);
    return next(e);
  });
}

export function resetReports() {
  for (const pending of current.waiting.values()) pending.timer.cancel();
  current = tracking();
}
