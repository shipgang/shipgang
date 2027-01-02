// What lets a machine in with a code: an invite for one machine for ten minutes, or one for several machines that lasts a day
// and has a key of its own, never the join file's.
import { randomInt } from "node:crypto";
import { ShipGangError } from "../../sdk/src/protocol.ts";

export const TEN_MINUTES = 600_000;
const DAY = 86_400_000;
// No look-alikes (0 O 1 I L).
const CODE_LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CODE_LENGTH = 10;
// Lives a day and lets in any number of machines, so it gets more than a one-use code's entropy.
const SEVERAL_LENGTH = 20;
// Beside the code's entropy, a limit on guesses: after this many wrong ones the open code closes.
const WRONG_MAX = 1000;
const JOINED_MAX = 50;
// Older one-machine invites a person may still paste, so a used one still says which machine it let in.
const PAST_MAX = 8;

export type Kind = "one" | "several";
export type Let = { machine: string; at: number };
/** Kept in the relay's file: it outlives a restart for as long as it lasts. */
export type Several = { letters: string; until: number; joined: Let[]; ended?: true };
/** held: the key hash of the machine that asked first while the person wants to be asked; the code waits for it alone. */
type One = { letters: string; until: number; wrong: number; held?: string; joined?: Let; ended?: true };
/** The invite a code is, kept as it is: an ask answered later lands on the invite it came with, not on a newer one. */
export type Ticket = One | Several;
export type InviteInfo = { kind: Kind; state: "open" | "used" | "expired" | "ended"; until: number; ask: boolean; joined: Let[] };

const isOne = (t: Ticket): t is One => "wrong" in t;
const denied = (message: string) => new ShipGangError("denied", message);
export const letters = (n: number) => Array.from({ length: n }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join("");
const plain = (code: unknown) => typeof code === "string" ? code.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
export const showCode = (l: string) => l.length === CODE_LENGTH ? l.slice(0, CODE_LENGTH / 2) + "-" + l.slice(CODE_LENGTH / 2) : l;
/** The same six digits on both screens while a machine waits for Accept, from the key it asks with. */
const SHORT_DIGITS = 6;
const SHORT_OF = 1_000_000;
const SHORT_HEX = 8;
export const shortCode = (hash: string) => String(Number.parseInt(hash.slice(0, SHORT_HEX), 16) % SHORT_OF).padStart(SHORT_DIGITS, "0").replace(/^(\d{3})/, "$1 ");
const open = (o: One, now: number) => !o.joined && !o.ended && now <= o.until;
const fresh = (now: number): One => ({ letters: letters(CODE_LENGTH), until: now + TEN_MINUTES, wrong: 0 });

export class Invites {
  /** The one-machine invite of the card. */
  one: One | undefined;
  private past: One[] = [];
  /** What the card shows: the invite made last. */
  private latest: Kind | undefined;
  private readonly state: { several?: Several; ask?: true };
  private readonly hint: string;
  constructor(state: { several?: Several; ask?: true }, hint: string) {
    this.state = state;
    this.hint = hint;
  }

  get ask() { return this.state.ask === true; }
  /** The caller saves the state. */
  setAsk(on: boolean) { if (on) this.state.ask = true; else delete this.state.ask; }

  /** One way in at a time: making one ends the other, so a day-long line never stays open out of sight. The caller saves the state. */
  newOne(now: number) {
    if (this.one) this.past = [this.one, ...this.past].slice(0, PAST_MAX);
    if (this.state.several) this.state.several.ended = true;
    this.one = fresh(now);
    this.latest = "one";
    return this.one;
  }
  /** The caller saves the state. */
  newSeveral(now: number) {
    if (this.one) this.one.ended = true;
    this.state.several = { letters: letters(SEVERAL_LENGTH), until: now + DAY, joined: [] };
    this.latest = "several";
    return this.state.several;
  }
  openOne(now: number) { return this.one && open(this.one, now) ? this.one : undefined; }
  openSeveral(now: number) { const s = this.state.several; return s && !s.ended && now <= s.until ? s : undefined; }
  /** The one the card shows, open or not. */
  shown(): { kind: Kind; letters: string; until: number } | undefined {
    const kind = this.latest ?? (this.state.several ? "several" : this.one ? "one" : undefined);
    const i = kind === "several" ? this.state.several : kind === "one" ? this.one : undefined;
    return kind && i ? { kind, letters: i.letters, until: i.until } : undefined;
  }
  info(now: number): InviteInfo | undefined {
    const s = this.shown();
    if (!s) return undefined;
    const i = s.kind === "one" ? this.one! : this.state.several!;
    const joined = s.kind === "one" ? (this.one!.joined ? [this.one!.joined] : []) : this.state.several!.joined;
    const state = s.kind === "one" && this.one!.joined ? "used" : i.ended ? "ended" : now > i.until ? "expired" : "open";
    return { kind: s.kind, state, until: s.until, ask: this.ask, joined };
  }
  /** End now: every way in by a code, whichever the card shows. Machines they let in stay. The caller saves the state. */
  end() {
    const kind = this.shown()?.kind;
    for (const i of [this.one, this.state.several]) if (i) i.ended = true;
    return kind;
  }
  /** After a Remove: the removed machine must not come back with the line it had. The caller saves the state. */
  endSeveral(now: number) {
    const s = this.openSeveral(now);
    if (s) s.ended = true;
    return !!s;
  }

  /** Which invite a code is; throws the words the joiner reads. hash: the asking key's. */
  check(code: unknown, hash: string, now: number, same: (a: unknown, b: unknown) => boolean): Ticket {
    const c = plain(code);
    const s = this.state.several;
    const again = this.hint;
    if (s && same(c, s.letters)) {
      if (s.ended || now > s.until) throw denied("This invite has ended. " + again);
      return s;
    }
    const o = this.one;
    if (o && same(c, o.letters)) {
      // Also how a person finds out that somebody else used it first.
      if (o.joined) throw denied("This invite already let " + o.joined.machine + " in. " + again);
      if (o.ended || now > o.until) throw denied("This invite has ended. " + again);
      if (o.held && o.held !== hash) throw denied("Another machine asked with this invite first and waits for the person there to answer. " + again);
      return o;
    }
    const old = this.past.find(p => same(c, p.letters));
    if (old) throw denied((old.joined ? "This invite already let " + old.joined.machine + " in. " : "This invite has ended. ") + again);
    const guessed = this.openOne(now);
    if (!guessed && !this.openSeveral(now)) throw denied("No join code is open. " + this.hint);
    if (guessed && ++guessed.wrong >= WRONG_MAX) guessed.ended = true;
    throw denied("Wrong code.");
  }
  hold(t: Ticket, hash: string) { if (isOne(t)) t.held = hash; }
  release(t: Ticket) { if (isOne(t)) delete t.held; }
  /** The caller saves the state for several. */
  joined(t: Ticket, machine: string, at: number) {
    if (isOne(t)) t.joined = { machine, at };
    else t.joined = [...t.joined, { machine, at }].slice(-JOINED_MAX);
  }
  undoJoined(t: Ticket) {
    if (isOne(t)) delete t.joined;
    else t.joined.pop();
  }
  /** A held one-machine invite that its person refused ends. */
  refused(t: Ticket) { if (isOne(t)) t.ended = true; }
  /** How long a machine that asked with this invite may wait. */
  until(t: Ticket | undefined, at: number) { return Math.min(at + TEN_MINUTES, t ? t.until : Infinity); }
}

