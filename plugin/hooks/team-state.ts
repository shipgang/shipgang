import { atom, read, update, type EngineInterface, type Timer } from "claude-code";
import type { TeamAction, TeamBatchAction, TeamControl, TeamDispatch, TeamPaneState, TeamQuery, TeamSnapshot, TeamSummary, TeamTask, TeamUI, TeamUIForm, TeamUIPage } from "../types";
import { readWithDeadline } from "./deadline";
import { control, lookupReceipt, recovery, SLUG, startable, UNKNOWN, view } from "./team-wire";
import { clean } from "./model";
import { invalidateReviews, resumeAlerts, teamAlert as statusAlert, trackBoard, verifiedReviews } from "./team-alert";
import { claimExpiry } from "./team-expiry";
export { stopNotifications } from "./team-alert";

type Review = { batchReview?: string };
const TAKEOVER_MS = 30_000;
const initial: TeamPaneState = { attachment: undefined, heldPage: undefined, runDetails: undefined, runWith: undefined, workerChoice: undefined, match: undefined, pendingReceipt: undefined, pendingMessage: undefined, query: { tab: "board" }, offsets: [], lookup: "", cwd: "", slug: "" };
const team = atom({ plugin: "shipgang", key: "team" } as const, initial, { shape: "team-1" });
let generation = 0;
let reading = false;
let writing = false;
let expiry: Timer | undefined;

// Keep large read-only pages out of the draft atom. Reload must fetch a fresh page.
let page: { key: string; data: TeamSnapshot } | undefined;
export async function getTeam($: EngineInterface): Promise<TeamUI & Review> {
  const { snapshot, pendingMessage, ...state } = await read($, team);
  state.pendingReceipt ??= pendingMessage;
  if (!snapshot) return state;
  if (page && page.key === snapshot.key) return { ...state, snapshot: page.data };
  return { ...state, error: state.error || "Refresh Team after reload", snapshot: {
    current: snapshot.current, tasks: [], events: [], watches: [], more: false, next: 0, dependents: [], impact: [],
  } };
}
const scope = (c?: TeamSummary) => c && JSON.stringify([c.board, c.cwd, c.epoch, c.mode]);
const same = (a: TeamPaneState | TeamUI, b: TeamUI) => scope(a.snapshot?.current) === scope(b.snapshot?.current)
  && a.attachment?.token === b.attachment?.token && JSON.stringify(a.query) === JSON.stringify(b.query);

export async function change($: EngineInterface, ui: TeamUI, patch: Partial<TeamPaneState & Review>) {
  if (writing) return;
  if (patch.workerChoice && "agent" in patch.workerChoice) patch = { ...patch, workerChoice: { ...patch.workerChoice, formId: crypto.randomUUID() } };
  await update($, team, state => !state.busy && same(state, ui)
    && (!("workerChoice" in patch) || JSON.stringify(state.workerChoice) === JSON.stringify(ui.workerChoice))
    && (!patch.batchReview || (!reading && page?.data === ui.snapshot && state.snapshot?.key === page?.key))
    ? { ...state, ...patch, notice: "" } : state);
  // A Run with that waited behind another form resumes once that form closes.
  if ("form" in patch && !patch.form) await proceed($).catch(() => undefined);
}

export async function field($: EngineInterface, ui: TeamUI, patch: Partial<TeamUIForm>) {
  if (writing) return;
  await update($, team, state => state.form && state.form.kind === ui.form?.kind && state.form.review === ui.form.review
    && state.form.promptId === ui.form.promptId && state.form.requestId === ui.form.requestId && same(state, ui)
    ? { ...state, form: { ...state.form, ...patch }, notice: "" } : state);
}

// After takeover only historical lookup is safe. Never transfer drafts across selections.
function lostReceipt(ui: Pick<TeamUI, "pendingReceipt" | "pendingMessage">) {
  const receipt = ui.pendingReceipt ?? ui.pendingMessage;
  if (!receipt) return {};
  const { board, epoch, requestId, action } = receipt;
  return { uncertain: { board, epoch, requestId, kind: action.op } };
}

