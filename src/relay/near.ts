// Invitations to machines heard nearby, and the machines this one's person refused, by their Ed25519 public keys.
import { ShipGangError } from "../../sdk/src/protocol.ts";
import { answeredBy, answerText, newNonce } from "../../sdk/src/invite.ts";
import { TEN_MINUTES } from "./invites.ts";
import { load, write } from "./store.ts";

/** A machine seen nearby that a person invited: only an Accept signed by its public key gets in. In the file, so this machine's announcer
 * reads it. na: the inviter's random number for the short code, which its announcer commits to first. by: the inviter's own public key,
 * which a refusal must name, so one collected by a false card in front of this relay is not this invitation's. */
export type Near = { key: string; machine: string; at: number; until: number; state: "open" | "refused" | "ended" | "joined"; na: string; by: string; as?: string };
/** blocked.json beside relay.json: machines nearby this machine's person refused, also read by its announcer and the plugin. */
export type Blocked = { key: string; machine: string; at: number };
type Commit = (change: () => void, undo: () => void) => void;

const KEY = /^[\da-f]{64}$/;
// The inviter sees how each ended; older ones go.
const NEAR_MAX = 16;
const BLOCKED_MAX = 64;

export class NearInvites {
  private readonly state: { near?: Near[] };
  private readonly commit: Commit;
  private readonly blockedPath: string;
  private readonly pin: () => string | undefined;
  private readonly name: (raw: unknown) => string;
  constructor(state: { near?: Near[] }, commit: Commit, blockedPath: string, pin: () => string | undefined, name: (raw: unknown) => string) {
    this.state = state;
    this.commit = commit;
    this.blockedPath = blockedPath;
    this.pin = pin;
    this.name = name;
  }
  /** The key that signed this join for this relay's pin and this membership key; a refused one is turned away here. */
  signer(near: unknown, hash: string) {
    const pin = this.pin();
    const key = pin ? answeredBy(near, answerText("join", pin, hash)) : undefined;
    if (key && this.blocked().some(b => b.key === key)) throw new ShipGangError("denied", "The relay's person refused this machine.");
    return key;
  }
  open(key: string, now: number) { return this.state.near?.find(n => n.key === key && n.state === "open" && now <= n.until); }
  /** Within a commit of the caller's, which undoes it with the rest. */
  done(key: string, state: Near["state"], as?: string) {
    const n = this.state.near?.find(x => x.key === key && x.state === "open");
    if (n) Object.assign(n, { state }, as && { as });
  }
  /** The member called name left, was removed, or is called to now: what its invitation became follows it. Within the caller's commit. */
  moved(name: string, to?: string) {
    const mine = (n: Near) => n.state === "joined" && n.as === name;
    if (this.state.near) this.state.near = this.state.near.flatMap(n => mine(n) ? to ? [{ ...n, as: to }] : [] : [n]);
  }
  /** The person invites the machine with this public key. */
  invite(key: unknown, machine: unknown, now: number, by: unknown): Near {
    if (typeof key !== "string" || !KEY.test(key) || typeof by !== "string" || !KEY.test(by)) throw new ShipGangError("invalid", "key and by must be 64 lowercase hex digits");
    const one: Near = { key, machine: this.name(machine), at: now, until: now + TEN_MINUTES, state: "open", na: newNonce(), by };
    this.change(() => { this.state.near = [one, ...(this.state.near ?? []).filter(n => n.key !== key)].slice(0, NEAR_MAX); });
    return one;
  }
  /** Taken back by the person who gave it: false when it is not open. */
  end(key: unknown, now: number) { return this.close(typeof key === "string" ? key : "", "ended", now); }
  /** Only the invited machine can say no: it signs its refusal for this relay. The key it refused, or undefined. */
  refuse(near: unknown, now: number) {
    const n = this.open(this.claimed(near), now);
    return n && this.answered(near, "refuse", n) && this.close(n.key, "refused", now) ? n : undefined;
  }
  /** The refused machine takes its no back, signed for this relay: it is a machine nearby again. */
  unrefuse(near: unknown) {
    const key = this.claimed(near);
    const n = this.state.near?.find(x => x.key === key && x.state === "refused");
    if (!n || !this.answered(near, "unrefuse", n)) return undefined;
    this.change(() => { this.state.near = this.state.near!.filter(x => x !== n); });
    return n.machine;
  }
  blocked(): Blocked[] {
    const list = load<unknown>(this.blockedPath, () => []);
    return Array.isArray(list) ? list.filter((b): b is Blocked => typeof b?.key === "string" && KEY.test(b.key)) : [];
  }
  block(key: string, machine: string, now: number) {
    write(this.blockedPath, JSON.stringify([...this.blocked().filter(b => b.key !== key), { key, machine, at: now }].slice(-BLOCKED_MAX)), false);
  }
  private claimed(near: unknown) { const key = (near as { key?: unknown } | null)?.key; return typeof key === "string" ? key : ""; }
  private answered(near: unknown, what: "refuse" | "unrefuse", n: Near) {
    const pin = this.pin();
    return !!pin && answeredBy(near, answerText(what, pin, n.by)) === n.key;
  }
  private close(key: string, state: Near["state"], now: number) {
    if (!this.open(key, now)) return false;
    this.change(() => this.done(key, state));
    return true;
  }
  private change(change: () => void) {
    const was = this.state.near?.map(n => ({ ...n }));
    this.commit(change, () => { if (was) this.state.near = was; else delete this.state.near; });
  }
}
