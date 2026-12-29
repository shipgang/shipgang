import { createHash, randomUUID } from "node:crypto";
import { LOCAL_APP, MAX_QUESTION, MAX_QUESTION_MS, MAX_REPLY, NAME, QUESTION_MS, UUID } from "../../shared/channel.ts";
import { hiddenCharacters } from "../../shared/characters.ts";
import { redact } from "../redaction.ts";

const MAX_REQUESTS = 512;
const MAX_WAITERS = 3;
const INTERVAL = 10_000;
const BURST = 6;
const WINDOW = 60_000;
const LOCAL_HISTORY_MS = 60 * WINDOW;
export type Delivery = "queued" | "refused" | "busy" | "unknown";
type State = Delivery | "pending" | "answered" | "cancelled" | "timeout" | "expired";
export type Release = "auto" | "manual";
export type Target = { alias: string; sessionId: string; instanceId: string };
/** "work" lets Claude change the project. A missing mode means answer only. */
export type Mode = "work" | "answer";
/** `waitMs` is how long the reply may take, from 5 to 30 minutes. */
export type Ask = { requestId: string; threadId: string; text: string; release?: Release; mode?: Mode; waitMs?: number };
export type Limits = { text: number; reply: number; waitMs: number };
const limits: Limits = { text: MAX_QUESTION, reply: MAX_REPLY, waitMs: MAX_QUESTION_MS };
type Entry = Omit<Ask, "release" | "mode" | "waitMs"> & { digest: string; state: State; deadline: number; wake: string; ticket?: string; entered?: boolean; reviewed?: string;
  answer?: string; auto: boolean; work: boolean; release?: Release; draft: boolean; app: string; waiters: Set<() => void> };
const invalid = { error: "invalid" };
const unavailable = { error: "unavailable" };
const safe = (text: unknown, limit: number): text is string => typeof text === "string" && text.length <= limit && !!text.trim()
  && !hiddenCharacters(text) && !/(?!\n)\p{Cc}/u.test(text) && redact(text) === text;
/** What a client sends. Older sessions refuse keys they don't know, so the defaults never go over the wire. */
export const outgoing = ({ mode, waitMs, ...ask }: Ask) => ({ ...ask, ...(mode === "work" && { mode }), ...(waitMs !== undefined && waitMs !== QUESTION_MS && { waitMs }), text: ask.text.replaceAll("\r\n", "\n") });
const snapshot = ({ requestId, threadId, state, answer, release }: Entry) => ({ requestId, threadId, state, answer, release });
export function record(data: unknown): data is Record<string, unknown> {
  return !!data && typeof data === "object" && !Array.isArray(data);
}

