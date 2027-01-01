// The machines that joined: their keys, names, and the join code and join file that let one in.
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, lstatSync, readFileSync, rmSync, statSync } from "node:fs";
import { ShipGangError } from "../../sdk/src/protocol.ts";
import { load, write } from "./store.ts";

// file: joined by the join file. Without it, as in a relay.json from before it, by a code.
type Member = { id: string; hash: string; joined: number; seen?: number; file?: true };
export type RelayState = { admin: string; machines: Record<string, Member>; removed: string[]; port?: number; pin?: string; keyOff?: boolean };

const TEN_MINUTES = 600_000;
const MINUTE = 60_000;
// No look-alikes (0 O 1 I L).
const CODE_LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LENGTH = 10;
const NAME_MAX = 32;
const KEY = /^[\da-f]{64}$/;
const CLUSTER = /^[\w-]{32,200}$/;
// A machine that joined by the join file and made no request for a week, such as a build job's, leaves no name behind:
// its file joins it again. One a person joined with a code stays until a person removes it.
const SILENT_MS = 604_800_000;
// What says when a member was last seen is written at most this often: the week above needs no more.
const SEEN_WRITE_MS = 3_600_000;
const KEY_BYTES = 32;
// Beside the code's entropy, a limit on guesses: after this many wrong ones the open code closes.
const WRONG_MAX = 1000;

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
export function same(a: unknown, b: unknown) {
  const [x, y] = [Buffer.from(String(a)), Buffer.from(String(b))];
  return x.length === y.length && timingSafeEqual(x, y);
}
const OTHERS = 0o077;
const denied = (message: string) => new ShipGangError("denied", message);
const existsOf = (path: string) => { try { lstatSync(path); return true; } catch { return false; } };
const isLoopback = (address: string) => /^(?:127\.0\.0\.1|\[::1\]):\d+$/.test(address);

// Accents go first, so "Máy Của Tôi" is may-cua-toi rather than m-y-c-a-t-i.
const machineName = (raw: unknown) => String(raw ?? "").normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/g, "d").toLowerCase()
  .replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, NAME_MAX) || "machine";
export const showCode = (letters: string) => letters.slice(0, CODE_LENGTH / 2) + "-" + letters.slice(CODE_LENGTH / 2);

