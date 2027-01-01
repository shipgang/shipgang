// One question or notice, kept by the app before anything is written, so a restart can ask about it instead of asking again.
import { DEFAULT_WAIT_MS, NoAnswer, randomHex, ShipGangError, type EndReason, type Kind, type Mode, type Shown, type SnapshotRead, isRecord } from "./protocol.ts";
import { fault, type Body, type Route } from "./routes.ts";
import { setTimeout as pause } from "node:timers/promises";

export interface SavedQuestion {
  v: 1;
  id: string;
  receipt: string;
  // When the id was made, by this machine's clock: age is counted from it.
  made: number;
  to: string;
  kind: Kind;
  text: string;
  mode: Mode;
  waitMs: number;
  thread?: string;
  // Set before the first byte of the first send, so a resumed question knows the receiver may have read it.
  sent?: true;
}

// Known values complete in an editor; a newer receiver may send others, which still pass.
export type ShownValue = Shown | (string & {});
/** How a question ended; with shown "yes" or "unknown" the receiver may have acted, also after a cancel or a timeout. */
export type Outcome =
  | { state: "answered"; text: string | undefined; shown: ShownValue }
  | { state: "ended"; reason: EndReason | (string & {}); shown: ShownValue }
  | { state: "unknown"; message: string };

interface Resolve { route(to: string): Promise<{ route: Route; address: string }> }

const RETRY_MS = [500, 1_000, 2_000, 5_000];
// After the deadline a host ends the message by itself; past this margin with no answer, nobody will tell us.
const LATE_MS = 5_000;
const HOLD_MS = 25_000;
// A host that answers a look at once, without holding it, is asked no more often than this.
const LOOK_MS = 500;
const CANCEL_MS = 2_000;

const isSnapshot = (v: Body): v is Body & SnapshotRead => typeof v.id === "string" && typeof v.state === "string"
  && typeof v.revision === "number" && typeof v.deadline === "number";

function outcomeOf(snapshot: SnapshotRead): Outcome | undefined {
  if (snapshot.state === "open") return undefined;
  if (snapshot.state === "answered") return { state: "answered", text: snapshot.text, shown: snapshot.shown };
  // A state this version does not know may be a step a later version adds before the end, so it is waited through.
  if (snapshot.state !== "ended") return undefined;
  return { state: "ended", reason: typeof snapshot.reason === "string" ? snapshot.reason : "ended", shown: snapshot.shown };
}

const hostSays = (e: unknown, reason: string) => e instanceof ShipGangError && !(e instanceof NoAnswer) && e.reason === reason;
// Ends early on abort, and leaves no listener on a signal the caller keeps.
const sleep = (ms: number, signal?: AbortSignal) => pause(ms, undefined, signal ? { signal } : {}).catch(() => {});

export function newQuestion(to: string, kind: Kind, text: string, options: { mode?: Mode; waitMs?: number; thread?: string }): SavedQuestion {
  return {
    v: 1, id: crypto.randomUUID(), receipt: randomHex(24), made: Date.now(), to, kind, text,
    mode: options.mode ?? "answer", waitMs: options.waitMs ?? DEFAULT_WAIT_MS, ...options.thread !== undefined && { thread: options.thread },
  };
}

const unknown = (message: string): Outcome => ({ state: "unknown", message });

export class Question {
  readonly #saved: SavedQuestion;
  readonly #resolve: Resolve;
  // A question saved before it was sent may have been sent by the run that saved it.
  readonly #resumed: boolean;
  #last: SnapshotRead | undefined;
  // When waiting ends, on this machine's own clock: the earliest of the asker's waitMs from the send, or from made
  // once resumed, and each snapshot's leftMs, so a host can shorten the wait but never make it longer.
  #due: number | undefined;
  // Cancelled before it was ever written: only then may this side alone say nobody saw it.
  #ended: SnapshotRead | undefined;

  constructor(saved: SavedQuestion, resolve: Resolve, resumed = false) {
    this.#saved = saved;
    this.#resolve = resolve;
    this.#resumed = resumed;
    if (resumed) this.#due = performance.now() + saved.made + saved.waitMs - Date.now();
  }

  /** The UUID the receiver knows the question by. */
  get id(): string {
    return this.#saved.id;
  }

  /** Milliseconds since 1970, by the host's clock, after which it is never offered to a receiver. */
  get deadline(): number {
    return this.#last?.deadline ?? this.#saved.made + this.#saved.waitMs;
  }

