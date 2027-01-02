// The machines that joined: their keys, names, and the join code and join file that let one in.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { ShipGangError } from "../../sdk/src/protocol.ts";
import { NearInvites, type Near } from "./near.ts";
import { asks, type Knock } from "./knock.ts";
import { JoinFile } from "./join-file.ts";
import { CODE_LENGTH, Invites, letters, shortCode, showCode, TEN_MINUTES, type Several, type Ticket } from "./invites.ts";
import { load, write } from "./store.ts";
import { Telling } from "./telling.ts";
import { GROUP_ENDED, machineName, REMOVED, same } from "./words.ts";

export type { Blocked, Near } from "./near.ts";

// file: joined by the join file. Without it, as in a relay.json from before it, by a code.
type Member = { id: string; hash: string; joined: number; seen?: number; file?: true };
/** code: the letters both screens show while it waits; an invited one's short code is its announcer's. */
type Pending = { pending: string; code?: string; fresh?: Knock };
export type RelayState = { admin: string; machines: Record<string, Member>; removed: string[]; port?: number; pin?: string; keyOff?: boolean;
  several?: Several; ask?: true; near?: Near[] };

const MINUTE = 60_000;
const NAME_MAX = 32;
const KEY = /^[\da-f]{64}$/;
const CLUSTER = /^[\w-]{32,200}$/;
// A machine that joined by the join file and made no request for a week, such as a build job's, leaves no name behind:
// its file joins it again. One a person joined with a code stays until a person removes it.
const SILENT_MS = 604_800_000;
// What says when a member was last seen is written at most this often: the week above needs no more.
const SEEN_WRITE_MS = 3_600_000;
const KEY_BYTES = 32;
// The relay machine's own join, as Host here makes it: it never waits for an Accept.
const HERE_MS = 60_000;
// Anyone on the network may ask: few at a time, and each for as long as a code stays open.
const KNOCKS_MAX = 20;

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const denied = (message: string) => new ShipGangError("denied", message);

export class Members {
  readonly state: RelayState;
  readonly invites: Invites;
  readonly near: NearInvites;
  // Several sessions of this machine may press Host here at once, each with a code of its own.
  private readonly here = new Map<string, number>();
  private readonly knocks = new Map<string, Knock>();
  // A stranger makes keys at will; what it cannot change at will is the address the relay sees.
  // key: the one that signed the refused ask, which may ask again from there.
  private readonly refusedFrom = new Map<string, { at: number; key?: string }>();
  private hashes: Map<string, string> | undefined;
  readonly telling = new Telling();
  // Dropped in memory, but not yet both written down and withdrawn: a second leave or remove finishes it.
  private readonly unsettled = new Map<string, Member>();
  private readonly path: string;
  readonly file: JoinFile;
  /** Where the person gets another code, which differs for a relay a session hosts. */
  readonly codeHint: string;
  /** This relay's, once its certificate is loaded: a key counts only in a join file with it. */
  pin: string | undefined;
  constructor(path: string, joinFile: string, codeHint: string) {
    this.codeHint = codeHint;
    this.path = path;
    this.state = load<RelayState>(path, () => ({ admin: randomBytes(KEY_BYTES).toString("base64url"), machines: {}, removed: [] }));
    this.file = new JoinFile(joinFile, () => this.pin, this.state, () => this.save());
    // A relay.json that plugin/contacts/relay/relay.mjs wrote has no removed list and no ids: delete both lines once no
    // machine still has one.
    this.state.removed ??= [];
    for (const m of Object.values(this.state.machines)) m.id ??= randomUUID();
    this.invites = new Invites(this.state, codeHint);
    this.near = new NearInvites(this.state, (change, undo) => this.commit(change, undo), join(dirname(path), "blocked.json"), () => this.pin, machineName);
  }
  /** Durable: a join the relay confirmed must outlive a crash. */
  save() { this.hashes = undefined; write(this.path, JSON.stringify(this.state), true); }
  /** A change the file did not take is undone, so memory never holds a member the next start forgets. */
  private commit(change: () => void, undo: () => void) {
    change();
    try { this.save(); } catch (error) { undo(); this.hashes = undefined; throw error; }
  }
  touch(m: Member, now: number) {
    const stale = now - (m.seen ?? 0) > SEEN_WRITE_MS;
    m.seen = now;
    if (stale) write(this.path, JSON.stringify(this.state), false);
  }
  /** For the sessions of this machine: they compare it with what answers on the port before they use it. */
  publish(port: number, pin: string) { Object.assign(this.state, { port, pin }); this.save(); }
  /** What to say to a key removed here, not merely unknown as after the relay lost its data: only then does the machine forget it by itself. */
  keyRemoved(key: string) {
    if (!key || !this.state.removed.includes(sha(key))) return undefined;
    return this.telling.heard(sha(key)) ? GROUP_ENDED : REMOVED;
  }
  /** The relay's own machine leaves: nobody gets in or waits any more. An asker's key stays out, or its next knock would ask anew.
   * The caller drops the machines named. */
  endFor(me: string, now: number) {
    const others = Object.keys(this.state.machines).filter(n => n !== me);
    const asks = [...this.knocks.keys()];
    this.knocks.clear();
    this.invites.end();
    this.state.near = this.state.near?.filter(n => n.state !== "open") ?? [];
    this.state.removed.push(...asks);
    this.save();
    this.telling.start([...asks, ...others.map(n => this.state.machines[n]!.hash)], now);
    return others;
  }
  // Every call looks its member up: a Map, not a walk of all machines.
  byKey(key: string): [string, Member] | undefined {
    this.hashes ??= new Map(Object.entries(this.state.machines).map(([n, m]) => [m.hash, n]));
    const name = key ? this.hashes.get(sha(key)) : undefined;
    return name === undefined ? undefined : [name, this.state.machines[name]!];
  }
  // machines is a plain object from JSON: a name such as constructor or __proto__ must not find what Object has.
  private machine(name: string) { return Object.hasOwn(this.state.machines, name) ? this.state.machines[name] : undefined; }
  nameOf(id: string) { return Object.entries(this.state.machines).find(([, m]) => m.id === id)?.[0]; }

