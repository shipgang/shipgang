// What list shows over the relay: only receivers that asked lately, named by machine, as /contacts showed them.
import type { Caller, Listed } from "../../sdk/src/host.ts";
import type { Contact } from "../../sdk/src/protocol.ts";

export type Seen = { member: string; instance: string; caller: Caller; project?: string; typed?: number; at: number; waiting: number; broke?: boolean };
// A terminal that has stopped waiting and does not ask again this long is no longer open.
const GONE_MS = 20_000;
// A waiting receive whose connection broke is most likely a program that is gone, so it leaves the list soon; nothing it
// claimed ends by that, since a laptop that lost its network comes back with its next receive and finishes.
const BROKEN_MS = 2000;
const MINUTE = 60_000;
const SHORT = 4;

export const isOpen = (s: Seen | undefined, now: number) => !!s && (s.waiting > 0 || now - s.at < (s.broke ? BROKEN_MS : GONE_MS));

/** The receivers that asked: each member names its own instances, so another one's of the same name is another terminal. */
export class Terminals {
  private all = new Map<string, Seen>();
  private static key = (member: string, instance: string) => member + "\0" + instance;
  get size() { return this.all.size; }
  get(member: string, instance: string) { return this.all.get(Terminals.key(member, instance)); }
  /** Of every member: the relay a session started knows only its instance. */
  named(instance: string) { return [...this.all.values()].filter(s => s.instance === instance); }
  enter(member: string, instance: string, caller: Caller, asked: { typed?: number; project?: string }, now: number): Seen {
    const k = Terminals.key(member, instance);
    const s = this.all.get(k) ?? { member, instance, caller, at: 0, waiting: 0 };
    Object.assign(s, { caller, at: now, broke: false, typed: asked.typed ?? s.typed, project: asked.project ?? s.project });
    s.waiting++;
    this.all.set(k, s);
    return s;
  }
  /** broke: the receive's connection ended before its answer. */
  leave(s: Seen, now: number, broke: boolean) {
    s.waiting--;
    s.at = now;
    if (broke && !s.waiting) s.broke = true;
  }
  close(member: string, instance: string) { this.all.delete(Terminals.key(member, instance)); }
  dropMember(member: string) { for (const [k, s] of this.all) if (s.member === member) this.all.delete(k); }
  /** Those the host closed as silent for a day leave this record too. */
  prune(now: number, silentMs: number) { for (const [k, s] of this.all) if (!s.waiting && now - s.at > silentMs) this.all.delete(k); }
  openCount(member: string, now: number) { return [...this.all.values()].filter(s => s.member === member && isOpen(s, now)).length; }
}

function typedAgo(typed: number | undefined, now: number) {
  if (!typed) return "";
  const ago = Math.max(0, Math.round((now - typed) / MINUTE));
  return " · typed " + (ago ? ago + "m ago" : "just now");
}

type Item = { contact: Contact; machine: string; base: string; waiting?: boolean };
/** Two of one name on one machine get the start of their address, so every name stays one place. When only one of them
 * waits, it keeps the plain name: the other is a receiver that restarted and is not gone yet. */
function unique(items: Item[], mark: string) {
  const same = Map.groupBy(items, i => i.machine + "\0" + i.base.toLowerCase());
  return (i: Item) => {
    const all = same.get(i.machine + "\0" + i.base.toLowerCase())!;
    const waiting = all.filter(x => x.waiting);
    return all.length === 1 || (waiting.length === 1 && waiting[0] === i) ? i.base : i.base + mark + i.contact.address.slice(0, SHORT);
  };
}

/** Without the asking member's own: a terminal never gets its own question back, and one machine's programs reach each other there. */
export function present(listed: Listed[], terminals: Terminals, machineOf: (member: string) => string | undefined, now: number, asking: string): Contact[] {
  const live = listed.flatMap(l => {
    const machine = l.member === asking ? undefined : machineOf(l.member);
    const receivers = l.receivers.flatMap(r => {
      const s = terminals.get(l.member, r.instance);
      return s && isOpen(s, now) ? [{ ...r, s }] : [];
    });
    return machine && receivers.length ? [{ l, machine, receivers }] : [];
  });
  const ones = live.filter(x => x.l.scope === "one").map(x => ({ contact: x.l, machine: x.machine, base: x.l.name, r: x.receivers[0]!, waiting: x.receivers[0]!.s.waiting > 0 }));
  // The group is a hash of the project's folder; its terminals say the project's name.
  const groups = live.filter(x => x.l.scope === "group")
    .map(x => ({ contact: x.l, machine: x.machine, base: x.receivers[0]?.s.project ?? x.l.name, n: x.receivers.length }));
  const oneName = unique(ones, "~");
  const groupName = unique(groups, "-");
  const plain = (l: Listed): Contact => ({ address: l.address, name: l.name, scope: l.scope, abilities: l.abilities });
  return [
    ...groups.map(g => ({ ...plain(g.contact), name: g.machine + " · " + groupName(g),
      note: g.n + (g.n === 1 ? " terminal" : " terminals") + " open; the machine picks one" })),
    ...ones.map(o => ({ ...plain(o.contact), name: oneName(o) + "@" + o.machine,
      note: "on " + o.machine + (o.r.group ? " · " + (o.r.s.project ?? o.r.group) : "") + typedAgo(o.r.s.typed, now) })),
  ].sort((a, b) => a.name.localeCompare(b.name));
}
