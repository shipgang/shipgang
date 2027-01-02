// A small card beside a session: what it waits for, was asked, does and last said, and the way to its terminal. Of another machine's session only what was said with it here is known.
import type { Board, Party, Row } from "../view.ts";
import { asksWords, partyLine, peekOfParty, RESTART, waitWords, whyNot } from "./cards.ts";
import { element, said } from "./dom.ts";
import { STATE } from "./machines.ts";
import { agoShort, DAY, receivers } from "./model.ts";
import type { Rect } from "./place.ts";
import { chipKey, spotOf, tiesOf } from "./zones.ts";

/** Long enough to pass over rows on the way elsewhere, and from a row to its card. */
export const POINT_MS = 300;
const SAID_MAX = 3;
const GAP = 6;
/** The handle a link starts from stands out of a card's side, and stays free. */
const HANDLE = 12;
const EDGE = 8;
/** Cut lower than this it says too little to leave the next row free. */
const LOW = 200;

/**
 * Which card shows. Focus shows one at once, pointing after a moment; the card counts as what it is about, so it can be pointed at.
 * A press keeps it open until a press elsewhere. After Escape nothing shows until the person points at or focuses something else.
 */
export function peeker(show: (key: string | undefined) => void) {
  let over: string | undefined, focused: string | undefined, kept: string | undefined, shown: string | undefined;
  let hushed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = () => {
    clearTimeout(timer);
    const next = kept ?? (hushed ? undefined : over ?? focused);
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
    press(key: string): void { kept = key; hushed = false; settle(); },
    /** A press elsewhere, or what it is about went out of view. */
    letGo(): void { if (kept) { kept = undefined; settle(); } },
    /** True when there was a card to close, so the key does nothing else. */
    close(): boolean {
      if (!shown) return false;
      kept = undefined;
      hushed = true;
      settle();
      return true;
    },
    hushed: () => hushed,
    kept: () => kept,
    shown: () => shown,
  };
}

/** What a link's cut needs, as its dot on the cable carries it. */
export type Cut = { on: string; a: string; b: string; conversation?: string; app?: string };
/** text: whole words, cut by the card; steps: one line each, the newest first. */
type Part = { head: string; text?: string; steps?: { text: string; on?: true }[] };
export type PeekWords = { title: string; lines: string[]; work?: Part[]; said: { head: string; row: Row }[]; none?: string; note?: string; about?: string;
  /** What it waits for. opens: its terminal opens from here. ties: what it is linked to for good, each with its cut. */
  waits?: string; opens?: true; ties?: { words: string; cut: Cut }[] };

const clock = (at: number, now: number) => new Date(at).toLocaleString([], { ...(now - at >= DAY && { day: "numeric", month: "short" }), hour: "numeric", minute: "2-digit" });

function lastSaid(key: string, board: Board, names: ReadonlyMap<string, string>, now: number): PeekWords["said"] {
  return board.talk.filter((row) => row.from === key || row.to.some((to) => to.key === key)).sort((a, b) => b.at - a.at).slice(0, SAID_MAX)
    .map((row) => ({ row, head: `${row.from === key ? `to ${receivers(row, names)}` : `from ${names.get(row.from) ?? row.from}`} · ${agoShort(now - row.at)}` }));
}

function workParts(party: Party, now: number, told: boolean): Part[] {
  const { asked, answer } = party.work ?? {};
  // The call it waits on is then said already.
  const tools = (party.work?.tools ?? []).filter((t) => !told || !t.on);
  const before = answer && (party.state !== "quiet" || (asked && answer.at < asked.at));
  return [
    ...(asked ? [{ head: `Last asked · ${agoShort(now - asked.at)}`, text: asked.text }] : []),
    ...(tools.length ? [{ head: !tools.some((t) => t.on) ? "Last did" : party.state === "waiting" ? "Waits on" : "Doing now", steps: tools.toReversed() }] : []),
    ...(answer ? [{ head: `${before ? "Answered before" : "Answered"} · ${agoShort(now - answer.at)}`, text: answer.text }] : []),
  ];
}

function tiesOfParty(party: Party, board: Board, names: ReadonlyMap<string, string>, now: number): NonNullable<PeekWords["ties"]> {
  return tiesOf(board, now).filter((t) => t.cut && (t.a === party.key || t.b === party.key)).map((t) => {
    const other = names.get(t.a === party.key ? t.b : t.a) ?? "another session";
    return { words: t.cut!.app ? `${other} may ask it` : t.waiting ? `Linking with ${other}` : `Linked with ${other}`, cut: { a: t.a, b: t.b, ...t.cut! } };
  });
}

