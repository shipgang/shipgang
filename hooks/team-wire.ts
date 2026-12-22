import type { EngineInterface, McpToolResult } from "claude-code";
import type { TeamBatch, TeamBatchItem, TeamBatchOffer, TeamBinding, TeamControl, TeamEvent, TeamLookup, TeamPool, TeamQuery, TeamSnapshot, TeamState, TeamSummary, TeamTask, TeamTopic, TeamWorker } from "../types";
import { lockUnconfirmed } from "../shared/access";
import { hiddenCharacters } from "../shared/characters";
import { notVerified } from "../shared/helper-exit";
import { readWithDeadline, singleRead } from "./deadline";
import { clean, SERVER } from "./model";

export const SLUG = /^[a-z][a-z0-9-]{0,47}$/;
export const STATES: TeamState[] = ["in_review", "needs_changes", "blocked", "waiting", "ready", "running", "failed", "cancelled", "unknown", "done"];
export const TOPICS: Record<TeamTopic, string> = {
  "claim.conflict": "File conflict", "claim.acquired": "Claimed", "claim.released": "Released", "claim.revoked": "Revoked",
  "task.ready": "Ready", "task.blocked": "Blocked", "task.done": "Done", "task.rejected": "Rejected",
  "task.reopened": "Reopened", "task.invalidated": "Invalidated",
};
const PAGE_SIZE = 20;
const INTENT_MS = 3000;
const CONTROL_MS = 15_000;
const ERROR_LIMIT = 180;
const INCOMPATIBLE = "Team unavailable · check /mcp and reconnect a compatible server";
export const UNKNOWN = "Outcome unknown · refresh and check the board before retrying";

const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const id = (n: number) => count(n) && n > 0;
const ids = (values: number[]) => Array.isArray(values) && values.every(id);

// Reject corrupted content instead of silently changing the evidence being approved.
export const readable = (s: string) => typeof s === "string" && !hiddenCharacters(s) && !/(?!\n)\p{Cc}/u.test(s);

const MAX_WORKERS = 12;
const MAX_OFFERS = 32;
const instance = (key: string) => typeof key === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(key);
const label = (s: string) => readable(s) && !s.includes("\n");
const profile = (row: { agent: string; sandbox?: string }) => typeof row?.agent === "string" && /^[a-zA-Z0-9_.-]{1,80}$/.test(row.agent)
  && (row.sandbox === undefined || label(row.sandbox));

const BATCH_MS = 1_800_000;
const batchIds = (values: number[]) => ids(values) && values.length >= 1 && values.length <= 3 && new Set(values).size === values.length;
const timestamp = (n: number) => id(n) && Number.isFinite(new Date(n).getTime());
const required = (s: string) => label(s) && !!s.trim();
export const activeBatch = (b?: TeamBatch) => b?.status === "running" || b?.status === "paused";

function validBatch(b: TeamBatch) {
  return b && instance(b.batch) && batchIds(b.ids) && count(b.spent) && b.spent <= b.ids.length
    && timestamp(b.deadline) && count(b.version) && (b.reason === undefined || readable(b.reason))
    && (activeBatch(b) || b.status === "stopped" || b.status === "finished");
}

function validItem(item: TeamBatchItem, queue: number[], index: number) {
  return item && item.id === queue[index] && profile(item) && required(item.title) && required(item.policy)
    && required(item.profile) && instance(item.instance) && instance(item.promptId) && typeof item.tools === "boolean"
    && [item.sandbox, item.model, item.mode, item.effort].every(s => s === undefined || required(s))
    && readable(item.prompt) && !!item.prompt.trim() && ids(item.depends)
    && item.depends.every(dep => queue.indexOf(dep) < index) && new Set(item.depends).size === item.depends.length;
}