  /** Saved only when it ends an open invite for several machines: a one-machine code lives in memory. */
  newOne() {
    const now = Date.now();
    const ends = !!this.invites.openSeveral(now);
    const one = this.invites.newOne(now);
    if (ends) this.save();
    return one;
  }
  newCode(): string {
    return "Join code: " + showCode(this.newOne().letters) + " (one use, " + Math.round(TEN_MINUTES / MINUTE) + " min)";
  }
  /** For the relay machine's own sessions, which hold its admin key. */
  hereCode() {
    const now = Date.now();
    for (const [l, until] of this.here) if (now > until) this.here.delete(l);
    const l = letters(CODE_LENGTH);
    this.here.set(l, now + HERE_MS);
    return showCode(l);
  }
  /** Saved with the setting the person chose; the state file holds both. */
  setAsk(on: boolean) { this.invites.setAsk(on); this.save(); }
  newSeveral() { const s = this.invites.newSeveral(Date.now()); this.save(); return s; }
  endInvite() { const kind = this.invites.end(); this.save(); return kind; }
  endSeveral() { const ended = this.invites.endSeveral(Date.now()); if (ended) this.save(); return ended; }
  /** Never another machine's name: a suffix, cut to fit. */
  freeName(raw: unknown) {
    const base = machineName(raw);
    if (!this.machine(base)) return base;
    for (let i = 2; ; i++) {
      const name = base.slice(0, NAME_MAX - String(i).length - 1).replace(/-+$/, "") + "-" + i;
      if (!this.machine(name)) return name;
    }
  }

