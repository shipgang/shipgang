// Commit, then Nb, then Na, as in ZRTP (RFC 6189): a stranger in the middle must pick its Nb before it knows Na.
// Nb lives only in this process: one that could be made again would let a stranger collect finished exchanges and play back the one that fits.
import { commitOf, newNonce, shortCodeOf } from "../../sdk/src/invite.ts";

/** The inviter sends c with its pin, and Na once it has Nb; the invited machine answers Nb. */
export type Step = { to: string; c: string; pin?: string; nb?: string; na?: string };
export type Card = { code: string } | { check: "checking" | "failed" };
/** An open invitation in the relay's file. */
export type Given = { key: string; na: string; at: number };

export const CHECK_MS = 5000;
export const EXCHANGE_MS = 600_000;
// New c answered in that time, all keys together.
const NEW_MAX = 20;

// since: the start of the announcer's hold that made it.
type Out = { key: string; pin: string; na: string; since: number; nb?: string };
// heard: its last step. lost: Na came for a c this process never answered.
type In = { inviter: string; pin: string; at: number; heard: number; nb: string; code?: string; lost?: true };

export class ShortCodes {
  private readonly out = new Map<string, Out>();
  private readonly in = new Map<string, In>();
  private readonly over = new Map<string, number>();

  /** The relay's open invitations, each under ten minutes old; the steps of new ones, to send at once. An exchange goes only with its invitation.
   * since: when this announcer began to hold the port. An invitation given before may have had its first Nb in another process, which
   * a second would then replace, so it gets no digits; one not answered before since is dropped for the same reason. */
  invitations(me: string, pin: string, given: Given[], since: number): Step[] {
    const open = new Map(given.map(g => [commitOf(me, pin, g.key, g.na), g] as const));
    for (const [c, o] of this.out) if (!open.has(c) || (o.nb === undefined && o.since < since)) this.out.delete(c);
    const fresh: Step[] = [];
    for (const [c, g] of open) if (!this.out.has(c) && g.at >= since) { this.out.set(c, { key: g.key, pin, na: g.na, since }); fresh.push({ to: g.key, c, pin }); }
    return fresh;
  }

  /** The inviter's steps again, each round: nothing says the other got them. */
  round(now: number): Step[] {
    for (const [c, i] of this.in) if (now - i.at > EXCHANGE_MS) this.in.delete(c);
    for (const [k, at] of this.over) if (now - at > EXCHANGE_MS) this.over.delete(k);
    return [...this.out].map(([c, o]) => ({ to: o.key, c, pin: o.pin, ...o.nb && { na: o.na } }));
  }

  /** A step signed by from; the answer to send, if any. A step that arrives twice changes nothing. */
  hear(from: string, s: Step, me: string, now: number): Step | undefined {
    if (s.pin !== undefined) {
      let i = this.in.get(s.c);
      // c commits to its pin: another pin for it is not the same invitation.
      if (i && (i.inviter !== from || i.pin !== s.pin)) return undefined;
      if (!i) {
        if (this.in.size >= NEW_MAX) { this.over.set(from, now); return undefined; }
        i = { inviter: from, pin: s.pin, at: now, heard: now, nb: newNonce(), ...s.na !== undefined && { lost: true as const } };
        this.in.set(s.c, i);
      }
      i.heard = now;
      if (i.lost) return undefined;
      if (s.na !== undefined && !i.code && commitOf(from, i.pin, me, s.na) === s.c) i.code = shortCodeOf(from, i.pin, me, s.na, i.nb);
      return s.na !== undefined && i.code ? undefined : { to: from, c: s.c, nb: i.nb };
    }
    const o = this.out.get(s.c);
    // The first Nb for a c counts; another one starts nothing.
    if (s.nb === undefined || !o || o.key !== from || (o.nb !== undefined && o.nb !== s.nb)) return undefined;
    o.nb = s.nb;
    return { to: from, c: s.c, pin: o.pin, na: o.na };
  }

  /** The invited machine's card for an invitation from this key for the relay with this pin, first shown at since. Its digits are those of
   * the exchange heard last, and since then: an earlier invitation's would differ from what the inviter shows now. */
  invitedCard(inviter: string, pin: string, since: number, now: number): Card {
    let last: In | undefined;
    for (const i of this.in.values()) if (i.inviter === inviter && i.pin === pin && i.heard >= (last?.heard ?? since)) last = i;
    if ((this.over.get(inviter) ?? -Infinity) >= (last?.heard ?? since)) return { check: "failed" };
    return last?.code ? { code: last.code } : last?.lost || now - (last?.at ?? since) > CHECK_MS ? { check: "failed" } : { check: "checking" };
  }

  /** The inviter's card for the invitation it gave; one older than since, with no exchange here, gets no digits. */
  inviterCard(me: string, pin: string, g: Given, now: number, since: number): Card {
    const o = this.out.get(commitOf(me, pin, g.key, g.na));
    return o?.nb ? { code: shortCodeOf(me, pin, g.key, g.na, o.nb) } : !o && g.at < since || now - g.at > CHECK_MS ? { check: "failed" } : { check: "checking" };
  }
}
