// What was said, one list by time, newest first; a row that lands above the one being read never moves it.
import type { Board, Party, Row } from "../view.ts";
import { element, itemKeyed, keepStop, type Keyed, reconcile, rove, type RowView } from "./dom.ts";
import { MINUTE, talkItems } from "./model.ts";

/** Rows shown before one press shows the rest. */
const ROWS_MAX = 60;
/** A new row keeps its tint this long; where nothing may move it stands still meanwhile. */
const TINT_MS = 4000;
/** Scrolled less than this, the reader is at the top and new rows push in. */
const READ_FROM = 40;

export type TalkView = { names: ReadonlyMap<string, string>; parties: ReadonlyMap<string, Party>; lit?: string; now: number };

export function talker(list: HTMLElement, side: HTMLElement, fresh: HTMLElement, still: MediaQueryList) {
  const cache = new Map<string, HTMLElement>();
  let known = new Set<string>();
  let painted = false;
  let all = false;
  let count = 0;
  rove(list);
  // The column scrolls by itself beside the board, and with the page below it.
  const scroller = () => (getComputedStyle(side).position === "sticky" ? side : undefined);
  const top = () => scroller()?.scrollTop ?? scrollY;
  const show = () => { fresh.hidden = !count; fresh.textContent = `${count} new ↑`; };
  const onScroll = () => { if (count && top() < READ_FROM) { count = 0; show(); } };
  addEventListener("scroll", onScroll, { passive: true });
  side.addEventListener("scroll", onScroll, { passive: true });
  fresh.addEventListener("click", () => {
    count = 0;
    show();
    (scroller() ?? window).scrollTo({ top: 0, behavior: still.matches ? "auto" : "smooth" });
  });

  function reading(): { el: Element; top: number } | undefined {
    if (top() < READ_FROM) return undefined;
    const inset = scroller() ? side.getBoundingClientRect().top : (document.getElementById("bar")?.getBoundingClientRect().bottom ?? 0);
    const el = [...list.querySelectorAll(".row")].find((row) => row.getBoundingClientRect().bottom > inset);
    return el && { el, top: el.getBoundingClientRect().top };
  }

  let marked: ReturnType<typeof reading> | null = null;
  /** Notes where the reader is before anything above the talk changes height in this pass. */
  function hold(): void { marked = reading(); }

  /** Draws the rows; returns the ones that arrived since the last pass, oldest first, for their dots. */
  function paint(board: Board, seen: number | undefined, view: TalkView): Row[] {
    const place = marked === null ? reading() : marked;
    marked = null;
    const items = talkItems(board.talk, seen);
    const rows = items.filter((item) => item.type === "row").length;
    let shown = items;
    // New rows never push out what is being read, nor the row holding focus; the list is cut again once the reader is back at the top.
    const held = place ? [] : [...cache].filter(([, el]) => el.contains(document.activeElement)).map(([key]) => key);
    const rowIds = items.flatMap((item) => (item.type === "row" ? [item.id] : []));
    const limit = place ? Infinity : Math.max(ROWS_MAX, ...held.map((key) => rowIds.indexOf(key) + 1));
    if (!all && rows > limit) {
      let n = 0;
      shown = items.filter((item) => item.type !== "row" || ++n <= limit);
    }
    const rowView: RowView = { ...view };
    const more: Keyed[] = shown.length < items.length ? [{
      key: "more", sig: String(rows - limit), make: () => {
        const li = element("li", "row more");
        const button = Object.assign(element("button", "link"), { type: "button" as const });
        button.addEventListener("click", () => { all = true; document.dispatchEvent(new Event("board-redraw")); });
        li.append(button);
        return li;
      }, fill: (el) => { el.firstElementChild!.textContent = `${rows - limit} older`; },
    }] : [];
    const els = reconcile(list, [...shown.map((item) => itemKeyed(item, rowView)), ...more], cache);
    const arrived: Row[] = [];
    const landed: HTMLElement[] = [];
    const ids = new Set<string>();
    shown.forEach((item, i) => {
      if (item.type !== "row") return;
      ids.add(item.id);
      // A resumed conversation brings its old rows back: they are not news.
      if (known.has(item.id) || !painted || view.now - item.row.at >= MINUTE) return;
      arrived.push(item.row);
      landed.push(els[i]!);
      const el = els[i]!;
      el.classList.add("in");
      setTimeout(() => el.classList.remove("in"), TINT_MS);
    });
    known = ids;
    painted = true;
    keepStop(list);
    if (place?.el.isConnected) {
      const moved = place.el.getBoundingClientRect().top - place.top;
      if (moved) (scroller() ?? window).scrollBy(0, moved);
      count += landed.filter((el) => el.getBoundingClientRect().bottom <= place.el.getBoundingClientRect().top).length;
      show();
    }
    return arrived.reverse();
  }

  return { hold, paint };
}
