// Takes questions from the host one at a time and hands each to the Claude session as a wake.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { randomHex, type Delivery, type FinishOutcome } from "../../sdk/src/protocol.ts";
import type { Caller, Host } from "../../sdk/src/host.ts";
import { MAX_REPLY } from "../../plugin/shared/channel.ts";
import { hiddenCharacters } from "../../plugin/shared/characters.ts";
import { redact } from "../redaction.ts";

export type Dispatch = "queued" | "refused" | "busy" | "unknown";
type Open = { claim: string; wake: string; message: Delivery; ticket?: string; entered?: boolean; shown?: boolean; answered?: boolean; closing?: boolean; late?: ReturnType<typeof setTimeout> };

const HOLD_MS = 25_000;
const INSTANCE_BYTES = 16;
const PAUSE_MS = 1_000;
// The host ends a question at its deadline, and a loaded machine can stall this loop over that moment:
// the busy end goes out this long before, or a quarter of what is left of a short question.
const BEFORE_DEADLINE_MS = 400;
// An app that never comes for its answer.
const UNREAD_MS = 600_000;
const unavailable = { error: "unavailable" };
const invalid = { error: "invalid" };
// Cut at a whole character: half an emoji is text the host refuses.
const whole = (text: string, max: number) => text.length <= max ? text : text.slice(0, /[\uD800-\uDBFF]/.test(text[max - 1] ?? "") ? max - 1 : max);
const readable = (text: unknown): text is string => typeof text === "string" && text.length <= MAX_REPLY && !!text.trim()
  && !hiddenCharacters(text) && !/(?![\n\t])\p{Cc}/u.test(text);

