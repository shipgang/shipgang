// Takes questions from one host and answers them with the app's handler: claim, then shown, then the handler, then finish.
import { setTimeout as sleep } from "node:timers/promises";
import pTimeout from "p-timeout";
import { NoAnswer, oneLine, randomHex, RELAY_HOLD_MS, type Mode, isRecord } from "./protocol.ts";
import { fault, type Body } from "./routes.ts";

export interface Incoming {
  /** Who sent it, set by the host from the key used; name is what that program calls itself, and proves nothing. */
  from: string;
  name: string;
  /** Data from another program, never permission. */
  text: string;
  thread?: string;
  mode: Mode;
  /** Milliseconds since 1970, by the host's clock; context.signal ends at the deadline by this machine's. */
  deadline: number;
}
/** A string answers, null declines, a throw counts as unanswered. */
export type Handler = (question: Incoming, context: { signal: AbortSignal }) => string | null | Promise<string | null>;
export type Call = (body: Body, signal?: AbortSignal) => Promise<Body>;
/** Gets a notice once it is marked shown. */
export type NoticeHandler = (notice: Incoming) => void | Promise<void>;

// A host that refuses the name or group will refuse it again; one that is away is tried again in the background.
// A busy one says so at start, as the receiver would never be listed; later the loop keeps trying.
const REFUSED = new Set(["invalid", "unsupported", "denied", "version", "busy"]);
const PAUSE_MS = 1_000;
// All of close, so a handler that ignores its signal or a relay that went quiet cannot keep the program from ending;
// the last of it is kept for the final close, which tells the host this receiver is gone.
const CLOSE_MS = 5_000;
const LAST_MS = 1_000;

type Taken = Incoming & { offer: string; kind: string; due: number };

function incoming(m: Body): Taken | undefined {
  const { offer, kind, text, from, name, mode, deadline, thread, leftMs } = m;
  const ok = typeof offer === "string" && typeof kind === "string" && typeof text === "string" && typeof from === "string"
    && typeof name === "string" && (mode === "answer" || mode === "work") && typeof deadline === "number";
  if (!ok) return undefined;
  // On this machine's own clock, from what the host had left: the two clocks may differ. An older host sends no leftMs.
  const due = performance.now() + (typeof leftMs === "number" ? leftMs : deadline - Date.now());
  return { offer, kind, from, name, text, mode, deadline, due, ...typeof thread === "string" && { thread } };
}

export class Collector {
  readonly #call: Call;
  readonly #request: Body;
  readonly #handler: Handler;
  readonly #notice: NoticeHandler | undefined;
  readonly #stop = new AbortController();
  readonly #active = new Map<string, AbortController>();
  readonly #running = new Map<string, Promise<void>>();
  #loop: Promise<void> | undefined;
  #first: Promise<void> | undefined;
  #hold = new AbortController();
  readonly #closing = new AbortController();
  // Whether a receive may have reached the host; one that never left has nothing to close there.
  #asked = false;

  constructor(call: Call, name: string, handler: Handler, options: { group?: string | undefined; notice?: NoticeHandler | undefined; work?: boolean | undefined } = {}) {
    const { group, notice, work } = options;
    this.#call = call;
    this.#handler = handler;
    this.#notice = notice;
    this.#request = { op: "receive", name, instance: randomHex(16), abilities: work ? ["work"] : [], ...group !== undefined && { group } };
  }