  /** Synchronous, so twenty machines of one host name joining at once each get a name of their own. */
  join(d: Record<string, unknown>, now: number, from = ""): { member: string; known?: true } | Pending {
    if (typeof d.key !== "string" || !KEY.test(d.key)) throw new ShipGangError("invalid", "key must be 64 lowercase hex digits");
    const knock = d.knock === true && d.code === undefined && d.cluster === undefined;
    if (!knock && (d.code === undefined) === (d.cluster === undefined)) throw new ShipGangError("invalid", "give code or cluster");
    const key = d.key;
    const hash = sha(key);
    const known = this.byKey(key);
    if (known) return { member: known[0], known: true };
    const out = this.keyRemoved(key);
    if (out) throw denied(out);
    this.prune(now);
    // Signed for this relay's pin and this membership key: an answer a false card collected is worth nothing here.
    const signer = knock ? this.near.signer(d.near, hash) : undefined;
    const invited = signer && this.near.open(signer, now) ? signer : undefined;
    const was = this.knocks.get(hash);
    // Asking again while its person decides is the same ask, unless an invitation it now brings lets it in at once.
    if (was && knock) was.heard = now;
    if (was && knock && !(invited && !this.invites.ask)) return { pending: was.id, ...this.codeOf(was) };
    if (knock && (!invited || this.invites.ask)) return this.knock(hash, d.machine, now, from, undefined, invited, signer);
    let ticket: Ticket | undefined;
    if (invited) {
      // Its invitation names the key that signed this join, which is all a join needs.
    } else if (d.cluster !== undefined) {
      const cluster = this.file.cluster();
      if (!cluster || typeof d.cluster !== "string" || !CLUSTER.test(d.cluster) || !same(d.cluster, cluster)) throw denied("Not this relay's cluster key.");
    } else if (this.hereOf(d.code, now)) {
      this.here.delete(this.hereOf(d.code, now)!);
    } else {
      ticket = this.invites.check(d.code, hash, now, same);
      if (this.invites.ask) {
        // A code pasted by a machine that already asks goes with its ask, so Accept marks that invite used.
        const asked = was ? (was.invite = ticket, { pending: was.id, ...this.codeOf(was) }) : this.knock(hash, d.machine, now, from, ticket);
        this.invites.hold(ticket, hash);
        return asked;
      }
    }
    const member = this.freeName(d.machine);
    const m: Member = { id: randomUUID(), hash, joined: now, ...d.cluster !== undefined && { file: true as const } };
    this.knocks.delete(hash);
    const near = this.saved();
    this.commit(() => { this.state.machines[member] = m; if (ticket) this.invites.joined(ticket, member, now); if (invited) this.near.done(invited, "joined", member); },
      () => { delete this.state.machines[member]; if (ticket) this.invites.undoJoined(ticket); near(); });
    return { member };
  }