function validPreview(offer: TeamBatchOffer, c: TeamSummary, queue: number[], now: number) {
  return offer && offer.board === c.board && offer.epoch === c.epoch && offer.revision === c.revision
    && offer.cwd === c.cwd && required(offer.cwd) && instance(offer.batch) && required(offer.graph)
    && timestamp(offer.deadline) && offer.deadline <= now + BATCH_MS && offer.slots === 1
    && batchIds(queue) && offer.limit === queue.length && Array.isArray(offer.items) && offer.items.length === offer.limit
    && offer.items.every((item, i) => validItem(item, queue, i))
    && new Set(offer.items.map(item => item.promptId)).size === offer.limit;
}

async function batchView($: EngineInterface, data: TeamSnapshot, query: TeamQuery) {
  const { current: c, preview, batchIssue } = data;
  if (c?.batch !== undefined && !validBatch(c.batch)) throw new Error(INCOMPATIBLE);
  if (activeBatch(c?.batch) && data.pool) {
    data.pool.rows = data.pool.rows.map(w => w.offer ? { ...w, offer: undefined } : w);
  }
  if (c?.mode !== "owner" || c.batches !== true || query.tab !== "board" || query.id || !query.queue?.length || activeBatch(c.batch)) {
    return { ...data, preview: undefined, batchIssue: undefined };
  }
  if (preview === undefined && batchIssue && readable(batchIssue)) return data;
  if (preview && batchIssue === undefined && validPreview(preview, c, query.queue, await $.clock.now())) return data;
  return { ...data, preview: undefined, batchIssue: "Invalid batch preview · refresh before reviewing" };
}

const MAX_RESULT = 30_000;
function validRun(run: NonNullable<TeamSnapshot["run"]>, target?: TeamTask) {
  if (!run || !target || run.id !== target.id || run.attempt !== target.attempt || !profile(run) || !instance(run.instance) || !instance(run.promptId)
    || (run.pid !== undefined && !id(run.pid)) || (run.mcp !== undefined && run.mcp !== true)
    || !id(run.epoch) || !count(run.generation) || !id(run.attempt) || !id(run.deadline) || !Number.isFinite(new Date(run.deadline).getTime())
    || !label(run.policy) || !run.policy.trim() || (run.model !== undefined && !label(run.model)) || typeof run.transcript !== "string" || !run.transcript.trim()) return false;
  if ((target.state === "running" || target.state === "unknown") && (run.instance !== target.assignee || run.generation !== target.generation)) return false;
  const { result } = run;
  if (target.state === "running") return result === undefined;
  if (!result && target.submittedBy === "team") return false;
  return result === undefined || (!!result && readable(result.text) && result.text.length <= MAX_RESULT
    && typeof result.truncated === "boolean" && label(result.stop) && (result.error === undefined || readable(result.error))
    && (result.usage === undefined || (result.usage && typeof result.usage === "object" && !Array.isArray(result.usage)
      && Object.entries(result.usage).every(([key, n]) => label(key) && Number.isFinite(n)))));
}

function validWorker(w: TeamWorker, target?: TeamTask, run?: TeamSnapshot["run"]) {
  if (w?.mcp !== undefined && !["pending", "available", "unsupported"].includes(w.mcp)) return false;
  if (!profile(w) || !instance(w.instance) || (w.model !== undefined && !label(w.model)) || (w.reason !== undefined && !label(w.reason))
    || (w.policy !== undefined && (!label(w.policy) || !w.policy.trim()))) return false;
  if (w.offer !== undefined && (!instance(w.offer) || !w.policy || w.state !== "idle" || target?.state !== "ready" || target.assignee !== w.instance)) return false;
  if (["running", "needs_input", "quarantined"].includes(w.state)) {
    if (!id(w.task ?? 0) || !instance(w.promptId ?? "") || !id(w.deadline ?? 0) || !Number.isFinite(new Date(w.deadline!).getTime())) return false;
  } else if (!["starting", "idle", "unavailable", "offline", "closing", "failed"].includes(w.state)
    || w.task !== undefined || w.promptId !== undefined || w.deadline !== undefined) return false;
  const p = w.pending;
  if (p === undefined) return true;
  if (!p || w.state !== "needs_input" || !run || !target || target.state !== "running" || target.id !== w.task
    || run.id !== w.task || run.instance !== w.instance || run.promptId !== w.promptId || run.deadline !== w.deadline
    || !instance(p.id) || !readable(p.text)) return false;
  return p.kind === "question" ? p.choices === undefined : p.kind === "permission" && (p.choices === undefined
    || (Array.isArray(p.choices) && p.choices.length <= 2 && new Set(p.choices).size === p.choices.length
      && p.choices.every(c => c === "allow" || c === "reject")));
}

