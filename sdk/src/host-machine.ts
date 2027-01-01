import {
  FIELDS, ShipGangError,
  type Cancel, type Claim, type ClaimHeld, type Close, type Contact, type Finish, type Limits, type Receive, type Send, type Snapshot, type Status,
} from "./protocol.ts";
import type { Caller, Clock, HostOptions, MessageRecord, ReceiveResult, Store } from "./host-types.ts";
import { accept, answered, forgettable, bump, deliver, end, expire, fingerprint, Records, released, reply, snapshot, told, tombstone } from "./host-records.ts";
import { Receivers, type Instance } from "./host-receivers.ts";
import { Waiters } from "./host-wait.ts";

const SWEEP_MS = 60_000;
const BATCH_BYTES = 512 * 1024;
const LONGEST_TIMER_MS = 3_600_000;

const fail = (reason: string, message: string) => new ShipGangError(reason, message);
const OPEN_MAX = 1_000;
const KEPT_MAX = 20_000;

interface MachineOptions {
  limits: Limits;
  abilities: ReadonlySet<string>;
  clock: Clock;
  store: Store | undefined;
  epoch: string;
  records: MessageRecord[];
  closeSilentMs: number | undefined;
  present: HostOptions["present"];
}

// Every change goes through one queue and is stored before anyone sees it, so a claim and a cancel of the
// same message cannot both win, and an answer the host gave is never lost by a crash.
export class Machine {
  readonly #o: MachineOptions;
  readonly #records = new Records();
  #firstDeadline = Infinity;
  readonly #receivers: Receivers;
  readonly #waiters: Waiters;
  #queue: Promise<unknown> = Promise.resolve();
  #stopped = false;
  #deadlineTimer = () => {};
  #sweepTimer = () => {};
  readonly #started: number;
  #lastSweep: number;
  #marks = new Map<string, string>();

  constructor(options: MachineOptions) {
    this.#o = options;
    this.#receivers = new Receivers(options.epoch);
    this.#waiters = new Waiters(options.clock);
    for (const r of options.records) this.#put(r);
    this.#started = options.clock.now();
    this.#lastSweep = this.#started;
    this.#armSweep();
    this.#armDeadline();
  }

  #now = () => this.#o.clock.now();

