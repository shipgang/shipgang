// Where everything sits: one zone per project that is doing something, its busiest session in the middle, the rest on two sides.
// Places are remembered for the page's life, so a card moves only when it must.
import type { Board, Contact, Party, Row } from "../view.ts";
import { lasting } from "./acts.ts";
import { DAY, GONE, MINUTE } from "./model.ts";

/** Talk this recent keeps a project on the board and draws its line. */
const ACTIVE_MINUTES = 30;
export const ACTIVE_MS = ACTIVE_MINUTES * MINUTE;
/** A zone shows this many idle sessions; the rest wait behind one press. Half in a side panel, where each takes a row. */
export const ZONE_IDLE_MAX = 6;
export const ZONE_IDLE_NARROW = 3;
/** Hues a project may take: none near orange (working) or teal (a lasting link), which mean something else. */
// Chosen by hand to skip orange and yellow, which already mean working and asking.
const HUES = "255 305 140 0 280 330 115 225".split(" ").map(Number);
const DJB2 = 33;
const JUST_AFTER = 0.5;
/** The middle one keeps its place until another has twice its partners. */
const HUB_LEAD = 2;
export const OUTSIDE = "z:*";

export type Side = "left" | "mid" | "right";
/** title: every project with a session in it, the one it is kept under first. */
export type Zone = { key: string; label: string; title: string; hue: number; hub?: string; left: string[]; right: string[]; folded: string[]; parties: number };
export type Pill = { key: string; label: string; hue: number; parties: Party[] };
/** A line between two cards: talk that went between them, a lasting link, or an app's wire. */
export type Tie = { a: string; b: string; kind: "talk" | "link" | "wire" | "asking"; at: number; waiting?: boolean; cut?: { on: string; conversation?: string; app?: string } };
/** late: each zone on the board, and whether it goes last; decided once, when it comes, so it does not jump while the page is open.
 * frames: a project that rested in another one's zone, and that zone, which the two go on sharing whichever of them works. */
export type Memory = { rank: Map<string, number>; sides: Map<string, Side>; hubs: Map<string, string>; late: Map<string, boolean>; frames: Map<string, string> };

/** Where a contact is drawn: as its session's name on its machine's card when that card lists it, else as a card of its own. */
export const chipKey = (machine: string, session: string) => `${machine}/${session}`;
export const spotOf = (c: Contact) => (c.in ? chipKey(c.in.machine, c.in.session) : c.key);

export const zoneKey = (project: string) => `z:${project}`;
export const memory = (): Memory => ({ rank: new Map(), sides: new Map(), hubs: new Map(), late: new Map(), frames: new Map() });

/** Kept over a reload, so cards stay where the person last saw them. */
const KEPT = "shipgang.board.memory";
type Store = Pick<Storage, "getItem" | "setItem">;
const SIDES = new Set<unknown>(["left", "mid", "right"]);

export function keptMemory(store: Store | undefined): Memory {
  const mem = memory();
  try {
    const kept = JSON.parse(store?.getItem(KEPT) ?? "{}") as { rank?: [string, unknown][]; sides?: [string, unknown][]; hubs?: [string, unknown][] };
    for (const [k, v] of kept.rank ?? []) if (typeof v === "number") mem.rank.set(k, v);
    for (const [k, v] of kept.sides ?? []) if (SIDES.has(v)) mem.sides.set(k, v as Side);
    for (const [k, v] of kept.hubs ?? []) if (typeof v === "string") mem.hubs.set(k, v);
  } catch {
    // Written by another version, or no storage at all: the page starts fresh, as it did before.
  }
  return mem;
}

/** Only what the board still shows is kept, so it does not grow for ever; was: what the last call wrote, so an unchanged one writes nothing. */
export function keepMemory(mem: Memory, store: Store | undefined, keys: ReadonlySet<string>, was: string): string {
  const text = JSON.stringify({ rank: [...mem.rank].filter(([k]) => keys.has(k)), sides: [...mem.sides].filter(([k]) => keys.has(k)), hubs: [...mem.hubs].filter(([, v]) => keys.has(v)) });
  if (text === was) return was;
  try { store?.setItem(KEPT, text); } catch { /* Full or refused: the layout still holds while the page is open. */ }
  return text;
}