export async function findOriginal($: EngineInterface, ui: TeamUI) {
  const original = ui.uncertain;
  if (writing || !original || ui.snapshot?.current?.board !== original.board) return;
  const request = generation;
  const match = await lookupReceipt($, original).catch(() => "unknown" as const);
  await update($, team, state => generation === request && same(state, ui) && state.uncertain?.requestId === original.requestId
    ? { ...state, match } : state);
}

export async function dismissUnknown($: EngineInterface, ui: TeamUI) {
  if (writing || !ui.uncertain) return;
  await update($, team, state => same(state, ui) && state.uncertain?.requestId === ui.uncertain?.requestId
    ? { ...state, uncertain: undefined, match: undefined } : state);
}

async function load($: EngineInterface, patch?: Partial<TeamPaneState>, manual = false) {
  const request = ++generation;
  reading = true;
  try {
    const ui = patch ? await update($, team, state => ({ ...state, ...patch, loading: true })) : await read($, team);
    if (generation !== request) return;
    const snapshot = await view($, ui.query, manual || !!patch);
    if (generation !== request) return;
    const c = snapshot.current;
    const replaced = scope(c) !== scope(ui.snapshot?.current);
    const cwd = c?.cwd ?? await readWithDeadline($, $.session.cwd());
    const runDeadline = snapshot.preview?.deadline ?? (c?.mode === "owner" && snapshot.run && snapshot.tasks.some(t => t.id === snapshot.run?.id && t.state === "running")
      ? snapshot.run.deadline : undefined);
    const now = c?.mode === "pending" || runDeadline || snapshot.claims?.length ? await $.clock.now() : 0;
    if (generation !== request) return;
    if (replaced && ui.snapshot && c && (ui.query.tab !== "board" || ui.query.id || ui.query.state || ui.query.offset || ui.query.queue)) {
      await load($, { ...initial, ...lostReceipt(ui), snapshot: undefined, back: undefined, form: undefined, notice: "Board changed" });
      return;
    }
    let deadline: number | undefined;
    expiry?.cancel();
    if (snapshot.claims?.length) expiry = claimExpiry($, snapshot, now, () => refreshTeam($));
    if (c?.mode === "pending" || runDeadline) {
      const until = runDeadline ?? (replaced ? now + TAKEOVER_MS : ui.deadline ?? now + TAKEOVER_MS);
      deadline = until > now ? until : 0;
      if (deadline) expiry = $.clock.after(until - now, async () => {
        await update($, team, state => state.deadline === until ? { ...state, deadline: 0 } : state);
      });
    }
    const key = crypto.randomUUID();
    page = { key, data: snapshot };
    await update($, team, state => {
      if (generation !== request) return state;
      const reset = replaced && state.snapshot ? { ...initial, ...lostReceipt(state), back: undefined, form: undefined, notice: "Board changed" } : {};
      // A folder already named like a board is offered once per folder, so a cleared name stays cleared.
      const folder = cwd.split("/").filter(Boolean).at(-1) ?? "";
      const slug = !c && !state.slug && state.cwd !== cwd && SLUG.test(folder) ? folder : state.slug;
      return { ...state, ...reset, slug, attachment: undefined, batchReview: undefined, snapshot: { current: c, key }, cwd, loading: false, error: "", recovery: undefined, deadline };
    });
    if (generation === request) await trackBoard($, () => refreshTeam($), snapshot.current);
  } catch (error) {
    if (generation === request) invalidateReviews();
    const message = error instanceof Error ? clean(error.message) : "Team unavailable · check /mcp";
    await update($, team, state => generation !== request ? state : { ...state, loading: false, error: message });
  } finally {
    if (generation === request) reading = false;
  }
  if (generation === request && !writing) await proceed($).catch(() => undefined);
}

export async function enterTeam($: EngineInterface, inbox = false) {
  if (writing) return;
  const ui = await getTeam($);
  if (!writing) await load($, { busy: false, ...(inbox && !ui.form && !ui.pendingReceipt && { query: { tab: "inbox" }, offsets: [], back: undefined }), ...(ui.busy && { notice: "Reloaded · check the board before retrying" }) });
}

export async function refreshTeam($: EngineInterface, manual = false) {
  if (!writing && !reading) await load($, undefined, manual);
}

