// Who stands where: one card per project, its lead apart, the small projects together, and what is outside this machine on its own side.
// Places are remembered, so a row moves only when it must.
import type { Board, Contact, Party, Row } from "../view.ts";
import { lasting } from "./acts.ts";
import { DAY, GONE, MINUTE } from "./model.ts";

/** Talk this recent draws its cable. */
const ACTIVE_MINUTES = 30;
export const ACTIVE_MS = ACTIVE_MINUTES * MINUTE;
/** What is not a session of this machine: an app, a contact. */
export const PLAIN = 5;
/** Cable colours, by the number the page's styles give them; the lead's blue is none of them. */
const HUES = [1, 2, 3, 4, PLAIN];
const JUST_AFTER = 0.5;
/** One that talks with this many of its project leads it, of two the one that writes more, and keeps the place until another talks with twice as many. */
const LEAD_MIN = 2;
const LEAD_TWICE = 2;
/** A card of its own takes this many sessions, where the board is wide and where it is packed. */
const OWN_MIN = 2;
const OWN_PACKED = 3;
export const OTHERS = "z:*";

/** rows: in the order they stand. mixed: several projects, so each row names its own. */
export type Zone = { key: string; label: string; lead?: string; rows: string[]; mixed?: true };
/** A cable between two: talk that went between them, n messages of it, a lasting link, or an app's wire. */
export type Tie = { a: string; b: string; kind: "talk" | "link" | "wire" | "asking"; at: number; n: number; waiting?: boolean; cut?: { on: string; conversation?: string; app?: string } };
/** late: each project on the board, and whether it goes last; decided once, when it comes, so it does not jump while the page is open. */
export type Memory = { rank: Map<string, number>; leads: Map<string, string>; hues: Map<string, number>; late: Map<string, boolean> };
export type Layout = { zones: Zone[]; outside: string[]; ties: Tie[] };

/** Where a contact is drawn: as its session's row in its machine's box when that box lists it, else as a row of its own. */
export const chipKey = (machine: string, session: string) => `${machine}/${session}`;
export const spotOf = (c: Contact) => (c.in ? chipKey(c.in.machine, c.in.session) : c.key);

export const zoneKey = (project: string) => `z:${project}`;
export const memory = (): Memory => ({ rank: new Map(), leads: new Map(), hues: new Map(), late: new Map() });

/** Kept over a reload, so rows stay where the person last saw them, in the same colour. */
const KEPT = "shipgang.board.memory";
type Store = Pick<Storage, "getItem" | "setItem">;

export function keptMemory(store: Store | undefined): Memory {
  const mem = memory();
  try {
    const kept = JSON.parse(store?.getItem(KEPT) ?? "{}") as Partial<Record<"rank" | "leads" | "hues", [string, unknown][]>>;
    for (const [k, v] of kept.rank ?? []) if (typeof v === "number") mem.rank.set(k, v);
    for (const [k, v] of kept.leads ?? []) if (typeof v === "string") mem.leads.set(k, v);
    for (const [k, v] of kept.hues ?? []) if (HUES.includes(v as number)) mem.hues.set(k, v as number);
  } catch {
    // Written by another version, or no storage at all: the page starts fresh, as it did before.
  }
  return mem;
}

/** Only what the board still shows is kept, so it does not grow for ever; was: what the last call wrote, so an unchanged one writes nothing. */
export function keepMemory(mem: Memory, store: Store | undefined, keys: ReadonlySet<string>, was: string): string {
  const text = JSON.stringify({ rank: [...mem.rank].filter(([k]) => keys.has(k)), leads: [...mem.leads].filter(([, v]) => keys.has(v)), hues: [...mem.hues].filter(([k]) => keys.has(k)) });
  if (text === was) return was;
  try { store?.setItem(KEPT, text); } catch { /* Full or refused: the layout still holds while the page is open. */ }
  return text;
}

const ends = (row: Row) => row.from.startsWith(GONE) ? [] : row.to.flatMap((to) => (to.key ? [[row.from, to.key] as const] : []));

