import { sha256Hex, TEXT_AFTER_READ_MS, type Cancel, type Delivery, type EndReason, type Send, type Snapshot } from "./protocol.ts";
import type { Caller, MessageRecord } from "./host-types.ts";

type Removable = "ask" | "answer" | "claim";

function without(r: MessageRecord, ...keys: Removable[]): MessageRecord {
  const copy = { ...r };
  for (const key of keys) delete copy[key];
  return copy;
}

export const bump = (r: MessageRecord, change: Partial<MessageRecord>, ...drop: Removable[]): MessageRecord =>
  ({ ...without(r, ...drop), ...change, revision: r.revision + 1 });

// now: as the response is written, so leftMs holds for the reader when it arrives.
export function snapshot(r: MessageRecord, now: number): Snapshot {
  const base = { id: r.id, revision: r.revision, shown: r.shown, deadline: r.deadline, leftMs: Math.max(0, r.deadline - now) };
  if (r.state === "answered") return { ...base, state: r.state, ...r.answer !== undefined && { text: r.answer } };
  if (r.state === "ended") return { ...base, state: r.state, reason: r.reason ?? "gone" };
  return { ...base, state: r.state };
}

// Once it ends, nobody can be offered it any more: its text and the fields it carried go.
export const end = (r: MessageRecord, reason: EndReason, now: number, shown = r.shown) =>
  bump(r, { state: "ended", reason, shown, ended: now, extra: {} }, "ask");

export const answered = (r: MessageRecord, now: number, text?: string) =>
  bump(r, { state: "answered", shown: "yes", ended: now, extra: {}, ...text !== undefined && { answer: text } }, "ask");

export const expire = (r: MessageRecord, now: number) => r.state === "open" && now >= r.deadline ? end(r, "timeout", now) : r;

export function forgettable(r: MessageRecord, now: number, keepMs: number): "record" | "text" | undefined {
  if (r.state !== "open" && (r.ended ?? r.accepted) + keepMs <= now) return "record";
  if (r.answer !== undefined && r.read !== undefined && r.read + TEXT_AFTER_READ_MS <= now) return "text";
  return undefined;
}

export const released = (r: MessageRecord) => bump(r, { shown: "no" }, "claim");

// "The same request" is every field except age; defaults count as given, so leaving one out matches spelling it.
export function fingerprint(send: Send, requires: string[]): Promise<string> {
  const extra = Object.keys(send.extra).toSorted().map(key => [key, send.extra[key]]);
  return sha256Hex(JSON.stringify([
    send.receipt, send.to, send.kind, send.text, send.thread ?? null, send.mode, send.waitMs, send.inbox ?? null, requires.toSorted(), extra,
  ]));
}

const base = (caller: Caller, now: number) => ({ from: caller.from, name: caller.name, accepted: now, revision: 1, requires: [], extra: {} });

export function accept(caller: Caller, send: Send, requires: string[], print: string, now: number): MessageRecord {
  return {
    ...base(caller, now), id: send.id, receipt: send.receipt, fingerprint: print, to: send.to, kind: send.kind, ask: send.text,
    ...send.thread !== undefined && { thread: send.thread }, mode: send.mode, requires, extra: send.extra,
    ...send.inbox !== undefined && { inbox: send.inbox }, deadline: now + send.waitMs, state: "open", shown: "no",
  };
}

// A cancel that arrives before its send is kept, so the send that comes late finds it ended and never runs.
export function tombstone(caller: Caller, cancel: Cancel, now: number): MessageRecord {
  return {
    ...base(caller, now), id: cancel.id, receipt: cancel.receipt, to: "", kind: "question", mode: "answer",
    deadline: now, state: "ended", shown: "unknown", reason: "cancelled", ended: now,
  };
}

export function reply(question: MessageRecord, caller: Caller, text: string, now: number, waitMs: number): MessageRecord {
  return {
    ...base(caller, now), id: crypto.randomUUID(), receipt: "", fingerprint: "", to: question.inbox ?? "", member: question.from, kind: "reply", ask: text,
    ...question.directInbox && { direct: true },
    ...question.thread !== undefined && { thread: question.thread }, mode: "answer", replyTo: question.id,
    deadline: now + waitMs, state: "open", shown: "no",
  };
}