function sessionWords(party: Party, board: Board, names: ReadonlyMap<string, string>, now: number): PeekWords {
  const since = party.since === undefined ? "" : `, since ${clock(party.since, now)}`;
  const last = lastSaid(party.key, board, names, now);
  const waits = party.state === "waiting" ? waitWords(party, board.asks.find((a) => a.key === party.key && a.kind !== "pairing")) : "";
  const work = workParts(party, now, Boolean(waits));
  const ties = tiesOfParty(party, board, names, now);
  const claude = party.kind === "claude";
  const heard = claude && party.live;
  // One whose ShipGang reports nothing may well have talked and worked.
  const none = heard ? (work.length ? (last.length ? "" : "No messages yet") : last.length ? "No request seen yet" : "No request or message seen yet")
    : claude ? RESTART : last.length ? "" : party.live ? "No messages yet" : "Its messages do not show here";
  const why = heard || !claude ? whyNot(party) : undefined;
  return { title: names.get(party.key) ?? party.name, about: party.key, lines: [party.folder ?? party.project, partyLine(party, board, names, now) + since].filter(Boolean),
    ...(work.length && { work }), said: last, ...(none && { none }), ...(why && { note: why }),
    ...(waits && { waits }), ...(party.opens && { opens: true as const }), ...(ties.length && { ties }) };
}

/** What the card for this key says; nothing for one that is no longer on the board. */
export function peekWords(key: string, board: Board, names: ReadonlyMap<string, string>, now: number): PeekWords | undefined {
  const own = board.parties.find((p) => peekOfParty(p.key) === key);
  if (own) return sessionWords(own, board, names, now);
  for (const m of board.machines ?? []) for (const session of m.sessions) {
    if (chipKey(m.key, session) !== key) continue;
    const contact = board.contacts?.find((c) => spotOf(c) === key);
    const last = contact ? lastSaid(contact.key, board, names, now) : [];
    return { title: session, lines: [`on ${m.name} · ${STATE[m.state]}`, ...(contact?.asks ? [asksWords(contact.asks, now)] : [])], said: last, ...(!last.length && { none: "No messages yet" }) };
  }
  return undefined;
}

/** Beside what it is about while there is room, else past the row after it: the way down a list stays free; near the bottom over it. h: a tall one is cut and scrolls, not laid over its own row.
 * next: where that row ends. top: where what stays in view ends. */
export function peekAt(at: Rect & { next?: number }, size: { w: number; h: number }, view: { w: number; h: number; top: number }, beside: boolean): { x: number; y: number; h: number } {
  const top = view.top + EDGE;
  const fit = (v: number, min: number, max: number) => Math.max(min, Math.min(max - EDGE, v));
  if (beside && size.h <= view.h - EDGE - top) {
    const y = fit(at.top, top, view.h - size.h);
    if (at.right + GAP + size.w <= view.w - EDGE) return { x: at.right + GAP, y, h: size.h };
    if (at.left - GAP - size.w >= EDGE) return { x: at.left - GAP - size.w, y, h: size.h };
  }
  const x = fit(at.left, EDGE, view.w - size.w);
  const over = at.top - GAP - top;
  const past = at.next ?? at.bottom;
  const low = view.h - past - GAP - EDGE;
  if (low >= Math.min(size.h, LOW)) return { x, y: past + GAP, h: Math.min(size.h, low) };
  if (over >= size.h) return { x, y: at.top - GAP - size.h, h: size.h };
  const under = view.h - at.bottom - GAP - EDGE;
  const h = Math.min(size.h, Math.max(over, under));
  return { x, y: under >= over ? at.bottom + GAP : at.top - GAP - h, h };
}

function partElement(part: Part): HTMLElement {
  const box = element("div", "msg");
  box.append(element("small", "", part.head));
  if (part.text) box.append(element("p", "text", part.text));
  if (part.steps) {
    const list = element("ul", "steps");
    list.append(...part.steps.map((s) => element("li", s.on ? "on" : "", s.text)));
    box.append(list);
  }
  return box;
}

/** A press goes straight to the terminal, as its card shows on pointing already; a finger points at nothing, so its tap shows the card. A key's press has detail 0. */
export const goesThere = (say: PeekWords | undefined, press: { detail: number }, pointer: string) => Boolean(say?.opens) && (press.detail === 0 || pointer !== "touch");

/** off: nothing shows, as during a drag or while a box is open. open: a session's terminal. cut: asks about a link, on the row it is on. */
export type PeekHost = { words: (key: string) => PeekWords | undefined; off: () => boolean; open: (key: string) => void; cut: (cut: Cut, row: string) => void };

