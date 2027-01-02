// Cables between rows, from where the rows really are, and the dot that runs along one when a message goes.
import { type Box, cutSpot, type Ground, type Rect, roundPath, waysOf } from "./route.ts";
import type { Tie } from "./zones.ts";

export type Route = { a: string; b: string; d: string; cut: ReturnType<typeof cutSpot>; tie: Tie };

const DOT_MS = 900;
/** A cable is this wide at most, however much is said on it. */
const WIDE_MAX = 5;
const WIDE_SLIM = 2;
const FRESH_MINUTES = 5;
const RECENT_MINUTES = 15;
const MINUTE = 60_000;

/** Every card, and the rows asked for with the card each stands in, measured from the board's own corner. */
export function measure(sea: HTMLElement, rows: ReadonlyMap<string, HTMLElement>): { boxes: Map<string, Box>; cards: Rect[] } {
  const o = sea.getBoundingClientRect();
  const on = (el: Element): Rect => { const r = el.getBoundingClientRect(); return { left: r.left - o.left, right: r.right - o.left, top: r.top - o.top, bottom: r.bottom - o.top }; };
  const cards = new Map([...sea.querySelectorAll("[data-card]")].map((el) => [el, on(el)] as const).filter(([, r]) => r.right > r.left && r.bottom > r.top));
  const boxes = new Map<string, Box>();
  for (const [key, el] of rows) {
    const holder = el.isConnected ? el.closest("[data-card]") : null;
    const card = holder && cards.get(holder);
    const r = card && on(el);
    if (r && r.bottom > r.top) boxes.set(key, { ...r, card });
  }
  return { boxes, cards: [...cards.values()] };
}

/** By who they join, whenever they last spoke: each cable takes its lane after the ones before it, so a new message must not change their order. */
export const inOrder = (ties: readonly Tie[]) => [...ties].sort((x, y) => (`${x.a}|${x.b}` < `${y.a}|${y.b}` ? -1 : 1));

export function routesOf(ties: readonly Tie[], boxes: ReadonlyMap<string, Box>, ground: Ground): Route[] {
  const drawn = ties.flatMap((tie) => { const [a, b] = [boxes.get(tie.a), boxes.get(tie.b)]; return a && b ? [{ tie, a, b }] : []; });
  return waysOf(drawn.map(({ a, b }) => [a, b] as const), ground).map((way, i) => ({ a: drawn[i]!.tie.a, b: drawn[i]!.tie.b, d: roundPath(way), cut: cutSpot(way, ground), tie: drawn[i]!.tie }));
}

/** What each cable is drawn with. Wider by how much was said, fainter by how long ago; the one pointed at is drawn in full. */
export function lineLooks(routes: readonly Route[], ties: ReadonlyMap<string, Tie>, view: { lit?: string; now: number; slim: boolean; hue: (tie: Tie) => number }): Record<string, string>[] {
  // Talk first, so a lasting link is drawn over it.
  const order = [...routes].sort((x, y) => Number(x.tie.kind !== "talk") - Number(y.tie.kind !== "talk"));
  return order.map((r) => {
    const tie = ties.get(`${r.a}|${r.b}`) ?? r.tie;
    const age = (view.now - tie.at) / MINUTE;
    const old = tie.kind !== "talk" || age < FRESH_MINUTES ? "" : age < RECENT_MINUTES ? " recent" : " old";
    const wide = view.slim ? WIDE_SLIM : Math.min(WIDE_MAX, Math.round(2 + Math.log2(Math.max(1, tie.n))));
    const lit = view.lit !== undefined && (r.a === view.lit || r.b === view.lit);
    return { class: `${tie.kind}${old}${tie.waiting ? " waiting" : ""}${lit ? " lit" : ""}`, "data-a": r.a, "data-b": r.b, "data-hue": String(view.hue(tie)), "stroke-width": String(wide + (lit ? 1 : 0)), d: r.d };
  });
}

const SVG = "http://www.w3.org/2000/svg";

/** Set one by one and never as markup: a key can hold a name another machine chose. */
export function lineOf(look: Record<string, string>): SVGPathElement {
  const path = document.createElementNS(SVG, "path");
  for (const [name, value] of Object.entries(look)) path.setAttribute(name, value);
  return path;
}

/** A message under way: a dot, and nothing else, runs along its cable. back: from the cable's end to its start. */
export function run(svg: SVGSVGElement, d: string, back: boolean, hue: number): void {
  const dot = document.createElementNS(SVG, "circle");
  dot.setAttribute("class", "dot");
  dot.setAttribute("r", "6");
  dot.dataset.hue = String(hue);
  dot.style.offsetPath = `path("${d}")`;
  svg.append(dot);
  const way = [{ offsetDistance: "0%" }, { offsetDistance: "100%" }];
  dot.animate(back ? way.reverse() : way, { duration: DOT_MS, easing: "ease-in-out", fill: "forwards" }).onfinish = () => dot.remove();
}