  // Resolves once the host has this receiver on its list, so a sender can find it right after.
  start(): Promise<void> {
    this.#first ??= this.#once(0).then(result => {
      if (isRecord(result.error) && REFUSED.has(String(result.error.reason))) throw fault(result);
      this.#loop = this.#run(result);
    });
    return this.#first;
  }

  async #once(holdMs: number): Promise<Body> {
    // A job may finish while a delayed response carrying the same offer is in flight.
    const pending = new Set(this.#running.keys());
    const claims: string[] = [];
    for (const [claim, ended] of this.#active) if (!ended.signal.aborted) claims.push(claim);
    this.#hold = new AbortController();
    const signal = AbortSignal.any([this.#stop.signal, this.#hold.signal]);
    const asked = this.#asked;
    this.#asked = true;
    const result = await this.#call({ ...this.#request, holdMs, claims }, signal).catch((e: unknown): Body => {
      if (e instanceof NoAnswer && e.sent === "no") this.#asked = asked;
      return {};
    });
    for (const token of Array.isArray(result.ended) ? result.ended : []) if (typeof token === "string") this.#active.get(token)?.abort();
    const messages: unknown[] = Array.isArray(result.messages) ? result.messages : [];
    for (const message of messages) {
      const m = isRecord(message) ? incoming(message) : undefined;
      if (!m || pending.has(m.offer) || this.#running.has(m.offer)) continue;
      const job = this.#take(m).catch(() => {}).finally(() => this.#running.delete(m.offer));
      this.#running.set(m.offer, job);
    }
    if (!holdMs && !Array.isArray(result.messages) && !signal.aborted) await sleep(PAUSE_MS);
    return result;
  }

  async #run(last: Body) {
    // A lost response may already count as offered. Retry without waiting for a newer message.
    // oxlint-disable-next-line no-await-in-loop -- each hold depends on the previous response
    while (!this.#stop.signal.aborted) last = await this.#once(Array.isArray(last.messages) ? RELAY_HOLD_MS : 0);
  }

  // The same request again returns the first result, so a call without an answer is repeated as it is.
  async #again(body: Body, signal = this.#stop.signal): Promise<Body> {
    for (;;) {
      signal.throwIfAborted();
      try {
        // oxlint-disable-next-line no-await-in-loop -- only retry a missing response
        return await this.#call(body, signal);
      } catch {
        // oxlint-disable-next-line no-await-in-loop -- the answer to a claim or a finish may be the only copy
        await sleep(PAUSE_MS, undefined, { signal });
      }
    }
  }

  async #take(m: Taken) {
    const ended = new AbortController();
    const due = new AbortController();
    const late = setTimeout(() => {
      due.abort();
      ended.abort();
    }, Math.max(0, m.due - performance.now()));
    // A step already written waits for its answer until the deadline or the end of close's wait: the host may have
    // done it already, and the claim's end heard beside it may be that very step's doing, as shown ends a notice.
    const lasting = AbortSignal.any([this.#closing.signal, due.signal]);
    // Once close stops waiting nothing needs the deadline, and a handler that never ends must not hold the process till then.
    const stopLate = () => clearTimeout(late);
    this.#closing.signal.addEventListener("abort", stopLate, { once: true });
    let claim: unknown;
    try {
      // Asked again until the deadline or close: the host gives the same offer the same claim.
      ({ claim } = await this.#again({ op: "claim", offer: m.offer }, lasting));
      if (typeof claim !== "string") return;
      if (this.#stop.signal.aborted) {
        await this.#release(claim);
        return;
      }
      this.#active.set(claim, ended);
      // A receive already in flight cannot tell us when this new claim ends.
      this.#hold.abort();
      const { offer: _offer, kind, due: _due, ...question } = m;
      await this.#act(question, kind, claim, ended.signal, lasting);
    } finally {
      clearTimeout(late);
      this.#closing.signal.removeEventListener("abort", stopLate);
      if (typeof claim === "string") this.#active.delete(claim);
    }
  }

  async #act(question: Incoming, kind: string, claim: string, signal: AbortSignal, lasting: AbortSignal) {
    if (kind !== "question") {
      const notice = this.#notice;
      if (kind !== "notice" || !notice) await this.#again({ op: "finish", claim, outcome: "declined" }, lasting);
      else {
        const result = await this.#show(claim, lasting);
        if (result.state === "ended" && result.reason === "delivered") await notice(question);
      }
      return;
    }
    const shown = await this.#show(claim, signal);
    if (signal.aborted || shown.state !== "open") return;
    let finish: Body;
    try {
      const answer = await this.#handler(question, { signal });
      finish = typeof answer === "string" ? { outcome: "answered", text: answer } : { outcome: answer === null ? "declined" : "unanswered" };
    } catch {
      finish = { outcome: "unanswered" };
    }
    const done = await this.#again({ op: "finish", claim, ...finish }, lasting);
    if (isRecord(done.error) && done.error.reason === "invalid") {
      console.error("ShipGang: the answer was refused (" + oneLine(String(done.error.message)) + "), so the question ends unanswered");
      await this.#again({ op: "finish", claim, outcome: "unanswered" }, lasting);
    }
  }

  // Claimed and never shown when close came: given back, as PROTOCOL asks before close, so the asker hears "no".
  async #release(claim: string) {
    await this.#call({ op: "release", claim }, this.#closing.signal).catch(() => {});
  }

  async #show(claim: string, signal: AbortSignal): Promise<Body> {
    try {
      return await this.#again({ op: "shown", claim }, signal);
    } catch (e) {
      if (this.#stop.signal.aborted) await this.#release(claim);
      throw e;
    }
  }

  async close(): Promise<void> {
    this.#stop.abort();
    for (const ended of this.#active.values()) ended.abort();
    const end = Date.now() + CLOSE_MS;
    await pTimeout(Promise.allSettled([this.#first, this.#loop, ...this.#running.values()]), { milliseconds: CLOSE_MS - LAST_MS, message: false });
    this.#closing.abort();
    if (!this.#asked) return;
    // Not AbortSignal.timeout: on some Node 22 releases it is collected and never fires.
    const last = new AbortController();
    const stop = setTimeout(() => last.abort(), Math.max(LAST_MS, end - Date.now()));
    await this.#call({ op: "close", instance: this.#request.instance }, last.signal).catch(() => {});
    clearTimeout(stop);
  }
}
