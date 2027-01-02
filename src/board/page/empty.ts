// What the board says above the sessions: that none runs yet, or which ones to restart. And whether Talk says what it is for.
import type { Board, Party } from "../view.ts";
import { element } from "./dom.ts";

/** More names than this go behind one line. */
const NAMED_MAX = 3;
/** One that just opened needs a moment before it tells the board anything. */
const NEW_MS = 60_000;
const RESUME = "claude --resume";
const KEEPS = "It keeps the conversation.";
const listed = (names: readonly string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** The Claude Code sessions that tell the board nothing until they restart. */
export function restarts() {
  const met = new Map<string, number>();
  let first = true;
  return (parties: readonly Party[], now: number): Party[] => {
    const mute = parties.filter((p) => p.kind === "claude" && !p.live);
    for (const p of mute) if (!met.has(p.key)) met.set(p.key, first ? -Infinity : now);
    first = false;
    return mute.filter((p) => now - met.get(p.key)! >= NEW_MS);
  };
}

/** Nobody talked yet, and here it would show. */
export const unsaid = (board: Board, old: readonly Party[]) => !board.talk.length && board.parties.length > 0 && (!old.length || board.parties.some((p) => p.live));

export function paintEmpty(box: HTMLElement, board: Board, parties: readonly Party[], nameOf: ReadonlyMap<string, string>): void {
  const old = parties.map((p) => nameOf.get(p.key) ?? p.name);
  const none = !board.parties.length && !board.talk.length;
  box.hidden = !none && !old.length;
  // With some heard it is one line, which opens.
  const all = !board.talk.length && !board.parties.some((p) => p.live);
  const sig = JSON.stringify([none, all, old]);
  if (box.hidden || box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  const many = old.length > NAMED_MAX;
  const details = Object.assign(element("details"), { open: Boolean(box.querySelector("details")?.open) });
  if (none) box.replaceChildren(element("strong", "", "No Claude Code session is running yet."), element("p", "", "Start one and it shows here."));
  else if (!all) {
    const how = element("p", "", `Quit ${many ? "each one" : old.length === 1 ? "it" : "them"} in ${many || old.length === 1 ? "its terminal" : "their terminals"}, then run `);
    how.append(element("code", "", RESUME), `. ${KEEPS}`);
    details.append(element("summary", "", old.length === 1 ? `${old[0]} shows its work and messages once it restarts` : `${many ? `${old.length} sessions` : listed(old)} show their work and messages once they restart`), how);
    if (many) details.append(element("p", "", `${listed(old)}.`));
    box.replaceChildren(details);
  } else {
    // What it gives first, then the one thing to do, with the command set apart.
    const which = many ? "each one in its terminal" : `${listed(old)} in ${old.length === 1 ? "its terminal" : "their terminals"}`;
    box.replaceChildren(element("strong", "", "No messages yet."), element("p", "", `To see what your sessions say to each other, quit ${which}, then run`), element("code", "", RESUME), element("p", "", KEEPS));
    if (many) { details.append(element("summary", "", `${old.length} sessions to restart`), element("p", "", `${listed(old)}.`)); box.append(details); }
  }
}