/** Every cable worth drawing; a lasting link wins over talk between the same two. */
export function tiesOf(board: Board, now: number): Tie[] {
  const out = new Map<string, Tie>();
  const spots = new Map((board.contacts ?? []).map((c) => [c.key, spotOf(c)]));
  const at = (key: string) => spots.get(key) ?? key;
  const put = (tie: Omit<Tie, "n">, n = 0) => {
    const id = [tie.a, tie.b].sort().join("|");
    const had = out.get(id);
    const wins = !had || (had.kind === "talk" && tie.kind !== "talk") || (had.kind === tie.kind && had.at < tie.at);
    out.set(id, { ...(wins ? tie : had), n: (had?.n ?? 0) + n });
  };
  for (const row of board.talk) if (now - row.at < ACTIVE_MS) for (const [a, b] of ends(row)) if (a !== b) {
    // The cable starts at its session here, and between two of those at the same one whoever spoke last, so an answer moves and recolours nothing.
    const [x, y] = spots.has(a) || (!spots.has(b) && b < a) ? [b, a] : [a, b];
    put({ a: at(x), b: at(y), kind: "talk", at: row.at }, 1);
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
const weightOf = (p: Party, now: number) => (p.state === "quiet" ? 0 : p.state === "waiting" && p.since !== undefined && now - p.since >= DAY ? 1 : 2);

/** The colour each session has: one its project uses least, then the board, so those of one project differ first. */
function colour(parties: readonly Party[], leads: ReadonlySet<string>, mem: Memory): void {
  const all = new Map<number, number>();
  const own = new Map<string, number>();
  // A lead's own is seen only once another leads, so it takes none from the rest.
  const add = (p: Party, h: number) => {
    if (leads.has(p.key)) return;
    all.set(h, (all.get(h) ?? 0) + 1);
    own.set(`${p.project} ${h}`, (own.get(`${p.project} ${h}`) ?? 0) + 1);
  };
  for (const p of parties) { const h = mem.hues.get(p.key); if (h) add(p, h); }
  for (const p of parties) {
    if (mem.hues.has(p.key)) continue;
    const use = (h: number) => own.get(`${p.project} ${h}`) ?? 0;
    // The plain one is also what comes from outside, so a project takes it only after the others.
    const best = [...HUES].sort((a, b) => use(a) - use(b) || Number(a === PLAIN) - Number(b === PLAIN) || (all.get(a) ?? 0) - (all.get(b) ?? 0))[0]!;
    mem.hues.set(p.key, best);
    add(p, best);
  }
}

export function boardLayout(board: Board, mem: Memory, now: number, packed = false): Layout {
  const ties = tiesOf(board, now);
  const parties = new Map(board.parties.map((p) => [p.key, p]));
  const partners = new Map<string, Set<string>>();
  for (const tie of ties) for (const [x, y] of [[tie.a, tie.b], [tie.b, tie.a]] as const) partners.set(x, (partners.get(x) ?? new Set()).add(y));
  // First sight decides the order for good: busier first, then by name.
  const fresh = board.parties.filter((p) => !mem.rank.has(p.key)).sort((a, b) => weightOf(b, now) - weightOf(a, now) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  // After the next highest, not the count: kept ranks have gaps where sessions ended.
  let top = Math.max(-1, ...mem.rank.values());
  const meet = (key: string) => { if (!mem.rank.has(key)) mem.rank.set(key, ++top); };
  for (const p of fresh) meet(p.key);
  const outside = [...(board.apps ?? []).map((a) => a.key), ...(board.contacts ?? []).filter((c) => !c.in).map((c) => c.key)];
  for (const key of outside) meet(key);
  const rank = (key: string) => mem.rank.get(key) ?? Infinity;
  const ranked = [...board.parties].sort((a, b) => rank(a.key) - rank(b.key));

  const projects = new Map<string, Party[]>();
  for (const p of ranked) projects.set(zoneKey(p.project), [...(projects.get(zoneKey(p.project)) ?? []), p]);
  for (const key of projects.keys()) meet(key);
  for (const key of mem.late.keys()) if (!projects.has(key)) mem.late.delete(key);
  for (const [key, list] of projects) if (!mem.late.has(key)) mem.late.set(key, !list.some((p) => weightOf(p, now) === 2 || partners.has(p.key)));
  const late = (key: string) => Number(mem.late.get(key));

  const wrote = new Map<string, number>();
  for (const row of board.talk) if (now - row.at < ACTIVE_MS) wrote.set(row.from, (wrote.get(row.from) ?? 0) + 1);
  const leadOf = (key: string, list: readonly Party[]): string | undefined => {
    const mates = (k: string) => [...(partners.get(k) ?? [])].filter((o) => parties.get(o)?.project === list[0]!.project).length;
    const best = list.filter((p) => p.kind === "claude").sort((a, b) => mates(b.key) - mates(a.key) || (wrote.get(b.key) ?? 0) - (wrote.get(a.key) ?? 0))[0]?.key;
    const was = mem.leads.get(key);
    const stays = was !== undefined && list.some((p) => p.key === was);
    const wins = best !== undefined && mates(best) >= Math.max(LEAD_MIN, stays ? mates(was) * LEAD_TWICE : 0);
    const lead = wins ? best : stays ? was : undefined;
    if (lead) mem.leads.set(key, lead);
    return lead;
  };
  /** An agent right after the session it runs in, and a terminal after the one session linked with it. */
  const after = (p: Party, list: readonly Party[]) => {
    const near = p.kind === "claude" ? [] : [...(partners.get(p.key) ?? [])];
    return [p.under, near.length === 1 ? near[0] : undefined].find((k) => k && k !== p.key && list.some((o) => o.key === k));
  };
  const order = (list: readonly Party[]) => {
    const place = new Map(list.map((p) => { const k = after(p, list); return [p.key, k ? rank(k) + JUST_AFTER : rank(p.key)] as const; }));
    return [...list].sort((a, b) => place.get(a.key)! - place.get(b.key)! || rank(a.key) - rank(b.key)).map((p) => p.key);
  };
  const zones = [...projects].sort(([a], [b]) => late(a) - late(b) || rank(a) - rank(b)).map(([key, list]): Zone => {
    const lead = leadOf(key, list);
    return { key, label: list[0]!.project, ...(lead && { lead }), rows: order(list).filter((k) => k !== lead) };
  });
  // The leads stand in a column of their own, which starts at the top.
  if (!packed) zones.sort((a, b) => Number(!a.lead) - Number(!b.lead));
  const leads = new Set(zones.flatMap((zone) => zone.lead ?? []));
  colour([...ranked.filter((p) => !leads.has(p.key)), ...ranked.filter((p) => leads.has(p.key))], leads, mem);
  const small = zones.filter((z) => !z.lead && z.rows.length < (packed ? OWN_PACKED : OWN_MIN));
  if (small.length < 2) return { zones, outside, ties };
  // With those still at work, not behind the ones that rest.
  const at = zones.slice(0, zones.indexOf(small[0]!)).filter((z) => !small.includes(z)).length;
  const own = zones.filter((z) => !small.includes(z));
  const before = late(small[0]!.key) ? at : own.filter((z) => !late(z.key)).length;
  const label = own.length ? "Other projects" : "Sessions";
  return { zones: [...own.slice(0, before), { key: OTHERS, label, rows: small.flatMap((z) => z.rows), mixed: true }, ...own.slice(before)], outside, ties };
}

/** A cable takes the colour of the one at it that is not the lead, which has its own. */
export function tieHue(tie: Tie, mem: Memory, leads: ReadonlySet<string>): number {
  const [x, y] = leads.has(tie.a) ? [tie.b, tie.a] : [tie.a, tie.b];
  return mem.hues.get(x) ?? mem.hues.get(y) ?? PLAIN;
}
