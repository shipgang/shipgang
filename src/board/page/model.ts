import type { Board, Party, Row } from "../view.ts";

export const MINUTE = 60_000;
/** A gap this long between two rows is drawn as silence. */
const SILENCE_MINUTES = 5;
export const SILENCE_MS = SILENCE_MINUTES * MINUTE;
const DAY_HOURS = 24;
export const DAY = DAY_HOURS * 60 * MINUTE;
/** From here on hours say less than days. */
const DAYS_FROM = 48;

export function ago(ms: number): string {
  if (ms < MINUTE) return "now";
  const minutes = Math.floor(ms / MINUTE);
  const hours = Math.floor(minutes / 60);
  return minutes < 60 ? `${minutes}m` : hours < DAYS_FROM ? `${hours}h` : `${Math.floor(hours / DAY_HOURS)}d`;
}

export function agoWords(ms: number): string {
  if (ms < MINUTE) return "just now";
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  return hours < DAYS_FROM ? `${hours} hour${hours === 1 ? "" : "s"} ago` : `${Math.floor(hours / DAY_HOURS)} days ago`;
}

export const agoShort = (ms: number) => (ms < MINUTE ? "just now" : `${ago(ms)} ago`);

/** How long a state has lasted, after its word: nothing for the first minute, which is not one yet. */
export const lasted = (ms: number, before = " ") => (ms < MINUTE ? "" : `${before}${ago(ms)}`);

/**
 * Full names everywhere, as they are what a person types to send, and a name never changes with what else is shown;
 * equal names on screen get their project.
 */
export function displayNames(board: Board, shown: readonly Party[]): Map<string, string> {
  const names = new Map<string, string>();
  const seen = new Map<string, number>();
  const add = (key: string, name: string) => { names.set(key, name); seen.set(name, (seen.get(name) ?? 0) + 1); };
  for (const party of shown) add(party.key, party.name);
  for (const row of board.talk) {
    if (row.from.startsWith(GONE)) add(row.from, row.from.slice(GONE.length));
    for (const to of row.to) if (!to.key) add(targetKey(to), to.name);
  }
  const project = new Map(board.parties.map((party) => [party.key, party.project]));
  for (const party of board.parties) if (!names.has(party.key)) names.set(party.key, party.name);
  for (const [key, value] of names) {
    if (seen.get(value)! > 1 && project.get(key)) names.set(key, `${value} · ${project.get(key)}`);
  }
  return names;
}

/** Under its project's own heading the project in a name only takes the room of what tells two of them apart. */
export const inProject = (name: string, project: string) => name.replace(` · ${project}`, "");

/** The beginning most names of a project share, up to a break in them, so what tells them apart stands out. */
export function sharedStart(names: readonly string[]): string {
  const many = Math.max(2, Math.ceil(names.length / 2));
  let best = "";
  const count = new Map<string, number>();
  for (const name of names) for (const m of name.matchAll(/[-_./ ]/g)) {
    const start = name.slice(0, m.index + 1);
    if (start.length < name.length) count.set(start, (count.get(start) ?? 0) + 1);
  }
  for (const [start, n] of count) if (n >= many && start.length > best.length) best = start;
  return best;
}

/** A name as the beginning it shares and the rest. */
export const apart = (name: string, start: string): [string, string] => (start && name.startsWith(start) && name.length > start.length ? [start, name.slice(start.length)] : ["", name]);

/** What each does, in words: one that waits for the person is not at work. */
export function counts(parties: readonly Party[]): { working: number; waiting: number; quiet: number } {
  const n = (state: Party["state"]) => parties.filter((p) => p.state === state).length;
  return { working: n("working"), waiting: n("waiting"), quiet: n("quiet") };
}

/** Before the name of someone the board lists no more. */
export const GONE = "name:";
export const targetKey = (to: Row["to"][number]) => to.key ?? GONE + to.name;

export type Item =
  | { type: "row"; id: string; row: Row }
  | { type: "silence"; id: string; ms: number }
  | { type: "seen"; id: string; at: number };

/** Every row in one list, newest first, with silences and the seen line between them. */
export function talkItems(talk: readonly Row[], seen: number | undefined): Item[] {
  const rows = [...talk].sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
  return rows.length ? itemsOf("all", rows, seen) : [];
}

function itemsOf(key: string, rows: readonly Row[], seen: number | undefined): Item[] {
  const items: Item[] = [];
  let seenPlaced = seen === undefined || rows[0]!.at <= seen;
  rows.forEach((row, i) => {
    const above = rows[i - 1];
    if (above && above.at - row.at >= SILENCE_MS) items.push({ type: "silence", id: `silence:${row.id}`, ms: above.at - row.at });
    if (!seenPlaced && row.at <= seen!) {
      items.push({ type: "seen", id: `seen:${key}`, at: seen! });
      seenPlaced = true;
    }
    items.push({ type: "row", id: row.id, row });
  });
  if (!seenPlaced) items.push({ type: "seen", id: `seen:${key}`, at: seen! });
  return items;
}

export function receivers(row: Row, names: ReadonlyMap<string, string>): string {
  if (row.to.length > 3) return `${row.to.length} ${row.to.every((to) => to.key) ? "sessions" : "parties"}`;
  return row.to.map((to) => names.get(targetKey(to)) ?? to.name).join(", ");
}