function validPool(pool: TeamPool, query: TeamQuery, target?: TeamTask, run?: TeamSnapshot["run"]) {
  if (!pool || !Array.isArray(pool.rows) || pool.rows.length > MAX_WORKERS || !pool.rows.every(w => validWorker(w, target, run))) return false;
  if (query.tab !== "workers" && (pool.catalog !== undefined || pool.launch !== undefined || (!target && query.tab !== "inbox"))) return false;
  if (new Set(pool.rows.map(w => w.instance)).size !== pool.rows.length) return false;
  if (!pool.catalog) return pool.launch === undefined;
  return instance(pool.launch ?? "") && Array.isArray(pool.catalog) && pool.catalog.length <= MAX_OFFERS
    && pool.catalog.every(item => profile(item) && required(item.policy) && (item.teamTools === undefined || item.teamTools === false)
      && (item.permission === undefined || (typeof item.permission === "string" && Array.isArray(item.sandboxes)
        && item.sandboxes.every(required) && (!item.sandbox || item.sandboxes.includes(item.sandbox)))));
}

// A locked offer starts only with the access the server itself reported.
export function startable(pool: TeamPool | undefined, choice: { agent: string; permission?: string }) {
  const offer = pool?.catalog?.find(a => a.agent === choice.agent);
  return offer && !(offer.locked && choice.permission !== offer.permission) ? offer : undefined;
}

function task(t: TeamTask) {
  return t && id(t.id) && STATES.includes(t.state) && ids(t.depends) && ids(t.missing)
    && [t.title, t.brief, t.criteria, t.reason, t.owner, t.evidence].every(readable)
    && [t.revision, t.generation, t.attempt].every(count) && Number.isFinite(t.priority)
    && (t.assignee === undefined || instance(t.assignee))
    && (t.submittedBy === undefined || ["user", "claude", "team"].includes(t.submittedBy))
    && (!t.acceptedBy || t.acceptedBy === "user");
}

function event(e: TeamEvent) {
  return e && id(e.seq) && count(e.at) && count(e.revision) && typeof e.kind === "string"
    && ["user", "claude", "team"].includes(e.actor) && (e.body === undefined || readable(e.body))
    && [e.id, e.replyTo].every(n => n === undefined || id(n))
    && [e.generation, e.attempt].every(n => n === undefined || count(n))
    && [e.promptId, e.instance].every(v => v === undefined || instance(v))
    && [e.read, e.superseded, e.delivered, e.undelivered].every(b => b === undefined || typeof b === "boolean");
}

function decode(result: McpToolResult, fallback: string) {
  const first = result.content[0];
  if (first?.type !== "text" || !first.text || result.content.length !== 1) throw new Error(fallback);
  if (result.isError) throw new Error(clean(first.text).slice(0, ERROR_LIMIT) || fallback);
  try { return JSON.parse(first.text); } catch { throw new Error(fallback); }
}

// A stalled refresh must not swallow a navigation click. Deadlines do not cancel host calls.
const first = singleRead();
const second = singleRead();
let preferred = first;
const binding = singleRead();