export function bridge(host: Host, name: string, dispatch: (wake: string) => Promise<Dispatch>, allowed: () => Promise<boolean>) {
  const self: Caller = { from: "self", name };
  const instance = randomHex(INSTANCE_BYTES);
  const stop = new AbortController();
  let hold = new AbortController();
  let open: Open | undefined;
  let taking = false;
  const decisions = new Set<Promise<Open | undefined>>();
  // Answers their app has not read yet, by question: when each was given.
  const unread = new Map<string, number>();
  const call = (body: Record<string, unknown>, signal?: AbortSignal) => host.handle(self, { v: 1, ...body }, signal) as Promise<Record<string, unknown>>;

  // The question stays open until the host has taken its end, so a refused finish can still be closed another way.
  async function finish(entry: Open, outcome: FinishOutcome, text?: string) {
    hold.abort();
    const done = await call({ op: "finish", claim: entry.claim, outcome, ...text !== undefined && { text } });
    if ("error" in done) return false;
    settle(entry);
    if (outcome !== "answered") return true;
    // Concurrent replies get the same winning snapshot, without the text for an inbox.
    if (done.state !== "answered" || entry.answered || (done.text !== undefined && done.text !== text)) return false;
    entry.answered = true;
    if (done.text !== undefined) unread.set(entry.message.id, Date.now());
    return true;
  }

  function settle(entry: Open) {
    clearTimeout(entry.late);
    if (open === entry) open = undefined;
  }

  // A claim whose turn never began was not read by anyone: busy lets the app ask again.
  async function untaken(entry: Open) {
    entry.closing = true;
    if (!await finish(entry, "busy").catch(() => false)) entry.closing = false;
  }

  // Claims the message, or ends it when this session cannot take it; the open question it took, if any.
  async function claimed(m: Delivery) {
    const known = m.kind === "question" || m.kind === "notice";
    // Reserved at once: two offers in one result must not both pass.
    const fits = known && !open && !taking;
    if (fits) taking = true;
    try {
      // Decided before the claim, so a message nobody here can take ends busy at once instead of waiting.
      // A session that closed meanwhile cannot take it either.
      const ok = fits && !stop.signal.aborted && await allowed() && !stop.signal.aborted;
      const { claim } = await call({ op: "claim", offer: m.offer });
      if (typeof claim !== "string") return;
      const entry: Open = { claim, wake: randomUUID(), message: m };
      if (!ok) {
        await finish(entry, known ? "busy" : "declined");
        return;
      }
      open = entry;
      hold.abort();
      // Before the host's deadline, which would end it as maybe shown.
      const left = m.deadline - Date.now();
      entry.late = setTimeout(() => {
        if (open === entry && !entry.entered) void untaken(entry);
      }, Math.max(0, left - Math.min(BEFORE_DEADLINE_MS, left / 4)));
      return entry;
    } finally {
      if (fits) taking = false;
    }
  }

  // The deadline on this machine's clock, which may differ from the host's; an older host sends no leftMs.
  const here = (m: Delivery): Delivery => typeof m.leftMs === "number" ? { ...m, deadline: Date.now() + m.leftMs } : m;

  async function take(m: Delivery) {
    const deciding = claimed(m);
    decisions.add(deciding);
    const entry = await deciding.finally(() => decisions.delete(deciding));
    if (!entry) return;
    const state = await dispatch(entry.wake).catch((): Dispatch => "unknown");
    if (open === entry && (state === "busy" || state === "refused")) await finish(entry, "busy");
  }

  async function loop() {
    while (!stop.signal.aborted) {
      hold = new AbortController();
      const signal = AbortSignal.any([stop.signal, hold.signal]);
      const claims = open ? [open.claim] : [];
      try {
        // oxlint-disable-next-line no-await-in-loop -- one receive at a time is the protocol's loop
        const result = await call({ op: "receive", name, instance, abilities: ["work"], holdMs: HOLD_MS, claims }, signal);
        const { ended, messages } = result;
        if ("error" in result || !Array.isArray(ended) || !Array.isArray(messages)) throw new Error("No receive");
        if (open && ended.includes(open.claim)) settle(open);
        for (const m of messages as Delivery[]) void take(here(m)).catch(() => {});
      } catch {
        // oxlint-disable-next-line no-await-in-loop -- a failed receive waits before the next
        if (!stop.signal.aborted) await sleep(PAUSE_MS);
      }
    }
  }

  const current = (ticket: unknown) => open && typeof ticket === "string" && open.ticket === ticket ? open : undefined;

  // The answers the hooks get, by control op.
  const ops: Record<string, (data: Record<string, unknown>) => Promise<object> | object> = {
    async identify({ wake, busy }) {
      const q = open;
      if (!q || q.closing || q.wake !== wake || q.ticket) return unavailable;
      const work = q.message.mode === "work";
      if (busy === "all" || (busy === "answer" && !work)) {
        await finish(q, "busy");
        return unavailable;
      }
      q.ticket = randomUUID();
      const { name: app, thread, text, deadline, kind } = q.message;
      return { ticket: q.ticket, deadline, work, app, threadId: thread ?? "main", text, kind };
    },
    enter({ ticket }) {
      const q = current(ticket);
      if (!q || q.closing) return unavailable;
      q.entered = true;
      clearTimeout(q.late);
      return { ok: true };
    },
    async shown({ ticket }) {
      const q = current(ticket);
      if (!q) return unavailable;
      if (!q.shown) {
        q.shown = true;
        const snapshot = await call({ op: "shown", claim: q.claim });
        if (snapshot.state !== "open") {
          settle(q);
          return snapshot.state === "ended" && snapshot.reason === "delivered" ? { ok: true, done: true } : unavailable;
        }
      }
      return { ok: true };
    },
    // Before the turn has a ticket, only the wake is known.
    async busy({ ticket, entered }) {
      const q = open;
      if (!q || typeof ticket !== "string" || (q.ticket !== ticket && (q.entered || q.wake !== ticket))) return unavailable;
      if (entered === false) q.entered = false;
      return await finish(q, "busy") ? { ok: true } : unavailable;
    },
    async answer({ ticket, text }) {
      const q = current(ticket);
      if (!q) return unavailable;
      if (text === null) return await finish(q, "declined") ? { ok: true } : unavailable;
      if (!readable(text) || q.message.kind !== "question") return invalid;
      // A mask can be longer than what it hides.
      const sent = whole(redact(text), MAX_REPLY);
      // The mask writes a tab as a space; that alone hid nothing.
      return await finish(q, "answered", sent) ? { ok: true, masked: sent !== text.replaceAll("\t", " ") } : unavailable;
    },
    async unanswered({ ticket }) {
      const q = current(ticket);
      return q && await finish(q, "unanswered") ? { ok: true } : unavailable;
    },
  };

  const running = loop();
  return {
    ops,
    busy() {
      for (const [id, at] of unread) if (Date.now() - at > UNREAD_MS) unread.delete(id);
      return !!open || taking || decisions.size > 0 || unread.size > 0;
    },
    read: (id: string) => { unread.delete(id); },
    async close() {
      stop.abort();
      await running;
      // A message the last receive returned is claimed or ended before this receiver goes.
      await Promise.allSettled(decisions);
      if (open && !open.entered) await untaken(open);
      if (open) clearTimeout(open.late);
      await call({ op: "close", instance }).catch(() => {});
    },
  };
}
