// Notes the sessions of the owner's machines share: x-note saves one, x-notes finds the best few.
import { randomUUID } from "node:crypto";
import { ShipGangError } from "../../sdk/src/protocol.ts";
import { load, write } from "./store.ts";

type Note = { id: string; at: number; from: string; project: string; text: string; corrects?: string };
const NOTE_MAX = 2000;
const NOTES_KEPT = 2000;
const CORRECTIONS_KEPT = 50;
const FOUND = 5;
const CORRECTIONS_SHOWN = 3;
const ID_SHOWN = 200;
const LABEL_MAX = 80;

// A note is shown to other sessions: no control character but line feed and tab, and no reordering of what they read.
const plain = (s: string) => s.replace(/(?![\n\t])\p{Cc}|[\u202A-\u202E\u2066-\u2069]/gu, "");
const rootOf = (n: Note) => n.corrects ?? n.id;
const lower = (n: Note) => (n.project + "\n" + n.text).toLowerCase();

/** Over the number kept, whole notes go with their corrections, the ones nobody touched longest first: a cut by age
 * alone could drop a note and keep the correction just saved under it. */
function capped(saved: Note[]): Note[] {
  // A note keeps only its newest corrections: corrected thousands of times, it would push every other note out.
  const newer = new Map<string, number>();
  const all = saved.toReversed().filter(n => !n.corrects || newer.set(n.corrects, (newer.get(n.corrects) ?? 0) + 1).get(n.corrects)! <= CORRECTIONS_KEPT).reverse();
  if (all.length <= NOTES_KEPT) return all;
  const groups = new Map<string, { size: number; last: number }>();
  all.forEach((n, i) => {
    const g = groups.get(rootOf(n)) ?? groups.set(rootOf(n), { size: 0, last: 0 }).get(rootOf(n))!;
    g.size++;
    // Its place in the list, not its time: after the clock was set back, the note just saved would be the oldest.
    g.last = i;
  });
  const out = new Set<string>();
  let size = all.length;
  for (const [root, g] of [...groups].sort((a, b) => a[1].last - b[1].last)) {
    // The group just written to never goes.
    if (size <= NOTES_KEPT || out.size === groups.size - 1) break;
    out.add(root);
    size -= g.size;
  }
  return all.filter(n => !out.has(rootOf(n)));
}

/** The note, its last corrections, and for a word none of those has, the newest correction that has it. */
function shownOf(group: Note[], words: string[]): Note[] {
  if (group.length <= 1 + CORRECTIONS_SHOWN) return group;
  const show = new Set([group[0]!, ...group.slice(-CORRECTIONS_SHOWN)]);
  let has = [...show].map(lower).join("\n");
  for (const w of words) {
    const n = has.includes(w) ? undefined : group.findLast(x => lower(x).includes(w));
    if (!n) continue;
    show.add(n);
    has += "\n" + lower(n);
  }
  return group.filter(n => show.has(n));
}

export class Notes {
  private notes: Note[];
  private readonly path: string;
  constructor(path: string) { this.path = path; this.notes = load<Note[]>(path, () => []); }

  /** A correction keeps the note it corrects as written, so a session with an older view never erases a newer note. */
  save(me: string, d: Record<string, unknown>, now: number): { id: string } {
    const text = typeof d.text === "string" ? plain(d.text) : "";
    if (!text.trim() || text.length > NOTE_MAX) throw new ShipGangError("invalid", "A note is 1 to " + NOTE_MAX + " characters.");
    const fixed = d.corrects === undefined ? undefined : this.notes.find(n => n.id === d.corrects);
    if (d.corrects !== undefined && !fixed) throw new ShipGangError("unavailable", "No note has the id " + String(d.corrects).slice(0, ID_SHOWN) + ".");
    const who = plain(String(d.who ?? "")).replace(/\s+/g, " ").trim().slice(0, LABEL_MAX) || "session";
    const id = randomUUID();
    const next = capped([...this.notes, { id, at: now, from: who + "@" + me, project: plain(String(d.project ?? "")).slice(0, LABEL_MAX), text,
      ...(fixed && { corrects: rootOf(fixed) }) }]);
    write(this.path, JSON.stringify(next), true);
    this.notes = next;
    return { id };
  }

  /** The best few notes, each with its corrections: rarest words matched, then newest. */
  find(d: Record<string, unknown>): { notes: Note[][] } {
    const words = [...new Set(String(d.words ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean))];
    if (!words.length) throw new ShipGangError("invalid", "Give words to look for.");
    const groups = new Map<string, Note[]>();
    for (const n of this.notes) (groups.get(rootOf(n)) ?? groups.set(rootOf(n), []).get(rootOf(n))!).push(n);
    const found = [...groups.values()].map(group => {
      const text = group.map(lower).join("\n");
      return { group, has: words.filter(w => text.includes(w)), at: Math.max(...group.map(n => n.at)) };
    }).filter(f => f.has.length);
    // A word most notes have says little, so a long note does not win on common words.
    const times = new Map<string, number>();
    for (const f of found) for (const w of f.has) times.set(w, (times.get(w) ?? 0) + 1);
    const score = (f: { has: string[] }) => f.has.reduce((s, w) => s + 1 / times.get(w)!, 0);
    return { notes: found.sort((a, b) => score(b) - score(a) || b.at - a.at).slice(0, FOUND).map(f => shownOf(f.group, f.has)) };
  }
}
