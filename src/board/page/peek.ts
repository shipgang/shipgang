// A small card beside a session's row or its name on another machine: what the board already knows of it, never more.
import type { Board, Party, Row } from "../view.ts";
import { asksWords, partyLine } from "./cards.ts";
import { element, said } from "./dom.ts";
import { STATE } from "./machines.ts";
import { agoShort, DAY, receivers } from "./model.ts";
import type { Rect } from "./place.ts";
import { LOST, peekOfShare } from "./shares.ts";
import { chipKey, spotOf } from "./zones.ts";

/** Long enough to pass over rows on the way elsewhere, and from a row to its card. */
export const POINT_MS = 200;
const SAID_MAX = 3;
const GAP = 6;
const EDGE = 8;

/**
 * Which card shows. Focus shows one at once, pointing after a moment; the card counts as what it is about, so it can be pointed at.
 * After Escape nothing shows until the person points at or focuses something else.
 */
export function peeker(show: (key: string | undefined) => void) {
  let over: string | undefined, focused: string | undefined, shown: string | undefined;
  let hushed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = () => {
    clearTimeout(timer);
    const next = hushed ? undefined : over ?? focused;
    if (next !== shown) show(shown = next);
  };
  return {
    point(key: string | undefined): void {
      if (key === over) return;
      over = key;
      if (key) hushed = false;
      clearTimeout(timer);
      timer = setTimeout(settle, POINT_MS);
    },
    focus(key: string | undefined): void {
      if (key === focused) return;
      focused = key;
      if (key) hushed = false;
      settle();
    },
    /** A press asks for it now. */
    press(key: string): void { over = key; hushed = false; settle(); },
    /** True when there was a card to close, so the key does nothing else. */
    escape(): boolean {
      if (!shown) return false;
      hushed = true;
      settle();
      return true;
    },
    hushed: () => hushed,
    shown: () => shown,
  };
}

export type PeekWords = { title: string; lines: string[]; said: { head: string; row: Row }[]; none?: string; about?: string };

const clock = (at: number, now: number) => new Date(at).toLocaleString([], { ...(now - at >= DAY && { day: "numeric", month: "short" }), hour: "numeric", minute: "2-digit" });

function lastSaid(key: string, board: Board, names: ReadonlyMap<string, string>, now: number): PeekWords["said"] {
  return board.talk.filter((row) => row.from === key || row.to.some((to) => to.key === key)).sort((a, b) => b.at - a.at).slice(0, SAID_MAX)
    .map((row) => ({ row, head: `${row.from === key ? `to ${receivers(row, names)}` : `from ${names.get(row.from) ?? row.from}`} · ${agoShort(now - row.at)}` }));
}

function sessionWords(party: Party, board: Board, names: ReadonlyMap<string, string>, now: number): PeekWords {
  const since = party.since === undefined ? "" : `, since ${clock(party.since, now)}`;
  const last = lastSaid(party.key, board, names, now);
  return { title: names.get(party.key) ?? party.name, about: party.key, lines: [party.folder ?? party.project, partyLine(party, board, names, now) + since].filter(Boolean), said: last,
    // One whose ShipGang reports nothing may well have talked.
    ...(!last.length && { none: party.live ? "No messages yet" : "Its messages do not show here" }) };
}

/** What the card for this key says; nothing for one that is no longer on the board. */
export function peekWords(key: string, board: Board, names: ReadonlyMap<string, string>, now: number): PeekWords | undefined {
  const row = board.machines?.find((m) => m.key === "m:here")?.shares?.rows.find((r) => peekOfShare(r.id) === key);
  if (row) {
    const party = board.parties.find((p) => p.key === row.party);
    return party ? sessionWords(party, board, names, now) : { title: row.name, lines: [LOST], said: [] };
  }
  for (const m of board.machines ?? []) for (const session of m.sessions) {
    if (chipKey(m.key, session) !== key) continue;
    const contact = board.contacts?.find((c) => spotOf(c) === key);
    const last = contact ? lastSaid(contact.key, board, names, now) : [];
    return { title: session, lines: [`on ${m.name} · ${STATE[m.state]}`, ...(contact?.asks ? [asksWords(contact.asks, now)] : [])], said: last, ...(!last.length && { none: "No messages yet" }) };
  }
  return undefined;
}