// One outstanding question across all apps. Every transition except delivery is synchronous.
export function questions(target: Target, dispatch: (wake: string) => Promise<Delivery>, now = Date.now) {
  const histories = new Map<string, Map<string, Entry>>();
  let pending: Entry | undefined;
  let sending = false;
  let auto = false;
  let recent: number[] = [];
  let deadline: NodeJS.Timeout | undefined;
  const active = () => {
    if (pending && pending.deadline <= now()) settle(pending, "timeout");
    return pending;
  };
  function settle(entry: Entry, state: State, answer?: string) {
    if (entry !== pending) return;
    clearTimeout(deadline);
    pending = undefined;
    entry.state = state;
    entry.text = entry.wake = "";
    entry.ticket = entry.reviewed = undefined;
    entry.answer = answer;
    for (const finish of entry.waiters) finish();
    if (answer) setTimeout(() => { entry.answer = entry.release = undefined; entry.state = "expired"; }, QUESTION_MS).unref();
  }
  function revoke(app: string) {
    if (pending?.app === app) settle(pending, "cancelled");
    histories.delete(app);
  }
  function identify(wake: string, busy?: unknown) {
    const q = active();
    if (!q || q.wake !== wake || q.ticket) return unavailable;
    if (busy === "all" || (busy === "answer" && !q.work)) {
      settle(q, "busy");
      return unavailable;
    }
    q.ticket = randomUUID();
    return { ticket: q.ticket, deadline: q.deadline, draft: q.draft, auto: auto && q.auto, work: q.work, app: q.app, threadId: q.threadId, text: q.text };
  }
  /** Whether this question may still start a turn. The app can cancel it while Claude Code holds the message. */
  function enter(ticket: string) {
    const q = active();
    if (!q || !ticket || q.ticket !== ticket) return unavailable;
    q.entered = true;
    return { ok: true };
  }
  /** Takes the wake instead when the session never learned the ticket, so only before a turn has it. */
  function busy(id: string) {
    const q = active();
    if (!q || !id || (q.ticket !== id && (q.entered || q.wake !== id))) return unavailable;
    settle(q, "busy");
    return { ok: true };
  }
  function review(ticket: string, text: unknown) {
    const q = active();
    if (!q || !ticket || q.ticket !== ticket) return unavailable;
    if (!safe(text, MAX_REPLY)) {
      settle(q, "refused");
      return invalid;
    }
    q.reviewed = text;
    return { ok: true, question: q.text, auto: auto && q.auto };
  }
  function answer(ticket: string, text: unknown, unreviewed = false) {
    const q = active();
    if (!q || !ticket || q.ticket !== ticket) return unavailable;
    if (text !== null && (typeof text !== "string" || text !== q.reviewed)) return invalid;
    // The user can turn this off after the hook decided to skip the dialog.
    if (unreviewed && !(auto && q.auto)) {
      settle(q, "refused");
      return unavailable;
    }
    if (text !== null) q.release = unreviewed ? "auto" : "manual";
    settle(q, text === null ? "refused" : "answered", text ?? undefined);
    return { ok: true };
  }
  function grant(app: string, draft = false) {
    if (histories.has(app)) throw new Error("Already paired");
    const history = new Map<string, Entry>();
    histories.set(app, history);
    return (data: unknown, signal: AbortSignal, client?: string) => {
      if (history !== histories.get(app) || !record(data)) return unavailable;
      const local = app === LOCAL_APP;
      if (data.op === "session") return local ? { ...target, release: auto ? "auto" : "manual", limits } : target;
      const { op, instanceId, requestId, threadId, text } = data;
      if (instanceId !== target.instanceId || typeof requestId !== "string" || !UUID.test(requestId)) return invalid;
      const current = active();
      // A local client cannot read or cancel another client’s request by ID alone.
      const id = client ? client + ":" + requestId : requestId;
      const prior = history.get(id);
      if (op === "ask") {
        if (!safe(text, MAX_QUESTION) || typeof threadId !== "string" || !NAME.test(threadId)
          || Object.keys(data).some(k => !["op", "instanceId", "requestId", "threadId", "text", "mode", "waitMs", ...(local ? ["release"] : [])].includes(k))) return invalid;
        const waitMs = data.waitMs ?? QUESTION_MS;
        if (typeof waitMs !== "number" || !Number.isInteger(waitMs) || waitMs < QUESTION_MS || waitMs > MAX_QUESTION_MS) return invalid;
        // Anything but the exact words stays reviewed and answer-only.
        const unreviewed = data.release === "auto";
        const work = data.mode === "work";
        const digest = createHash("sha256").update(JSON.stringify([threadId, text, unreviewed, work, waitMs])).digest("hex");
        if (prior) return prior.digest === digest ? snapshot(prior) : { error: "conflict" };
        if (current || sending) return { error: "busy" };
        const time = now();
        if (local && history.size >= MAX_REQUESTS) {
          for (const [key, entry] of history) {
            if (time < entry.deadline + LOCAL_HISTORY_MS) break;
            history.delete(key);
          }
        }
        if (history.size >= MAX_REQUESTS) return { error: "grant_full" };
        recent = recent.filter(start => start > time - WINDOW);
        if (recent.length >= BURST || (recent.at(-1) ?? -Infinity) > time - INTERVAL) return { error: "rate_limited" };
        recent.push(time);
        const entry: Entry = { requestId, threadId, app, text, digest, state: "pending", deadline: time + waitMs,
          waiters: new Set(), draft, auto: unreviewed, work, wake: randomUUID() };
        pending = entry;
        history.set(id, entry);
        deadline = setTimeout(() => settle(entry, "timeout"), waitMs).unref();
        sending = true;
        void dispatch(entry.wake).catch(() => "unknown" as const).then(state => {
          sending = false;
          if (active() !== entry) return;
          if (state === "busy" || state === "refused") settle(entry, state);
          else entry.state = state;
        });
        return snapshot(entry);
      }
      if (op !== "get" && op !== "wait" && op !== "cancel") return invalid;
      if (!prior) return unavailable;
      if (op === "cancel" && prior === current) settle(prior, "cancelled");
      if (op === "wait" && prior === current) {
        if (prior.waiters.size >= MAX_WAITERS) return { error: "busy" };
        return new Promise(resolve => {
          const finish = () => { prior.waiters.delete(finish); resolve(snapshot(prior)); };
          signal.addEventListener("abort", finish, { once: true });
          prior.waiters.add(finish);
        });
      }
      return snapshot(prior);
    };
  }
  return { grant, identify, enter, busy, review, answer, revoke, auto: (on: boolean) => { auto = on; } };
}