export async function go($: EngineInterface, query: TeamQuery, offsets: number[] = [], back?: TeamUIPage) {
  if (!writing) await load($, { query, offsets, back, runDetails: undefined, workerChoice: undefined, lookup: "", filters: false, form: undefined, notice: "", error: "" });
}

export function openTask($: EngineInterface, ui: TeamUI, id: number) {
  return go($, { tab: "board", id }, [], ui.back ?? { query: ui.query, offsets: ui.offsets });
}

function reference(c: TeamSummary) {
  return { board: c.board, revision: c.revision, epoch: c.epoch };
}

export function apply($: EngineInterface, ui: TeamUI, action: TeamAction) {
  const c = ui.snapshot?.current;
  if (c?.mode !== "owner" || (ui.form && ui.form.revision !== c.revision)) return;
  return send($, ui, { op: "apply", ...reference(c), requestId: crypto.randomUUID(), action });
}

export function batchAction($: EngineInterface, ui: TeamUI, action: TeamBatchAction) {
  if (ui.snapshot?.current?.mode === "owner" && ui.snapshot.current.batches === true) return send($, ui, action);
}

export function dispatch($: EngineInterface, ui: TeamUI, action: TeamDispatch) {
  if (ui.snapshot?.current?.mode !== "owner" || ui.query.tab !== "board" || ui.query.id !== action.id) return;
  return send($, ui, action);
}

export function board($: EngineInterface, ui: TeamUI, op: "start" | "create" | "confirm" | "leave") {
  const c = ui.snapshot?.current;
  if (op === "start" || op === "create") {
    if (!c) return send($, ui, { op, board: ui.slug, cwd: ui.cwd });
  } else if (c && (op === "leave" || c.mode === "pending")) {
    return send($, ui, { op, ...reference(c) });
  }
}

export function reattach($: EngineInterface, ui: TeamUI) {
  if (!ui.snapshot?.current) return send($, ui, { op: "reattach", board: ui.slug, cwd: ui.cwd, approval: ui.attachment?.token });
}

export function confirmWorker($: EngineInterface, ui: TeamUI) {
  const c = ui.snapshot?.current;
  const choice = ui.workerChoice;
  if (c?.mode !== "owner" || !choice || ui.query.tab !== "workers") return;
  if ("agent" in choice && !startable(ui.snapshot?.pool, choice)) return;
  return "instance" in choice
    ? send($, ui, { ...reference(c), op: "close_worker", instance: choice.instance })
    : send($, ui, { ...reference(c), op: "start_worker", launch: choice.launch, agent: choice.agent,
      permission: choice.permission, sandbox: choice.sandbox, mcp: choice.mcp });
}

/** Starts a worker of that agent, or picks an idle one, for the task; proceed assigns it and opens the run review. */
export async function runWith($: EngineInterface, ui: TeamUI, t: TeamTask, agent: string) {
  const { current: c, pool } = ui.snapshot ?? {};
  if (writing || c?.mode !== "owner" || !pool || startingWorker(ui) || ui.query.id !== t.id) return;
  const idle = pool.rows.find(w => w.state === "idle" && w.agent === agent && (!w.task || w.task === t.id));
  if (idle) {
    await update($, team, state => same(state, ui) && state.runWith?.instance === ui.runWith?.instance ? { ...state, runWith: { task: t.id, agent, instance: idle.instance }, notice: "" } : state);
    return proceed($);
  }
  const offer = startable(pool, { agent, permission: pool.catalog?.find(item => item.agent === agent)?.permission });
  if (!offer || !pool.launch) return;
  return send($, ui, { ...reference(c), op: "start_worker", launch: pool.launch, agent, permission: offer.permission, sandbox: offer.sandbox },
    receipt => typeof receipt === "object" && receipt && "instance" in receipt && typeof receipt.instance === "string"
      ? { runWith: { task: t.id, agent, instance: receipt.instance } } : {});
}

// A failed start shows its reason and lets another agent be tried at once; only one still starting holds the others.
export function startingWorker({ runWith, snapshot }: TeamUI) {
  const state = runWith && snapshot?.pool?.rows.find(w => w.instance === runWith.instance)?.state;
  return state === "starting" || state === "idle";
}