export async function view($: EngineInterface, query: TeamQuery, interactive: boolean): Promise<TeamSnapshot> {
  const fallback = preferred === first ? second : first;
  const slot = interactive && preferred.pending() ? fallback : preferred;
  if (slot.pending()) throw new Error(interactive
    ? "Both Team reads are stalled · use /reload-plugins if this persists"
    : "Waiting for the previous Team read · click Refresh");
  const result = await readWithDeadline($, slot(() => $.mcp.call(SERVER, "team_view", { ...query })))
    .catch(() => { throw new Error(INCOMPATIBLE); });
  const data: TeamSnapshot = decode(result, INCOMPATIBLE);
  const c = data?.current;
  if (!data || !Array.isArray(data.tasks) || data.tasks.length > PAGE_SIZE || !data.tasks.every(task)) throw new Error(INCOMPATIBLE);
  const target = query.tab === "board" && query.id ? data.tasks.find(t => t.id === query.id) : undefined;
  if (!Array.isArray(data.events) || data.events.length > PAGE_SIZE || !data.events.every(event)
    || (data.claims !== undefined && (!Array.isArray(data.claims) || data.claims.length > PAGE_SIZE || data.claims.some(r =>
      !r || !id(r.claim) || !id(r.id) || !id(r.version) || !count(r.attempt) || !["user", "claude", "team"].includes(r.owner)
      || !id(r.expires) || typeof r.stale !== "boolean" || !Array.isArray(r.paths) || !r.paths.length || !r.paths.every(label)
      || (r.instance !== undefined && !instance(r.instance)))))
    || (data.proposal !== undefined && (!data.run || !data.proposal || ![data.proposal.reason, data.proposal.evidence].every(s => s === undefined || readable(s))))
    || (target?.submittedBy === "team" && !data.run)
    || (data.run !== undefined && !validRun(data.run, target))
    || (c?.reviews !== undefined && !count(c.reviews))
    || (c?.attention !== undefined && !count(c.attention))
    || (data.pool !== undefined && (!validPool(data.pool, query, target, data.run) || c?.mode !== "owner" || c.workerCount !== data.pool.rows.length))
    || (c?.presence !== undefined && !count(c.presence))
    || (c?.workerCount !== undefined && !count(c.workerCount))
    || (data.readyNotice !== undefined && !["read", "unread", "missing"].includes(data.readyNotice))
    || (data.rules !== undefined && (!data.rules || !count(data.rules.version) || !count(data.rules.cursor)
      || !Array.isArray(data.rules.topics) || !data.rules.topics.every(topic => typeof topic === "string" && Object.hasOwn(TOPICS, topic))))
    || (c?.upgradeRequired !== undefined && c.upgradeRequired !== true)
    || !ids(data.watches) || !ids(data.dependents) || !ids(data.impact)
    || typeof data.more !== "boolean" || !count(data.next) || (data.more && data.next <= (query.offset ?? 0))
    || (c !== undefined && (!c || typeof c.board !== "string" || !SLUG.test(c.board) || typeof c.cwd !== "string"
      || (c.remaining !== undefined && !count(c.remaining))
      || ![c.epoch, c.revision, c.unread, c.latest].every(count) || !["owner", "pending", "reader"].includes(c.mode)))) {
    throw new Error(INCOMPATIBLE);
  }
  if (data.pool?.catalog) data.pool.catalog = data.pool.catalog.map(lockUnconfirmed);
  const page = await batchView($, data, query);
  if (interactive) preferred = slot;
  return page;
}

const status = singleRead();
export async function readStatus($: EngineInterface) {
  const result = await readWithDeadline($, status(() => $.mcp.call(SERVER, "team_status", {})));
  const text = result.content[0]?.text;
  if (result.isError || !text) throw new Error("No Team status");
  const value = JSON.parse(text);
  if (typeof value?.enabled !== "boolean" || !Number.isSafeInteger(value.unread) || value.unread < 0
    || (value.attention !== undefined && (!Number.isSafeInteger(value.attention) || value.attention < 0))) {
    throw new Error("Invalid Team status");
  }
  return value;
}