// Fields the sender asked to carry come first, so they can never stand in for one the host sets.
export function deliver(r: MessageRecord, offer: string, now: number): Delivery {
  const shared = {
    ...r.extra, offer, id: r.id, to: r.to, from: r.from, name: r.name, text: r.ask ?? "", ...r.thread !== undefined && { thread: r.thread },
    mode: r.mode, deadline: r.deadline, leftMs: Math.max(0, r.deadline - now), ...r.requires.length > 0 && { requires: r.requires },
  };
  if (r.kind !== "reply") return { ...shared, kind: r.kind };
  return { ...shared, kind: r.kind, replyTo: r.replyTo ?? "", ...r.outcome && { state: "ended" as const, ...r.outcome } };
}

// A question to an inbox that ends without an answer says so there, in the step that ends it, unless it was cancelled:
// otherwise its sender, told the answer comes by itself, waits for nothing.
export function told(put: MessageRecord[], before: (id: string) => MessageRecord | undefined, now: number, waitMs: number): MessageRecord[] {
  return put.flatMap(r => {
    if (r.kind !== "question" || r.inbox === undefined || r.state !== "ended" || r.reason === "cancelled" || r.reason === undefined) return [];
    if (before(r.id)?.state !== "open") return [];
    const by = r.claim ? { from: r.claim.member, name: r.claim.name ?? r.toName ?? "" } : { from: r.member ?? "", name: r.toName ?? "" };
    return [{ ...reply(r, by, "", now, waitMs), outcome: { reason: r.reason, shown: r.shown } }];
  });
}

const owner = (r: MessageRecord) => (r.kind === "reply" ? r.member ?? r.from : r.from);

function add(counts: Map<string, number>, key: string, by: number) {
  const n = (counts.get(key) ?? 0) + by;
  if (n > 0) counts.set(key, n);
  else counts.delete(key);
}

// Every record, and the three ways the host finds one fast. Only put and drop change them, so they always agree.
export class Records {
  readonly #all = new Map<string, MessageRecord>();
  readonly #claims = new Map<string, string>();
  readonly #open = new Map<string, MessageRecord>();
  // Open and unclaimed, by address: what a receive may be offered, without reading a week of finished records.
  readonly #byTo = new Map<string, Set<string>>();
  // Kept and open records by sender, so a sender's share is known without reading them all. A reply is kept on the
  // asker's share, as its questions made it, and is not open on anyone's, so an inbox nobody reads blocks no answer.
  readonly #kept = new Map<string, number>();
  readonly #opened = new Map<string, number>();

  get = (id: string) => this.#all.get(id);
  all = () => this.#all.values();
  open = () => this.#open.values();
  waiting = (address: string): Iterable<string> => this.#byTo.get(address) ?? [];
  kept = (from: string) => this.#kept.get(from) ?? 0;
  opened = (from: string) => this.#opened.get(from) ?? 0;

  byClaim(token: string) {
    const id = this.#claims.get(token);
    return id === undefined ? undefined : this.#all.get(id);
  }

  // Returns the record it replaces.
  put(r: MessageRecord): MessageRecord | undefined {
    const before = this.drop(r.id);
    this.#all.set(r.id, r);
    add(this.#kept, owner(r), 1);
    if (r.state === "open") {
      this.#open.set(r.id, r);
      if (r.kind !== "reply") add(this.#opened, r.from, 1);
    }
    if (r.state === "open" && !r.claim) this.#byTo.set(r.to, (this.#byTo.get(r.to) ?? new Set()).add(r.id));
    if (r.claim) this.#claims.set(r.claim.token, r.id);
    return before;
  }

  drop(id: string): MessageRecord | undefined {
    const r = this.#all.get(id);
    if (!r) return undefined;
    this.#all.delete(id);
    add(this.#kept, owner(r), -1);
    if (r.claim) this.#claims.delete(r.claim.token);
    if (this.#open.delete(id) && r.kind !== "reply") add(this.#opened, r.from, -1);
    const ids = this.#byTo.get(r.to);
    ids?.delete(id);
    if (ids?.size === 0) this.#byTo.delete(r.to);
    return r;
  }
}