async function proceed($: EngineInterface) {
  if (writing || reading) return;
  const ui = await getTeam($);
  const want = ui.runWith;
  if (!want) return;
  const t = ui.snapshot?.tasks.find(task => task.id === want.task);
  const worker = ui.snapshot?.pool?.rows.find(w => w.instance === want.instance);
  if (ui.query.tab !== "board" || ui.query.id !== want.task || !t) return update($, team, state => ({ ...state, runWith: undefined }));
  if (worker?.state !== "idle" || ui.form) return;
  if (t.assignee !== worker.instance) {
    // Assign once: a refused assignment leaves its notice, not a loop of retries.
    if (want.assigned) return update($, team, state => ({ ...state, runWith: undefined }));
    await update($, team, state => ({ ...state, runWith: { ...want, assigned: true } }));
    await apply($, { ...ui, runWith: { ...want, assigned: true } }, { op: "assign", id: t.id, instance: worker.instance });
    return proceed($);
  }
  const c = ui.snapshot!.current!;
  await update($, team, state => same(state, ui) && state.runWith?.instance === want.instance ? { ...state, runWith: undefined,
    ...(worker.offer && { form: { kind: "run" as const, revision: c.revision, taskRevision: t.revision, instance: worker.instance, offer: worker.offer } }) } : state);
}

export async function visitRuns($: EngineInterface, ui: TeamUI, restore = false) {
  const latest = await getTeam($);
  if (writing || !ui.pendingReceipt || !same(latest, ui) || latest.pendingReceipt?.requestId !== ui.pendingReceipt.requestId) return;
  const { query, offsets, form, back, heldPage } = latest;
  if (restore && heldPage) return load($, { ...heldPage, heldPage: undefined, recovery: undefined, notice: "" });
  return load($, { heldPage: heldPage ?? { query, offsets, form, back }, query: { tab: "workers" },
    offsets: [], form: undefined, back: undefined, recovery: undefined, notice: "" });
}

export function checkReceipt($: EngineInterface, ui: TeamUI) {
  if (ui.pendingReceipt) return send($, ui, ui.pendingReceipt);
}

export async function recoverBoard($: EngineInterface, ui: TeamUI) {
  if (writing || (!ui.error && !ui.pendingReceipt)) return;
  if (ui.recovery) return send($, ui, { op: "detach", ...ui.recovery });
  try {
    const binding = await recovery($);
    if (!binding || (ui.pendingReceipt && binding.board !== ui.pendingReceipt.board)) return refreshTeam($);
    await change($, ui, { recovery: binding });
  } catch {
    await update($, team, state => ({ ...state, notice: "Cannot identify the selected board · check /mcp" }));
  }
}