/** Beside what it is about while there is room, else over it: the way down a list stays free. */
export function peekAt(at: Rect, size: { w: number; h: number }, view: { w: number; h: number }, beside: boolean): { x: number; y: number } {
  const fit = (v: number, max: number) => Math.max(EDGE, Math.min(max - EDGE, v));
  if (beside) {
    const y = fit(at.top, view.h - size.h);
    if (at.right + GAP + size.w <= view.w - EDGE) return { x: at.right + GAP, y };
    if (at.left - GAP - size.w >= EDGE) return { x: at.left - GAP - size.w, y };
  }
  const x = fit(at.left, view.w - size.w);
  const above = at.top - GAP - size.h;
  return { x, y: above >= EDGE ? above : fit(at.bottom + GAP, view.h - size.h) };
}

export function peekCard(words: (key: string) => PeekWords | undefined, off: () => boolean) {
  const card = element("div", "peek");
  card.id = "peek";
  card.hidden = true;
  card.setAttribute("role", "tooltip");
  document.body.append(card);
  const keyAt = (el: EventTarget | null) => (el instanceof Element ? el.closest<HTMLElement>("[data-peek]")?.dataset.peek : undefined);
  const anchorOf = (key: string) => document.querySelector<HTMLElement>(`#sea [data-peek="${CSS.escape(key)}"]`);
  let described: Element | undefined;
  const hide = () => {
    card.hidden = true;
    described?.removeAttribute("aria-describedby");
    described = undefined;
  };
  const paint = () => {
    const key = who.shown();
    const anchor = key && !off() ? anchorOf(key) : undefined;
    const r = anchor?.getBoundingClientRect();
    const say = key && r?.width && r.bottom > 0 && r.top < innerHeight ? words(key) : undefined;
    if (!key || !anchor || !r || !say) { hide(); return; }
    const sig = JSON.stringify([key, say]);
    if (card.dataset.sig !== sig) {
      card.dataset.sig = sig;
      card.dataset.peek = key;
      if (say.about) card.dataset.about = say.about;
      else delete card.dataset.about;
      card.replaceChildren(element("b", "", say.title), ...say.lines.map((line) => element("small", "", line)),
        ...say.said.map((s) => { const one = element("div", "msg"); one.append(element("small", "", s.head), said(s.row)); return one; }), ...(say.none ? [element("small", "none", say.none)] : []));
    }
    card.hidden = false;
    const spot = peekAt(r, { w: card.offsetWidth, h: card.offsetHeight }, { w: document.documentElement.clientWidth, h: innerHeight }, anchor.matches(".opt"));
    Object.assign(card.style, { left: `${spot.x}px`, top: `${spot.y}px` });
    const field = anchor.querySelector("input") ?? anchor;
    if (field === described) return;
    described?.removeAttribute("aria-describedby");
    described = field;
    field.setAttribute("aria-describedby", card.id);
  };
  const who = peeker(paint);
  let last = { x: -1, y: -1 };
  document.addEventListener("pointermove", (event) => { last = { x: event.clientX, y: event.clientY }; }, { passive: true });
  document.addEventListener("pointerover", (event) => {
    // The card that Escape closed uncovers a row under a pointer that did not move.
    if (who.hushed() && event.clientX === last.x && event.clientY === last.y) return;
    who.point(keyAt(event.target));
  });
  document.documentElement.addEventListener("pointerleave", () => who.point(undefined));
  const onFocus = () => { const at = document.activeElement; who.focus(at?.matches(":focus-visible") ? keyAt(at) : undefined); };
  document.addEventListener("focusin", onFocus);
  // As with the light: a redraw that moves focus to a new copy is no leaving.
  document.addEventListener("focusout", () => queueMicrotask(onFocus));
  document.addEventListener("click", (event) => { const key = (event.target as Element).closest?.("button[data-peek]") && keyAt(event.target); if (key) who.press(key); });
  addEventListener("keydown", (event) => { if (event.key === "Escape" && !card.hidden && who.escape()) { event.preventDefault(); event.stopPropagation(); } }, true);
  addEventListener("scroll", () => { if (!card.hidden) paint(); }, { passive: true, capture: true });
  return { paint };
}