  /** What resume() takes. It holds the receipt, which reads the answer and cancels: keep it readable by you only. */
  save(): SavedQuestion {
    this.#exported = true;
    return { ...this.#saved };
  }

  // A saved copy may be resumed and sent elsewhere, so once exported this side alone proves nothing.
  #exported = false;

  #mayBeRead = () => this.#saved.sent === true || this.#resumed || this.#exported;

  async #call(body: Body, options: { signal?: AbortSignal | undefined; timeoutMs?: number } = {}): Promise<SnapshotRead> {
    if (this.#ended) return this.#ended;
    const { route, address } = await this.#resolve.route(this.#saved.to);
    if (this.#ended) return this.#ended;
    const { id, receipt } = this.#saved;
    try {
      const request = { ...body, ...body.op === "send" && { to: address }, id, receipt };
      // Read as the line is written, after any pairing or reconnect, so a late write never makes the question younger,
      // and a send stopped before that, as while the person is asked to pair, is known to be unsent.
      if ("age" in body) Object.defineProperty(request, "age", { enumerable: true, get: () => {
        if (body.op === "send" && !this.#saved.sent) {
          this.#saved.sent = true;
          this.#due = Math.min(this.#due ?? Infinity, performance.now() + this.#saved.waitMs);
        }
        return Math.max(0, Date.now() - this.#saved.made);
      } });
      const result = await route.call(request, options);
      if (!isSnapshot(result)) throw fault(result);
      this.#last = result;
      // The time only gets shorter, so a host that keeps a message open past its deadline cannot keep wait() going.
      const due = performance.now() + (typeof result.leftMs === "number" ? result.leftMs : result.deadline - Date.now());
      this.#due = Math.min(this.#due ?? due, due);
      return result;
    } catch (e) {
      // "Nothing was sent" holds for this call only; the receiver may have read it from an earlier one.
      if (e instanceof NoAnswer && e.sent === "no" && e.why !== "stopped" && this.#mayBeRead()) {
        const said = this.#saved.sent ? "The question was sent before and may have been read." : "If the question was sent before, it may have been read.";
        // Still a NoAnswer, so wait() keeps the route's patience for a receiver that is only away.
        throw Object.assign(new NoAnswer("no"), { message: "The receiver is gone. " + said });
      }
      throw e;
    }
  }

  /** Sends and returns; wait() sends by itself. Sending again is safe: the same id returns what the host already has. */
  async send(options: { signal?: AbortSignal } = {}): Promise<SnapshotRead> {
    const { signal } = options;
    try {
      return await this.#write({ signal });
    } catch (e) {
      if (!(e instanceof NoAnswer) || e.sent === "no") throw e;
      return this.status(signal ? { signal } : {}).catch(() => {
        throw e;
      });
    }
  }

  #write(options: { signal?: AbortSignal | undefined; timeoutMs?: number }): Promise<SnapshotRead> {
    const { kind, text, mode, waitMs, thread, made } = this.#saved;
    return this.#call({ op: "send", kind, text, mode, waitMs, age: Math.max(0, Date.now() - made), ...thread !== undefined && { thread } }, options);
  }

  /** Asks the host how the question stands, without waiting for a change. */
  status(options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<SnapshotRead> {
    return this.#status(options);
  }

  #status(options: { after?: number; holdMs?: number; signal?: AbortSignal | undefined; timeoutMs?: number }): Promise<SnapshotRead> {
    const { after, holdMs, ...call } = options;
    return this.#call({ op: "status", holdMs: holdMs ?? 0, ...after !== undefined && { after } }, call);
  }

  /** Stops it if nobody claimed it yet; work a receiver started is not undone. */
  cancel(options: { timeoutMs?: number } = {}): Promise<SnapshotRead> {
    if (!this.#mayBeRead()) {
      this.#ended ??= { id: this.#saved.id, revision: 0, state: "ended", reason: "cancelled", shown: "no", deadline: this.deadline };
      this.#last = this.#ended;
      return Promise.resolve(this.#ended);
    }
    return this.#call({ op: "cancel", age: Math.max(0, Date.now() - this.#saved.made) }, options);
  }

  /** Sends if needed and waits: the outcome, or unknown a few seconds after the deadline. Aborting signal cancels. */
  async wait(options: { signal?: AbortSignal } = {}): Promise<Outcome> {
    const { signal } = options;
    let misses = 0;
    let asked = false;
    let goneSince: number | undefined;
    for (;;) {
      const done = this.#last && outcomeOf(this.#last);
      if (done) return done;
      // oxlint-disable-next-line no-await-in-loop -- giving up ends the loop
      if (signal?.aborted) return this.#giveUp();
      const left = Math.ceil(this.#due === undefined ? this.deadline - Date.now() : this.#due - performance.now()) + LATE_MS;
      // oxlint-disable-next-line no-await-in-loop -- the last step ends the loop
      if (left <= 0) return this.#late(asked);
      asked = true;
      try {
        // oxlint-disable-next-line no-await-in-loop -- each call waits for the change after the last one
        await this.#look(left, signal);
        misses = 0;
        goneSince = undefined;
      } catch (e) {
        if (signal?.aborted) continue;
        if (e instanceof NoAnswer && e.sent === "no") goneSince ??= Date.now();
        // oxlint-disable-next-line no-await-in-loop -- this step needs the one before it
        const end = await this.#miss(e, goneSince);
        if (end) return end;
        // oxlint-disable-next-line no-await-in-loop -- this step needs the one before it
        await sleep(Math.min(left, RETRY_MS[Math.min(misses++, RETRY_MS.length - 1)] ?? 5_000), signal);
      }
    }
  }

  // An outcome when nothing more can be learned, undefined to try again; a fault throws.
  async #miss(e: unknown, goneSince: number | undefined): Promise<Outcome | undefined> {
    // The host no longer knows it, or nobody is at the address any more.
    if (hostSays(e, "unavailable") && this.#mayBeRead()) return unknown(e instanceof Error ? e.message : "unavailable");
    if (!(e instanceof NoAnswer)) throw e;
    const patience = (await this.#resolve.route(this.#saved.to).catch(() => undefined))?.route.patienceMs ?? 0;
    return goneSince !== undefined && Date.now() - goneSince > patience ? unknown(e.message) : undefined;
  }

  // A look that brought nothing new and came back at once is followed by a pause, so such a host is not asked in a loop.
  async #look(left: number, signal?: AbortSignal) {
    const looked = performance.now();
    const seen = this.#last?.revision;
    await this.#step(left, signal);
    const soon = LOOK_MS - (performance.now() - looked);
    if (soon > 0 && this.#last && this.#last.revision === seen && !outcomeOf(this.#last)) await sleep(Math.min(left, soon), signal);
  }

  // A fresh question is sent; one that may be known is asked about first, and sent with its age only if the host never saw it.
  async #step(left: number, signal?: AbortSignal) {
    const call = { ...signal && { signal }, timeoutMs: left };
    const last = this.#last;
    if (last) return this.#status({ after: last.revision, holdMs: Math.min(HOLD_MS, left), ...call });
    if (!this.#mayBeRead()) return this.#write(call);
    try {
      return await this.status(call);
    } catch (e) {
      if (!hostSays(e, "unavailable")) throw e;
      return this.#write(call);
    }
  }

  // Past the deadline already when wait began, as for a question resumed late: the host may still know its end.
  async #late(asked: boolean): Promise<Outcome> {
    if (!this.#mayBeRead()) return { state: "ended", reason: "timeout", shown: "no" };
    const known = asked || this.#last ? undefined : await this.status({ timeoutMs: CANCEL_MS }).catch(() => undefined);
    const done = known && outcomeOf(known);
    if (done) return done;
    return unknown(this.#saved.sent ? "No answer by the deadline; the receiver may have read the question."
      : "No answer by the deadline; if the question was sent before, the receiver may have read it.");
  }

  async #giveUp(): Promise<Outcome> {
    try {
      await this.cancel({ timeoutMs: CANCEL_MS });
    } catch {
      return unknown("Cancelled, but the receiver did not confirm it; it may have read the question.");
    }
    return (this.#last && outcomeOf(this.#last)) ?? unknown("Cancelled, and the receiver had already started.");
  }
}

export function checkSaved(value: unknown): SavedQuestion {
  const bad = new ShipGangError("invalid", "this is not a saved question");
  if (!isRecord(value) || value.v !== 1) throw bad;
  const { id, receipt, made, to, kind, text, mode, waitMs, thread, sent } = value;
  const ok = typeof id === "string" && typeof receipt === "string" && typeof made === "number" && typeof to === "string"
    && (kind === "question" || kind === "notice") && typeof text === "string" && (mode === "answer" || mode === "work")
    && typeof waitMs === "number" && (thread === undefined || typeof thread === "string") && (sent === undefined || sent === true);
  if (!ok) throw bad;
  return { v: 1, id, receipt, made, to, kind, text, mode, waitMs, ...thread !== undefined && { thread }, ...sent && { sent } };
}