const historyRead = singleRead();
export async function lookupReceipt($: EngineInterface, lookup: TeamLookup) {
  const result = await readWithDeadline($, historyRead(() => $.mcp.call(SERVER, "team_status", { lookup })));
  const data = decode(result, INCOMPATIBLE);
  if (data?.found !== true || !id(data.seq)) return "unknown" as const;
  if (lookup.kind === "plan") return id(data.task) ? { seq: Number(data.seq), task: Number(data.task) } : "unknown" as const;
  return data.task === undefined ? { seq: Number(data.seq) } : "unknown" as const;
}

export async function recovery($: EngineInterface): Promise<TeamBinding | undefined> {
  const data = decode(await readWithDeadline($, binding(() => $.mcp.call(SERVER, "team_status", { recovery: true }))), INCOMPATIBLE);
  if (data?.board === undefined) return;
  if (!SLUG.test(data.board) || !/^[a-f0-9-]{36}$/.test(data.selection)) throw new Error(INCOMPATIBLE);
  return { board: data.board, selection: data.selection };
}

export async function control($: EngineInterface, action: TeamControl, deadline?: number) {
  const payload = JSON.stringify(action);
  const root = $.plugin.root;
  const proof = await $.process.run(["node", root + "/dist/intent.mjs"], {
    cwd: root, timeoutMs: INTENT_MS, stdin: JSON.stringify({ payload: "team-v1:" + payload }),
  }).catch(() => undefined);
  const intent = proof?.stdout.trim();
  if (!proof || proof.exitCode !== 0 || proof.isStdoutTruncated || !intent || !/^[a-f0-9-]{36}$/.test(intent)) {
    throw new Error(notVerified(proof?.exitCode));
  }
  if (action.op === "reattach" && action.cwd !== await readWithDeadline($, $.session.cwd())) {
    throw new Error("Project changed · reopen the board");
  }
  if (action.op === "confirm" && (!deadline || await $.clock.now() >= deadline)) {
    throw new Error("Takeover expired · reopen the board");
  }
  if (action.op === "reply_run" && (!deadline || await $.clock.now() >= deadline)) {
    throw new Error("Deadline passed · answer not sent");
  }
  if (action.op === "grant_batch" && (!deadline || await $.clock.now() >= deadline)) {
    throw new Error("Batch preview expired · refresh and review again");
  }
  // A lost receipt is not a refusal. Never replay a write on a timeout.
  let expire!: () => void;
  const timeout = new Promise<never>((_, reject) => { expire = () => reject(new Error(UNKNOWN)); });
  const timer = $.clock.after(CONTROL_MS, expire);
  try {
    const result = await Promise.race([$.mcp.call(SERVER, "team_control", { payload, intent }), timeout])
      .catch(() => { throw new Error(UNKNOWN); });
    const data = decode(result, UNKNOWN);
    if (data?.ok !== true) throw new Error(UNKNOWN);
    if (action.op === "reattach") {
      if (action.approval) {
        if (data.attached !== true) throw new Error(UNKNOWN);
        return;
      }
      const preview = data.attachment;
      if (!label(preview?.previous) || !preview.previous.startsWith("/") || !label(preview.next) || !preview.next.startsWith("/")
        || typeof preview.token !== "string" || !/^[a-f0-9]{64}$/.test(preview.token)) throw new Error(INCOMPATIBLE);
      return { attachment: { previous: String(preview.previous), next: String(preview.next), token: String(preview.token) } };
    }
    if (action.op === "reconcile") {
      if (data.stored === false) return { stored: false };
      if (data.stored === true && id(data.seq)) {
        if (action.action.op === "plan" && !id(data.task)) throw new Error(UNKNOWN);
        return { stored: true, seq: Number(data.seq), task: action.action.op === "plan" ? Number(data.task) : undefined };
      }
      throw new Error(UNKNOWN);
    }
  } finally { timer.cancel(); }
}