async function send($: EngineInterface, ui: TeamUI, action: TeamControl,
  started?: (receipt: unknown) => Partial<TeamPaneState>) {
  const detach = action.op === "detach";
  if (writing || (ui.error && !detach) || ui.loading) return;
  writing = true;
  try {
    const latest = await getTeam($);
    const batch = "batch" in action;
    const accepting = action.op === "apply" && action.action.op === "accept";
    if ((batch || accepting) && (reading || page?.data !== ui.snapshot || latest.snapshot !== ui.snapshot)) return;
    if (action.op === "grant_batch" && (!latest.deadline || latest.snapshot?.preview?.batch !== action.batch
      || latest.deadline !== latest.snapshot.preview.deadline || latest.batchReview !== action.digest)) return;
    const run = action.op === "dispatch" || action.op === "reply_run" || action.op === "resolve_run" || action.op === "stop_run";
    const worker = action.op === "start_worker" || action.op === "close_worker";
    if (worker && JSON.stringify(latest.workerChoice) !== JSON.stringify(ui.workerChoice)) return;
    if (latest.uncertain && action.op === "apply" && (action.action.op === "plan" || action.action.op === "message" || action.action.op === "run_message")) return;
    const intervention = action.op === "stop_batch" || action.op === "stop_run" || action.op === "reply_run";
    if (latest.pendingReceipt && !intervention && !detach && (action.op !== "reconcile" || action.requestId !== latest.pendingReceipt.requestId)) return;
    const wrongSelection = detach && (latest.recovery?.selection !== action.selection || latest.recovery.board !== action.board
      || latest.pendingReceipt?.requestId !== ui.pendingReceipt?.requestId);
    const mail = action.op === "apply" && action.action.op === "run_message";
    const changed = (run || mail) && (latest.snapshot?.run !== ui.snapshot?.run || latest.snapshot?.pool !== ui.snapshot?.pool
      || (mail && (!latest.deadline || reading)));
    if (latest.loading || changed || wrongSelection || (!detach && latest.error) || !same(ui, latest) || latest.snapshot?.current?.revision !== ui.snapshot?.current?.revision
      || latest.slug !== ui.slug || latest.cwd !== ui.cwd || JSON.stringify(latest.form) !== JSON.stringify(ui.form)) {
      await update($, team, state => ({ ...state, notice: "View changed · review before retrying" }));
      return;
    }
    generation++;
    reading = false;
    const pendingReceipt = action.op === "apply" && (action.action.op === "message" || action.action.op === "run_message" || action.action.op === "plan")
      ? { ...action, op: "reconcile" as const, action: action.action } : latest.pendingReceipt;
    await update($, team, state => ({ ...state, pendingMessage: undefined, pendingReceipt, busy: true, notice: "" }));
    let receipt;
    try {
      receipt = await control($, action, latest.deadline);
    } catch (error) {
      const notice = error instanceof Error ? clean(error.message) : "Check the board before retrying";
      const unresolved = action.op === "reconcile" || detach || notice === UNKNOWN;
      await update($, team, state => ({ ...state, ...(run && unresolved && { form: undefined }), notice, busy: false, recovery: undefined, workerChoice: undefined,
        pendingReceipt: unresolved || intervention ? state.pendingReceipt : undefined }));
      await load($);
      return;
    }
    if (batch && action.op !== "grant_batch") return await load($, { busy: false, notice: action.op === "stop_batch" ? "Stop requested · check outcome" : "" });
    if (worker || run) return await load($, { busy: false, workerChoice: undefined, form: undefined, ...started?.(receipt),
      notice: action.op === "stop_run" ? "Stop requested · check outcome" : "" });
    if (action.op === "reattach") {
      const attachment = receipt && "attachment" in receipt ? receipt.attachment : undefined;
      await update($, team, state => ({ ...state, busy: false, attachment,
        notice: attachment ? "" : "Backup saved · board attached. Open it to review takeover." }));
      return;
    }
    if (receipt && "stored" in receipt) {
      await load($, { busy: false, pendingReceipt: undefined, ...(receipt.stored && { form: undefined }),
        notice: !receipt.stored ? "Not stored · original request cancelled. Review your draft."
          : receipt.task ? "Task created · #" + receipt.task : (action.op === "reconcile" && action.action.op === "run_message" ? "Stored for worker · event #" : "Stored for Claude · event #") + receipt.seq });
      return;
    }
    const reset = action.op !== "apply" || action.action.op === "plan";
    const notice = detach && latest.pendingReceipt ? "Detached · outcome unknown. Check the board before retrying."
      : action.op !== "apply" ? "" : action.action.op === "message" ? "Stored for Claude · not a prompt"
      : action.action.op === "run_message" ? "Stored · check Inbox for worker acknowledgment" : action.action.op === "plan" ? "Task created · it is the last task in Tasks" : "";
    await load($, { ...(reset && { ...initial, snapshot: undefined, back: undefined }), ...(detach && lostReceipt(latest)),
      busy: false, pendingReceipt: undefined, form: undefined, notice });
  } finally { writing = false; }
}

export function boardReviews(current?: TeamSummary) {
  return reading || writing ? undefined : verifiedReviews(current);
}

export function teamAlert($: EngineInterface) {
  return statusAlert($, reading || writing ? undefined : page?.data.current);
}

export async function resumeNotifications($: EngineInterface) {
  await resumeAlerts($, () => refreshTeam($));
  const ui = await read($, team);
  if (!writing && !reading && (ui.busy || ui.loading)) {
    await update($, team, state => ({ ...state, ...(state.busy && state.form?.instance && { form: undefined }), busy: false, loading: false, error: "Reloaded · check the board before retrying" }));
  }
}