export function hueOf(name: string): number {
  let h = 5381;
  for (const c of name) h = (h * DJB2 + c.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length]!;
}

const ends = (row: Row) => row.from.startsWith(GONE) ? [] : row.to.flatMap((to) => (to.key ? [[row.from, to.key] as const] : []));

/** Every line worth drawing, newest talk first; a lasting link wins over talk between the same two. */
export function tiesOf(board: Board, now: number): Tie[] {
  const out = new Map<string, Tie>();
  const spots = new Map((board.contacts ?? []).map((c) => [c.key, spotOf(c)]));
  const at = (key: string) => spots.get(key) ?? key;
  const put = (tie: Tie) => {
    const id = [tie.a, tie.b].sort().join("|");
    const had = out.get(id);
    if (!had || (had.kind === "talk" && tie.kind !== "talk") || (had.kind === tie.kind && had.at < tie.at)) out.set(id, tie);
  };
  for (const row of board.talk) if (now - row.at < ACTIVE_MS) for (const [a, b] of ends(row)) if (a !== b) {
    // The line starts at its session here, and between two of those at the same one whoever spoke last, so an answer moves and recolours nothing.
    const [x, y] = spots.has(a) || (!spots.has(b) && b < a) ? [b, a] : [a, b];
    put({ a: at(x), b: at(y), kind: "talk", at: row.at });
  }
  for (const pair of board.pairs ?? []) {
    if (pair.to.key && lasting(pair)) put({ a: pair.from, b: pair.to.key, kind: "link", at: pair.since, waiting: pair.state === "waiting", cut: { on: pair.from, conversation: pair.conversation } });
  }
  for (const app of board.apps ?? []) {
    for (const wire of app.wires) {
      const cut = wire.acts.includes("unshare") ? { on: wire.to, app: app.name } : undefined;
      put({ a: wire.to, b: app.key, kind: wire.state === "paired" ? "wire" : wire.state === "asking" ? "asking" : "talk", at: wire.asked ?? 0, ...(cut && { cut }) });
    }
  }
  for (const contact of board.contacts ?? []) for (const session of contact.sessions) put({ a: session, b: spotOf(contact), kind: "talk", at: contact.at });
  return [...out.values()];
}

/** 2: works, or waits for the person since less than a day; 1: waits for longer; 0: rests. */
const weightOf = (p: Party | undefined, now: number) => (!p || p.state === "quiet" ? 0 : p.state === "waiting" && p.since !== undefined && now - p.since >= DAY ? 1 : 2);

/** Every app and contact that has a card of its own. */
const others = (board: Board) => [...(board.apps ?? []).map((a) => a.key), ...(board.contacts ?? []).filter((c) => !c.in).map((c) => c.key)];