  #put(r: MessageRecord) {
    const before = this.#records.put(r);
    // A released message is new again to every receiver, so one that saw it while it was claimed is woken for it.
    if (before?.claim && !r.claim) this.#receivers.drop(r.id);
    if (r.claim) this.#receivers.keep(r.claim.offer, r.id, r.claim.member, r.claim.instance);
    // The other offers stay while it is open, so a late claim of one hears taken.
    if (r.state !== "open") this.#receivers.drop(r.id, r.claim?.offer);
    return before;
  }

  #serial<T>(work: () => Promise<T> | T): Promise<T> {
    const settled = async () => {
      await this.#settle();
      return work();
    };
    const run = this.#queue.then(settled, settled);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #commit(ends: MessageRecord[], drop: string[] = []) {
    if (ends.length === 0 && drop.length === 0) return;
    const put = [...ends, ...told(ends, id => this.#records.get(id), this.#now(), this.#o.limits.waitMs)];
    await this.#o.store?.save({ put, drop });
    const touched: string[] = [];
    const touch = (r: MessageRecord | undefined) => r && touched.push(r.id, r.to, ...r.claim ? [r.claim.token] : []);
    for (const r of put) {
      touch(this.#put(r));
      touch(r);
    }
    for (const id of drop) {
      touch(this.#records.drop(id));
      this.#receivers.drop(id);
    }
    this.#armDeadline();
    this.#waiters.wake(touched);
  }

  // Ends what is past its deadline before any read, so nobody acts on a deadline the timer has not reached yet.
  async #settle() {
    const now = this.#now();
    if (now < this.#firstDeadline) return;
    const due: MessageRecord[] = [];
    for (const r of this.#records.open()) if (now >= r.deadline) due.push(expire(r, now));
    await this.#commit(due);
  }

  #check(r: MessageRecord, receipt: string) {
    if (r.receipt !== receipt) throw fail("denied", "the receipt does not match");
  }

  // The sender who floods is the one who stops: what waits is bounded, and what is kept only so the file stays small.
  #room(caller: Caller, opens: boolean) {
    if (opens && this.#records.opened(caller.from) >= OPEN_MAX) {
      throw fail("busy", "this sender has " + OPEN_MAX + " open messages here; send again once one has ended");
    }
    if (this.#records.kept(caller.from) >= KEPT_MAX) {
      throw fail("busy", "this sender keeps " + KEPT_MAX + " messages here, ended ones included; they are forgotten " + this.#o.limits.keepMs / 3_600_000 + " h after they end");
    }
  }

  #tooOld(age: number) {
    if (age > this.#o.limits.keepMs / 2) throw fail("unavailable", "no record of that id, and it is too old to start now");
  }

  contacts(caller: Caller): Contact[] {
    const listed = this.#receivers.listed();
    if (this.#o.present) return this.#o.present(caller, listed);
    return listed.map(({ address, name, scope, abilities }) => ({ address, name, scope, abilities }));
  }

  send(caller: Caller, request: Send & { requires: string[] }): Promise<Snapshot> {
    return this.#serial(async () => {
      const print = await fingerprint(request, request.requires);
      const known = this.#records.get(request.id);
      if (known) {
        if (known.from !== caller.from || known.receipt !== request.receipt) throw fail("conflict", "this id was used before");
        if (known.fingerprint !== undefined && known.fingerprint !== print) throw fail("conflict", "this id was used before with other content");
        return this.#read(known);
      }
      this.#room(caller, true);
      this.#tooOld(request.age);
      const target = this.#admit(caller, request);
      const r: MessageRecord = { ...accept(caller, request, request.requires, print, this.#now()), ...target };
      await this.#commit([r]);
      return snapshot(r, this.#now());
    });
  }

  #admit(caller: Caller, request: Send & { requires: string[] }) {
    const target = this.#receivers.resolve(request.to);
    if (!target) throw fail("unavailable", "nobody is at that address");
    const needed = this.#needs(request.mode, request.requires);
    if (!target.instances.some(i => needed.every(name => i.abilities.has(name)))) {
      throw fail("unsupported", "no one receiver supports all of " + needed.join(", "));
    }
    const toName = target.instances[0]?.callerName;
    const receiver = { member: target.member, ...target.scope === "one" && { direct: true } };
    if (request.inbox === undefined) return receiver;
    if (!this.#o.abilities.has("inbox")) throw fail("unsupported", "this host has no inbox");
    const inbox = this.#receivers.resolve(request.inbox);
    if (inbox?.member !== caller.from) throw fail("invalid", "inbox must be an address of your own");
    return { ...receiver, ...toName !== undefined && { toName }, ...inbox.scope === "one" && { directInbox: true } };
  }

  #needs(mode: string, requires: readonly string[]): string[] {
    const names = requires.filter(name => !FIELDS.has(name) && !this.#o.abilities.has(name));
    return mode === "work" ? [...new Set([...names, "work"])] : names;
  }

  // Only sender-facing snapshots start the answer retention clock.
  async #read(r: MessageRecord) {
    if (r.answer !== undefined && r.read === undefined) await this.#commit([{ ...r, read: this.#now() }]);
    return snapshot(r, this.#now());
  }

  status(request: Status, signal?: AbortSignal): Promise<Snapshot> {
    return this.#waiters.hold([request.id], request.holdMs, signal, () => this.#serial(async () => {
      const r = this.#records.get(request.id);
      if (!r) throw fail("unavailable", "no record of that id");
      this.#check(r, request.receipt);
      const done = request.after === undefined || r.revision > request.after || r.state !== "open";
      return { done, value: await this.#read(r) };
    }));
  }

  cancel(caller: Caller, request: Cancel): Promise<Snapshot> {
    return this.#serial(async () => {
      const known = this.#records.get(request.id);
      if (!known) {
        this.#room(caller, false);
        this.#tooOld(request.age);
        const kept = tombstone(caller, request, this.#now());
        await this.#commit([kept]);
        return snapshot(kept, this.#now());
      }
      this.#check(known, request.receipt);
      if (known.state !== "open") return this.#read(known);
      const r = end(known.claim ? known : released(known), "cancelled", this.#now());
      await this.#commit([r]);
      return snapshot(r, this.#now());
    });
  }

  async receive(caller: Caller, request: Receive, signal?: AbortSignal): Promise<ReceiveResult> {
    let instance = await this.#receivers.register(caller, request, this.#now());
    const keys = [instance.address, ...instance.groupAddress === undefined ? [] : [instance.groupAddress], ...request.claims];
    const result = await this.#waiters.hold(keys, request.holdMs, signal, () => this.#serial(async () => {
      instance = this.#receivers.get(caller.from, request.instance) ?? instance;
      const ended = request.claims.filter(token => this.#records.byClaim(token)?.state !== "open");
      const value: ReceiveResult = { address: instance.address, messages: [], ended, ...instance.groupAddress !== undefined && { groupAddress: instance.groupAddress } };
      const fresh = this.#fill(instance, value);
      return { done: ended.length > 0 || fresh, value };
    }));
    this.#receivers.sent(result.messages);
    instance.seen = this.#now();
    return result;
  }

  #fill(instance: Instance, result: ReceiveResult): boolean {
    const open: { record: MessageRecord; offer: string | undefined; round: number }[] = [];
    for (const address of [instance.address, instance.groupAddress]) {
      for (const id of address === undefined ? [] : this.#records.waiting(address)) {
        const r = this.#records.get(id);
        if (r && this.#needs(r.mode, r.requires).every(name => instance.abilities.has(name))) {
          const offer = this.#receivers.offerFor(id, instance);
          open.push({ record: r, offer, round: offer ? this.#receivers.offer(offer)!.round : 0 });
        }
      }
    }
    const ordered = open.toSorted((a, b) => a.round - b.round || a.record.accepted - b.record.accepted);
    let bytes = Buffer.byteLength(JSON.stringify(result));
    let fresh = false;
    for (const { record, offer } of ordered) {
      const message = deliver(record, offer ?? crypto.randomUUID(), this.#now());
      bytes += Buffer.byteLength(JSON.stringify(message)) + (result.messages.length ? 1 : 0);
      if (result.messages.length && bytes > BATCH_BYTES) break;
      // Only an offer that fits counts as seen; the next call must wake for the rest.
      if (!offer) {
        this.#receivers.keep(message.offer, record.id, instance.member, instance.instance);
        fresh = true;
      }
      result.messages.push(message);
    }
    return fresh;
  }

  claim(caller: Caller, request: Claim): Promise<ClaimHeld> {
    return this.#serial(async () => {
      const offer = this.#receivers.offer(request.offer);
      if (!offer) throw fail("unavailable", "no such offer");
      if (offer.member !== caller.from) throw fail("denied", "this offer was made to another receiver");
      const r = this.#records.get(offer.id);
      if (r?.claim) {
        if (r.claim.offer === request.offer) return { claim: r.claim.token };
        throw fail("taken", "another receiver has claimed it");
      }
      if (r?.state !== "open" || !this.#receivers.get(offer.member, offer.instance)) throw fail("unavailable", "it can no longer be claimed");
      const token = crypto.randomUUID();
      await this.#commit([bump(r, { shown: "unknown", claim: { token, offer: request.offer, instance: offer.instance, member: offer.member, name: caller.name } })]);
      return { claim: token };
    });
  }

  #claimed(caller: Caller, token: string): MessageRecord {
    const r = this.#records.byClaim(token);
    if (!r?.claim) throw fail("unavailable", "no such claim");
    if (r.claim.member !== caller.from) throw fail("denied", "this claim belongs to another receiver");
    return r;
  }

  shown(caller: Caller, request: ClaimHeld): Promise<Snapshot> {
    return this.#serial(async () => {
      const r = this.#claimed(caller, request.claim);
      if (r.state !== "open" || r.shown === "yes") return snapshot(r, this.#now());
      const seen = r.kind === "question" ? bump(r, { shown: "yes" }) : end(r, "delivered", this.#now(), "yes");
      await this.#commit([seen]);
      return snapshot(seen, this.#now());
    });
  }

  release(caller: Caller, request: ClaimHeld): Promise<Snapshot> {
    return this.#serial(async () => {
      const r = this.#claimed(caller, request.claim);
      if (r.state !== "open") return snapshot(r, this.#now());
      if (r.shown === "yes") throw fail("invalid", "a message that was shown cannot be released");
      const back = released(r);
      await this.#commit([back]);
      return snapshot(back, this.#now());
    });
  }

  finish(caller: Caller, request: Finish): Promise<Snapshot> {
    return this.#serial(async () => {
      const r = this.#claimed(caller, request.claim);
      if (r.state !== "open") return snapshot(r, this.#now());
      const now = this.#now();
      if (request.outcome !== "answered") {
        const shown = request.outcome === "unanswered" || r.shown === "yes" ? r.shown : "no";
        const over = end(r, request.outcome, now, shown);
        await this.#commit([over]);
        return snapshot(over, this.#now());
      }
      if (r.kind !== "question" || request.text === undefined) throw fail("invalid", "only a question can be answered, with text");
      const done = r.inbox === undefined ? answered(r, now, request.text) : answered(r, now);
      await this.#commit(r.inbox === undefined ? [done] : [done, reply(r, caller, request.text, now, this.#o.limits.waitMs)]);
      return snapshot(done, this.#now());
    });
  }

  close(caller: Caller, request: Close): Promise<void> {
    return this.#serial(async () => {
      const live = this.#receivers.get(caller.from, request.instance);
      // After a restart the receiver may close before its first receive.
      const address = live?.address ?? await this.#receivers.addressOf(caller.from, request.instance);
      const now = this.#now();
      const changed: MessageRecord[] = [];
      for (const r of this.#records.open()) {
        const mine = r.claim ? r.claim.member === caller.from && r.claim.instance === request.instance : r.to === address;
        if (mine) changed.push(end(r, "gone", now));
      }
      await this.#commit(changed);
      if (live) this.#receivers.remove(live);
    });
  }

  withdraw(from: string): Promise<void> {
    return this.#serial(async () => {
      const now = this.#now();
      const changed: MessageRecord[] = [];
      for (const r of this.#records.open()) {
        if (r.from === from && r.kind === "question") changed.push(end(r, "cancelled", now));
        else if ((r.claim?.member ?? r.member) === from) changed.push(end(r, "gone", now));
      }
      await this.#commit(changed);
      for (const i of this.#receivers.all()) if (i.member === from) this.#receivers.remove(i);
    });
  }

  #silent(now: number, ms: number, put: MessageRecord[]) {
    const live = this.#receivers.all();
    const seen = new Map(live.map(i => [i.address, i.seen]));
    for (const r of this.#records.open()) {
      const last = r.claim ? this.#receivers.get(r.claim.member, r.claim.instance)?.seen : seen.get(r.to);
      if (last === undefined && !r.claim && !r.direct) continue;
      // A receiver missing after restart gets the full silence interval to return.
      if ((last ?? Math.max(this.#started, r.accepted)) + ms <= now) put.push(end(r, "gone", now));
    }
    return live.filter(i => i.seen + ms <= now);
  }

  #armDeadline() {
    this.#deadlineTimer();
    if (this.#stopped) return;
    let first = Infinity;
    for (const r of this.#records.open()) first = Math.min(first, r.deadline);
    this.#firstDeadline = first;
    if (first === Infinity) return;
    const wait = Math.min(Math.max(0, first - this.#now()), LONGEST_TIMER_MS);
    this.#deadlineTimer = this.#o.clock.timer(wait, () => void this.#serial(() => this.#armDeadline()));
  }

  // A store that fails under the sweep fails the next request too, which reports it; the sweep tries again in a minute.
  #armSweep() {
    if (this.#stopped) return;
    this.#sweepTimer = this.#o.clock.timer(SWEEP_MS, () => void this.#serial(() => this.#sweep()).catch(() => undefined).finally(() => this.#armSweep()));
  }

  // Forgets only what two sweeps a minute of running time apart both found over: after a sleep the clock has
  // jumped, and the requests already waiting must get their answer before anything they could ask for is gone.
  async #sweep() {
    const now = this.#now();
    const steady = now - this.#lastSweep >= SWEEP_MS / 2 && now - this.#lastSweep <= SWEEP_MS * 2;
    this.#lastSweep = now;
    const marks = new Map<string, string>();
    const put: MessageRecord[] = [];
    const drop: string[] = [];
    for (const r of this.#records.all()) {
      const over = forgettable(r, now, this.#o.limits.keepMs);
      if (over === undefined) continue;
      if (!steady || this.#marks.get(r.id) !== over) marks.set(r.id, over);
      else if (over === "record") drop.push(r.id);
      else put.push(bump(r, {}, "answer"));
    }
    this.#marks = marks;
    const silent = this.#o.closeSilentMs;
    const idle = steady && silent !== undefined ? this.#silent(now, silent, put) : [];
    await this.#commit(put, drop);
    for (const i of idle) this.#receivers.remove(i);
  }

  stop() {
    this.#stopped = true;
    this.#deadlineTimer();
    this.#sweepTimer();
    this.#waiters.stop();
  }
}