export function peekCard(host: PeekHost) {
  const card = element("div", "peek");
  card.id = "peek";
  card.hidden = true;
  card.setAttribute("role", "dialog");
  document.body.append(card);
  const keyAt = (el: EventTarget | null) => (el instanceof Element ? el.closest<HTMLElement>("[data-peek]")?.dataset.peek : undefined);
  const anchorOf = (key: string) => document.querySelector<HTMLElement>(`#sea [data-peek="${CSS.escape(key)}"]`);
  const press = (text: string, cls: string, f: string, on: () => void) => {
    const b = Object.assign(element("button", cls, text), { type: "button" as const });
    b.dataset.f = f;
    b.addEventListener("click", on);
    return b;
  };
  const close = () => {
    const key = who.shown();
    // Focus that was in the card goes back to its row; the row does not open it again.
    if (key && card.contains(document.activeElement)) anchorOf(key)?.focus();
    return who.close();
  };
  const fill = (key: string, say: PeekWords) => {
    const focused = card.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.f : undefined;
    const shut = press("×", "close", "close", close);
    shut.setAttribute("aria-label", "Close");
    const ties = (say.ties ?? []).map(({ words, cut }) => {
      const line = element("p", "tied", words);
      const b = press("Cut", "link", `cut:${cut.a}|${cut.b}`, () => { who.close(); host.cut(cut, say.about!); });
      b.setAttribute("aria-label", `Cut: ${words}`);
      line.append(" ", b);
      return line;
    });
    const sub = say.lines.map((line) => element("small", "", line));
    card.replaceChildren(shut, element("b", "", say.title), ...sub, ...(say.waits ? [element("p", "waits", say.waits)] : []),
      ...(say.opens ? [press("Open its terminal", "btn", "open", () => { who.close(); host.open(say.about!); })] : []), ...ties, ...(say.work ?? []).map(partElement),
      ...say.said.map((s) => { const one = element("div", "msg"); one.append(element("small", "", s.head), said(s.row)); return one; }), ...[say.none, say.note].flatMap((words) => (words ? [element("small", "none", words)] : [])));
    card.dataset.peek = key;
    card.setAttribute("aria-label", say.title);
    if (say.about) card.dataset.about = say.about;
    else delete card.dataset.about;
    if (focused) card.querySelector<HTMLElement>(`[data-f="${CSS.escape(focused)}"]`)?.focus();
  };
  let described: Element | undefined;
  const describe = (el?: Element) => {
    if (el === described) return;
    described?.removeAttribute("aria-describedby");
    described = el;
    el?.setAttribute("aria-describedby", card.id);
  };
  const paint = () => {
    const key = who.shown();
    const anchor = key && !host.off() ? anchorOf(key) : undefined;
    const row = anchor?.closest<HTMLElement>(".party") ?? anchor;
    const r = row?.getBoundingClientRect();
    const top = Math.max(0, document.getElementById("bar")?.getBoundingClientRect().bottom ?? 0);
    const say = key && r?.width && r.bottom > top && r.top < innerHeight ? host.words(key) : undefined;
    if (!key || !anchor || !r || !say) {
      card.hidden = true;
      describe();
      who.letGo();
      return;
    }
    const sig = JSON.stringify([key, say]);
    if (card.dataset.sig !== sig) { card.dataset.sig = sig; fill(key, say); }
    card.classList.toggle("kept", who.kept() !== undefined);
    card.hidden = false;
    card.style.maxHeight = "";
    const own = anchor.matches(".party .t");
    const next = row?.nextElementSibling?.getBoundingClientRect();
    const at = { left: own ? r.left - HANDLE : r.left, right: own ? r.right + HANDLE : r.right, top: r.top, bottom: r.bottom, ...(next?.height && next.top >= r.bottom - 1 && { next: next.bottom }) };
    const spot = peekAt(at, { w: card.offsetWidth, h: card.offsetHeight }, { w: document.documentElement.clientWidth, h: innerHeight, top }, anchor.matches(".chip, .party .t") && !anchor.closest(".solo"));
    Object.assign(card.style, { left: `${spot.x}px`, top: `${spot.y}px`, maxHeight: `${spot.h}px` });
    describe(anchor.querySelector("input") ?? anchor);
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
  let pointer = "";
  document.addEventListener("pointerdown", (event) => { pointer = event.pointerType; if (!card.contains(event.target as Node) && keyAt(event.target) !== who.kept()) who.letGo(); });
  document.addEventListener("click", (event) => {
    const key = (event.target as Element).closest?.("button[data-peek]") && keyAt(event.target);
    if (!key) return;
    const say = host.words(key);
    if (goesThere(say, event, pointer)) { who.close(); host.open(say!.about!); return; }
    who.press(key);
    paint();
    // By keyboard the press goes on in the card.
    if (!event.detail) (card.querySelector<HTMLElement>(".btn") ?? card.querySelector<HTMLElement>(".close"))?.focus();
  });
  // It stands at the end of the page, where Tab would leave the board.
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const all = [...card.querySelectorAll<HTMLElement>("button")].filter((b) => b.offsetParent);
    if (document.activeElement !== (event.shiftKey ? all[0] : all.at(-1))) return;
    event.preventDefault();
    close();
  });
  addEventListener("keydown", (event) => { if (event.key === "Escape" && !card.hidden && close()) { event.preventDefault(); event.stopPropagation(); } }, true);
  addEventListener("scroll", () => { if (!card.hidden) paint(); }, { passive: true, capture: true });
  return { paint };
}