export function boardLayout(board: Board, mem: Memory, open: ReadonlySet<string>, now: number, idleMax = ZONE_IDLE_MAX): { zones: Zone[]; pills: Pill[]; ties: Tie[] } {
  const ties = tiesOf(board, now);
  const parties = new Map(board.parties.map((p) => [p.key, p]));
  const partners = new Map<string, Set<string>>();
  for (const tie of ties) for (const [x, y] of [[tie.a, tie.b], [tie.b, tie.a]]) partners.set(x!, (partners.get(x!) ?? new Set()).add(y!));
  const tied = (key: string) => (partners.get(key)?.size ?? 0) > 0;
  // A quiet session talking across projects joins its partner's zone; only talk inside its own project wakes that project.
  const projectOf = new Map(board.parties.map((p) => [p.key, p.project]));
  const talksHome = (p: Party) => [...(partners.get(p.key) ?? [])].some((k) => projectOf.get(k) === p.project);
  const active = new Set(board.parties.filter((p) => p.state !== "quiet" || talksHome(p)).map((p) => p.project));
  // First sight decides the order for good: busier first, then by name.
  const fresh = [...board.parties].filter((p) => !mem.rank.has(p.key))
    .sort((a, b) => weightOf(b, now) - weightOf(a, now) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  // After the next highest, not the count: kept ranks have gaps where sessions ended.
  let top = Math.max(-1, ...mem.rank.values());
  const meet = (key: string) => { if (!mem.rank.has(key)) mem.rank.set(key, ++top); };
  for (const p of fresh) meet(p.key);
  const cards = others(board);
  for (const key of cards) meet(key);
  const rank = (key: string) => mem.rank.get(key) ?? Infinity;
  // Quiet sessions that talk only with other projects or machines: where no partner is on the board, the first one's project is.
  for (const p of [...board.parties].sort((a, b) => rank(a.key) - rank(b.key))) {
    const near = [...(partners.get(p.key) ?? [])];
    if (near.length && !active.has(p.project) && !near.some((k) => cards.includes(k) || active.has(projectOf.get(k) ?? ""))) active.add(p.project);
  }

  // A party whose own project rests still sits beside what it is tied to, and nowhere else.
  const zoneOf = new Map<string, string>();
  for (const p of board.parties) if (active.has(p.project)) zoneOf.set(p.key, zoneKey(p.project));
  const follow = (key: string) => {
    if (zoneOf.has(key)) return;
    const under = parties.get(key)?.under;
    const near = [...(under ? [under] : []), ...[...(partners.get(key) ?? [])].sort((a, b) => rank(a) - rank(b))].find((k) => zoneOf.has(k) && parties.has(k));
    zoneOf.set(key, near ? zoneOf.get(near)! : OUTSIDE);
  };
  for (const p of board.parties) if (!zoneOf.has(p.key) && (tied(p.key) || (p.under && zoneOf.has(p.under)))) follow(p.key);
  for (const key of cards) follow(key);

  const hosts = new Map<string, string[]>();
  for (const [key, zone] of zoneOf) hosts.set(zone, [...(hosts.get(zone) ?? []), key]);
  const members = new Map<string, string[]>();
  for (const [zone, keys] of hosts) {
    const guests = [...new Set(keys.flatMap((k) => { const p = parties.get(k); return p ? [zoneKey(p.project)] : []; }))].filter((z) => z !== zone);
    const was = mem.frames.get(zone);
    const frame = zone !== OUTSIDE && was && guests.includes(was) && !hosts.has(was) && !members.has(was) ? was : zone;
    members.set(frame, keys);
    if (zone !== OUTSIDE && frame === zone) for (const g of guests) mem.frames.set(g, frame);
  }
  for (const zone of members.keys()) meet(zone);
  for (const zone of mem.late.keys()) if (!members.has(zone)) mem.late.delete(zone);
  for (const [zone, keys] of members) if (!mem.late.has(zone)) mem.late.set(zone, keys.some((k) => parties.has(k)) && !keys.some((k) => weightOf(parties.get(k), now) === 2 || tied(k)));
  const late = (zone: string) => Number(mem.late.get(zone));
  const zones = [...members].sort((a, b) => late(a[0]) - late(b[0]) || rank(a[0]) - rank(b[0])).map(([key, keys]) => zoneLayout(key, keys, parties, partners, (k) => zoneOf.has(k), mem, open, now, idleMax));
  const pills = new Map<string, Party[]>();
  for (const p of board.parties) if (!zoneOf.has(p.key)) pills.set(p.project, [...(pills.get(p.project) ?? []), p]);
  const pillList = [...pills].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1))
    .map(([project, list]) => ({ key: `project:${project}`, label: project, hue: hueOf(project), parties: list.sort((a, b) => rank(a.key) - rank(b.key)) }));
  return { zones, pills: pillList, ties };
}

/** More projects than this in one zone are counted, not named. */
const NAMED_MAX = 3;