  // What an invitation changes, so a change the file did not take is undone.
  private saved() {
    const was = { near: this.state.near?.map(n => ({ ...n })), removed: [...this.state.removed] };
    return () => { this.state.removed = was.removed; if (was.near) this.state.near = was.near; else delete this.state.near; };
  }
  // The two announcers make and show the short code of an invitation; the relay has none to give.
  private codeOf(k: Knock) { return k.near ? {} : { code: shortCode(k.hash) }; }
  private hereOf(code: unknown, now: number) {
    const typed = String(code).toUpperCase().replace(/[^A-Z0-9]/g, "");
    return [...this.here].find(([l, until]) => now <= until && same(typed, l))?.[0];
  }
  private prune(now: number) {
    for (const [hash, k] of this.knocks) if (now > k.until) this.knocks.delete(hash);
    for (const [from, r] of this.refusedFrom) if (now - r.at > TEN_MINUTES) this.refusedFrom.delete(from);
  }
  private knock(hash: string, wished: unknown, now: number, from: string, invite?: Ticket, near?: string, key?: string): Pending {
    // A refused address may ask again only with an invite, an invitation its person gave, or the key it was refused with:
    // a new key each time must not bring a new card each time.
    const refused = from ? this.refusedFrom.get(from) : undefined;
    if (refused && !invite && !near && !(key && key === refused.key)) throw denied("The relay's person refused a machine at this address. Ask again later, or join with a code.");
    // One address, one card: a newer ask replaces the older, so one address cannot fill the places.
    if (from) for (const [h, k] of this.knocks) if (k.from === from) this.knocks.delete(h);
    if (this.knocks.size >= KNOCKS_MAX) throw new ShipGangError("busy", "Too many machines ask to join now. Try again in a few minutes.");
    const k: Knock = { id: randomUUID(), machine: machineName(wished), from, hash, at: now, until: this.invites.until(invite, now), ...!invite && { heard: now }, ...invite && { invite }, ...near && { near }, ...key && { key } };
    this.knocks.set(hash, k);
    return { pending: k.id, ...this.codeOf(k), fresh: k };
  }
  /** The invited machine said no: its ask, if one waits, goes with the invitation. */
  nearRefuse(near: unknown, now: number) {
    const n = this.near.refuse(near, now);
    if (n) for (const [h, k] of this.knocks) if (k.near === n.key) this.knocks.delete(h);
    return n?.machine;
  }
  /** The machine takes its ask back; an invite held for it is free again. */
  unask(key: string) {
    const k = this.knocks.get(sha(key));
    if (k?.invite) this.invites.release(k.invite);
    this.knocks.delete(sha(key));
    return k?.machine;
  }
  /** Who asks to join now, for the relay machine's own sessions. */
  asking(now: number) {
    return [...this.knocks.values()].filter(k => asks(k, now))
      .map(k => ({ id: k.id, machine: k.machine, from: k.from, at: k.at, ...this.codeOf(k), ...(k.invite || k.near) && { invite: true as const }, ...k.near && { near: k.near } }));
  }
  /** Yes: its next join is a member's. No: its key stays out as a removed one does. undefined: nobody asks with that id. */
  answer(id: string, yes: boolean, now: number): string | undefined {
    const k = [...this.knocks.values()].find(x => x.id === id && asks(x, now));
    if (!k) return undefined;
    this.knocks.delete(k.hash);
    // Removed while it waited: a yes to the old ask must not undo that.
    if (this.state.removed.includes(k.hash)) return undefined;
    const undo = this.saved();
    if (!yes) {
      if (k.invite) this.invites.refused(k.invite);
      if (k.from) this.refusedFrom.set(k.from, { at: now, ...k.key && { key: k.key } });
      this.commit(() => { this.state.removed.push(k.hash); if (k.near) this.near.done(k.near, "refused"); }, undo);
      if (k.key) this.near.block(k.key, k.machine, now);
      return k.machine;
    }
    // It may have joined with a code meanwhile: one key is one machine.
    const already = Object.entries(this.state.machines).find(([, m]) => m.hash === k.hash)?.[0];
    if (already) return already;
    const member = this.freeName(k.machine);
    const ticket = k.invite;
    this.commit(() => {
      this.state.machines[member] = { id: randomUUID(), hash: k.hash, joined: now, seen: k.heard ?? k.at };
      if (ticket) this.invites.joined(ticket, member, now);
      if (k.near) this.near.done(k.near, "joined", member);
    }, () => { delete this.state.machines[member]; if (ticket) this.invites.undoJoined(ticket); undo(); });
    return member;
  }

  rename(me: string, wished: unknown): { machine: string } {
    const name = machineName(wished);
    if (name === me) return { machine: me };
    if (this.machine(name)) throw new ShipGangError("conflict", name + " is taken.");
    const m = this.state.machines[me]!;
    const near = this.saved();
    this.commit(() => { this.state.machines[name] = m; delete this.state.machines[me]; this.near.moved(me, name); },
      () => { this.state.machines[me] = m; delete this.state.machines[name]; near(); });
    return { machine: name };
  }

  /** Left or removed: the key is refused at once, also when the file does not take it. undefined: no such machine now. */
  drop(name: string, removed: boolean): { member: Member; saved: boolean } | undefined {
    const member = this.machine(name) ?? this.unsettled.get(name);
    if (!member) return undefined;
    delete this.state.machines[name];
    this.near.moved(name);
    if (removed && !this.state.removed.includes(member.hash)) this.state.removed.push(member.hash);
    this.unsettled.set(name, member);
    try { this.save(); return { member, saved: true }; } catch { return { member, saved: false }; }
  }
  /** Joined now, or dropped but not settled yet. */
  has(name: string) { return !!this.machine(name) || this.unsettled.has(name); }
  settle(name: string) { this.unsettled.delete(name); }

  silent(now: number): string[] {
    return Object.entries(this.state.machines).filter(([, m]) => m.file && now - (m.seen ?? m.joined) > SILENT_MS).map(([n]) => n);
  }
}