export class Members {
  readonly state: RelayState;
  code: { letters: string; until: number; wrong: number } | undefined;
  private hashes: Map<string, string> | undefined;
  // Dropped in memory, but not yet both written down and withdrawn: a second leave or remove finishes it.
  private readonly unsettled = new Map<string, Member>();
  private readonly path: string;
  readonly joinFile: string;
  /** Where the person gets another code, which differs for a relay a session hosts. */
  readonly codeHint: string;
  /** This relay's, once its certificate is loaded: a key counts only in a join file with it. */
  pin: string | undefined;
  constructor(path: string, joinFile: string, codeHint: string) {
    this.codeHint = codeHint;
    this.path = path;
    this.joinFile = joinFile;
    this.state = load<RelayState>(path, () => ({ admin: randomBytes(KEY_BYTES).toString("base64url"), machines: {}, removed: [] }));
    // A relay.json that plugin/contacts/relay/relay.mjs wrote has no removed list and no ids: delete both lines once no
    // machine still has one.
    this.state.removed ??= [];
    for (const m of Object.values(this.state.machines)) m.id ??= randomUUID();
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
  // Every call looks its member up: a Map, not a walk of all machines.
  byKey(key: string): [string, Member] | undefined {
    this.hashes ??= new Map(Object.entries(this.state.machines).map(([n, m]) => [m.hash, n]));
    const name = key ? this.hashes.get(sha(key)) : undefined;
    return name === undefined ? undefined : [name, this.state.machines[name]!];
  }
  // machines is a plain object from JSON: a name such as constructor or __proto__ must not find what Object has.
  private machine(name: string) { return Object.hasOwn(this.state.machines, name) ? this.state.machines[name] : undefined; }
  nameOf(id: string) { return Object.entries(this.state.machines).find(([, m]) => m.id === id)?.[0]; }

  newCode(): string {
    const letters = Array.from({ length: CODE_LENGTH }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join("");
    this.code = { letters, until: Date.now() + TEN_MINUTES, wrong: 0 };
    return "Join code: " + showCode(letters) + " (one use, " + Math.round(TEN_MINUTES / MINUTE) + " min)";
  }
  /** Read at each join, so a new key or none counts at once. */
  cluster(): string | undefined {
    const parts = this.joinParts();
    return parts && parts[2] === this.pin ? parts[1] : undefined;
  }
  private joinParts(): string[] | undefined {
    let parts: string[];
    try { parts = readFileSync(this.joinFile, "utf8").trim().split(/\s+/); } catch { return undefined; }
    return parts.length >= 3 && CLUSTER.test(parts[1]!) ? parts : undefined;
  }
  private linked() {
    try { return lstatSync(this.joinFile).isSymbolicLink(); } catch { return false; }
  }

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
  join(d: Record<string, unknown>, now: number): { member: string; known?: true } {
    if (typeof d.key !== "string" || !KEY.test(d.key)) throw new ShipGangError("invalid", "key must be 64 lowercase hex digits");
    if ((d.code === undefined) === (d.cluster === undefined)) throw new ShipGangError("invalid", "give code or cluster");
    const key = d.key;
    const known = this.byKey(key);
    if (known) return { member: known[0], known: true };
    if (this.state.removed.includes(sha(key))) throw denied("This machine was removed from the relay.");
    if (d.cluster !== undefined) {
      const cluster = this.cluster();
      if (!cluster || typeof d.cluster !== "string" || !CLUSTER.test(d.cluster) || !same(d.cluster, cluster)) throw denied("Not this relay's cluster key.");
    } else {
      if (!this.code || now > this.code.until) throw denied("No join code is open. " + this.codeHint);
      if (typeof d.code !== "string" || !same(d.code.toUpperCase().replace(/[^A-Z0-9]/g, ""), this.code.letters)) {
        if (++this.code.wrong >= WRONG_MAX) this.code = undefined;
        throw denied("Wrong code.");
      }
    }
    const member = this.freeName(d.machine);
    const code = this.code;
    const m: Member = { id: randomUUID(), hash: sha(key), joined: now, ...d.cluster !== undefined && { file: true as const } };
    this.commit(() => { this.state.machines[member] = m; if (d.cluster === undefined) this.code = undefined; },
      () => { delete this.state.machines[member]; this.code = code; });
    return { member };
  }

  rename(me: string, wished: unknown): { machine: string } {
    const name = machineName(wished);
    if (name === me) return { machine: me };
    if (this.machine(name)) throw new ShipGangError("conflict", name + " is taken.");
    const m = this.state.machines[me]!;
    this.commit(() => { this.state.machines[name] = m; delete this.state.machines[me]; }, () => { this.state.machines[me] = m; delete this.state.machines[name]; });
    return { machine: name };
  }

  /** Left or removed: the key is refused at once, also when the file does not take it. undefined: no such machine now. */
  drop(name: string, removed: boolean): { member: Member; saved: boolean } | undefined {
    const member = this.machine(name) ?? this.unsettled.get(name);
    if (!member) return undefined;
    delete this.state.machines[name];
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

  /** Stays off across restarts. */
  keyOff() { rmSync(this.joinFile, { force: true }); this.state.keyOff = true; this.save(); }
  /** Written as the person asks; renew: with a new key, so the old one no longer joins. Else why it was left as it is. */
  ensureKeyFile(line: (cluster: string) => string, renew: boolean): string | undefined {
    // Writing through a link would replace the link and leave its target old.
    if (this.linked()) return this.joinFile + " is a link, so the relay leaves it as it is. Put a file of its own there to change it.";
    const cluster = (!renew && this.cluster()) || randomBytes(KEY_BYTES).toString("base64url");
    write(this.joinFile, line(cluster) + "\n", true);
    if (this.state.keyOff) { delete this.state.keyOff; this.save(); }
  }
  /** At a start, as k3s writes its token: made when missing, and moved to this start's address when it is this relay's
   * own, but never to this machine's own over another. Else why it was left as it is. */
  startKeyFile(line: (cluster: string) => string, loopback: boolean): string | undefined {
    if (!existsOf(this.joinFile)) return this.ensureKeyFile(line, false);
    if (this.linked()) return this.joinFile + " is a link, so the relay leaves it as it is.";
    const parts = this.joinParts();
    if (!parts) return this.joinFile + " is not a join line, so the relay leaves it as it is.";
    if (parts[2] !== this.pin) return this.joinFile + " is for another relay, so the relay leaves it as it is: key writes this relay's there.";
    const next = line(parts[1]!);
    // Started by hand while offline: this machine's own address would hide the one the others reach it at.
    if (next !== parts.join(" ") && !(loopback && !isLoopback(parts[0]!))) write(this.joinFile, next + "\n", true);
    // Kept as it is, it is still closed to others, as a start that writes it leaves it.
    else if (statSync(this.joinFile).mode & OTHERS) chmodSync(this.joinFile, 0o600);
  }
}