function titleOf(own: string, projects: readonly string[]): string {
  const names = [own, ...[...new Set(projects)].filter((p) => p !== own).sort()];
  // One more takes the room of the words that would hide it.
  return (names.length <= NAMED_MAX + 1 ? names : [...names.slice(0, NAMED_MAX), `${names.length - NAMED_MAX} more`]).join(", ");
}

function zoneLayout(key: string, keys: string[], parties: ReadonlyMap<string, Party>, partners: ReadonlyMap<string, Set<string>>, carded: (key: string) => boolean, mem: Memory, open: ReadonlySet<string>, now: number, idleMax: number): Zone {
  const rank = (k: string) => mem.rank.get(k) ?? Infinity;
  const label = key === OUTSIDE ? "Apps and contacts" : key.slice(2);
  const people = keys.filter((k) => parties.has(k));
  const title = key === OUTSIDE ? label : titleOf(label, people.map((k) => parties.get(k)!.project));
  const degree = (k: string) => partners.get(k)?.size ?? 0;
  const busy = (k: string) => (parties.has(k) ? weightOf(parties.get(k), now) : 2);
  // Talk with another machine leaves the zone, so it needs no middle.
  const spokes = (k: string) => [...(partners.get(k) ?? [])].filter(carded).length;
  const best = [...people].sort((a, b) => spokes(b) - spokes(a) || busy(b) - busy(a) || rank(a) - rank(b))[0];
  const was = mem.hubs.get(key);
  // A middle only where talk goes through it; a zone nobody talks in is a plain grid, the busy first.
  const hub = !best || spokes(best) === 0 ? undefined : was && people.includes(was) && spokes(was) * HUB_LEAD >= spokes(best) ? was : best;
  if (hub) mem.hubs.set(key, hub);
  // An agent sits right after the session it runs in, and an app, contact or terminal with one partner beside that partner.
  const anchor = (k: string) => {
    const under = parties.get(k)?.under;
    if (under && keys.includes(under)) return under;
    const near = [...(partners.get(k) ?? [])];
    return parties.get(k)?.kind !== "claude" && near.length === 1 && keys.includes(near[0]!) ? near[0] : undefined;
  };
  const order = (k: string) => { const a = anchor(k); return a ? rank(a) + JUST_AFTER : rank(k); };
  const rest = keys.filter((k) => k !== hub).sort((a, b) => order(a) - order(b) || rank(a) - rank(b));
  const quiet = (k: string) => parties.get(k)?.state === "quiet" && degree(k) === 0;
  const idle = rest.filter(quiet);
  // One more takes the room of the button that would hide it.
  const folded = open.has(key) || idle.length <= idleMax + 1 ? [] : idle.slice(idleMax);
  const shown = rest.filter((k) => !folded.includes(k));
  if (!hub) {
    const flat = [...shown].sort((a, b) => busy(b) - busy(a) || order(a) - order(b));
    return { key, label, title, hue: hueOf(label), left: [], right: flat, folded, parties: people.length };
  }
  // An app or contact goes where its one session went: across the middle its line would run round it.
  for (const k of shown) {
    const near = parties.has(k) ? undefined : anchor(k);
    const side = near && near !== hub ? mem.sides.get(near) : undefined;
    if (side && side !== "mid") mem.sides.set(k, side);
  }
  const count = { left: 0, right: 0 };
  for (const k of shown) { const s = mem.sides.get(k); if (s === "left" || s === "right") count[s]++; }
  for (const k of shown) {
    if (mem.sides.get(k) === "left" || mem.sides.get(k) === "right") continue;
    const near = anchor(k);
    const side = near && near !== hub && mem.sides.has(near) && mem.sides.get(near) !== "mid" ? mem.sides.get(near)! as "left" | "right"
      : !parties.has(k) || count.right <= count.left ? "right" : "left";
    mem.sides.set(k, side);
    count[side]++;
  }
  if (hub) mem.sides.set(hub, "mid");
  const on = (side: Side) => shown.filter((k) => mem.sides.get(k) === side);
  return { key, label, title, hue: hueOf(label), ...(hub && { hub }), left: on("left"), right: on("right"), folded, parties: people.length };
}
