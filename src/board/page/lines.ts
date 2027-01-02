// Lines between cards, from where the cards really are: out of the facing sides in one curve, or round the cards that curve would run behind.
import { between, type Ground, keepRun, middle, type Point, type Rect, roundPath, type Runs, touches, wayRound } from "./route.ts";
import type { Tie } from "./zones.ts";

export type Box = { left: number; right: number; top: number; bottom: number; side: "left" | "mid" | "right" | "zone" };
export type Route = { a: string; b: string; d: string; mid: { x: number; y: number }; tie: Tie };

/** Two cards in one column loop out this far on their open side. */
const LOOP = 48;
const DIP = 24;
/** Closer than this across, the line leaves from the bottom and enters at the top. */
const ACROSS_MIN = 40;
const DRAW_MS = 750;
const FADE_MS = 5200;
const HOLD = 0.6;

/** Cards, chips, buttons and headings: a heading only as wide as its words, as it fills its row. */
const WALLS = "#zones .card, #low .card, #low .pill, #zones .fold .pill, #machines > .zone, #machines > .zone > :not(.pills, .port), #top, #asks > *, #note, #empty";
const WORDS = "#zones h2, #idle h2";

export function groundOf(sea: HTMLElement): Ground {
  const o = sea.getBoundingClientRect();
  const words = [...sea.querySelectorAll(WORDS)].map((el) => { const range = document.createRange(); range.selectNodeContents(el); return range; });
  const on = (all: readonly (Element | Range)[]) => all.map((x) => x.getBoundingClientRect()).filter((r) => r.width && r.height)
    .map((r) => ({ left: r.left - o.left, right: r.right - o.left, top: r.top - o.top, bottom: r.bottom - o.top }));
  return { walls: on([...sea.querySelectorAll(WALLS), ...words]), zones: on([...sea.querySelectorAll("#zones > .zone, #idle, #machines > .zone")]), width: sea.clientWidth, height: sea.scrollHeight };
}

export function boxesOf(origin: HTMLElement, cards: ReadonlyMap<string, HTMLElement>): Map<string, Box> {
  const o = origin.getBoundingClientRect();
  const out = new Map<string, Box>();
  for (const [key, el] of cards) {
    if (!el.isConnected || !el.offsetParent) continue;
    const r = el.getBoundingClientRect();
    out.set(key, { left: r.left - o.left, right: r.right - o.left, top: r.top - o.top, bottom: r.bottom - o.top, side: sideOf(el) });
  }
  return out;
}

export const sideOf = (el: HTMLElement): Box["side"] =>
  el.classList.contains("mach") ? "zone" : el.classList.contains("left") ? "left" : el.classList.contains("hub") ? "mid" : "right";

const cy = (b: Box) => (b.top + b.bottom) / 2;

export function curve(a: Box, b: Box): number[] {
  // Machine zones sit in rows: a line dips under the row, or crosses the gap to the next one.
  if (a.side === "zone" && b.side === "zone") {
    const ax = (a.left + a.right) / 2;
    const bx = (b.left + b.right) / 2;
    if (b.top >= a.bottom || a.top >= b.bottom) {
      const [u, v] = b.top >= a.bottom ? [a, b] : [b, a];
      const m = (v.top - u.bottom) / 2;
      const [ux, vx] = u === a ? [ax, bx] : [bx, ax];
      return [ux, u.bottom, ux, u.bottom + m, vx, v.top - m, vx, v.top];
    }
    const low = Math.max(a.bottom, b.bottom) + DIP;
    return [ax, a.bottom, ax, low, bx, low, bx, b.bottom];
  }
  if (Math.abs(a.left - b.left) < ACROSS_MIN / 2 && Math.abs(a.right - b.right) < ACROSS_MIN / 2) {
    const out = a.side === "left";
    const x = out ? a.right : a.left;
    const d = out ? LOOP : -LOOP;
    return [x, cy(a), x + d, cy(a), x + d, cy(b), x, cy(b)];
  }
  const right = b.left > a.left;
  const x1 = right ? a.right : a.left;
  const x2 = right ? b.left : b.right;
  if (Math.abs(x2 - x1) < ACROSS_MIN || (right ? x2 < x1 : x2 > x1)) {
    const down = b.top > a.top;
    const y1 = down ? a.bottom : a.top;
    const y2 = down ? b.top : b.bottom;
    const ax = (a.left + a.right) / 2;
    const bx = (b.left + b.right) / 2;
    const m = (y2 - y1) / 2;
    return [ax, y1, ax, y1 + m, bx, y2 - m, bx, y2];
  }
  const m = (x2 - x1) / 2;
  return [x1, cy(a), x1 + m, cy(a), x2 - m, cy(b), x2, cy(b)];
}

const at = (p: number[], t: number, axis: number) => {
  const [a, b, c, d] = p.filter((_, j) => j % 2 === axis) as [number, number, number, number];
  const u = 1 - t;
  return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
};
const TENTHS = 10;
const HALF = 0.5;
/** How often along a curve it is looked at: on the longest line less than a card's height apart. */
const LOOKS = 48;
const tenth = (n: number) => Math.round(n * TENTHS) / TENTHS;
export const pathOf = (p: number[]) => `M${tenth(p[0]!)} ${tenth(p[1]!)}C${p.slice(2).map(tenth).join(" ")}`;

/** One curve where nothing stands in its way, else nothing. */
function plain(a: Box, b: Box, walls: readonly Rect[]): { d: string; mid: Point; ends: readonly [Point, Point] } | undefined {
  const p = curve(a, b);
  const inWay = between(a, b, walls);
  const [x1, y1, , , , , x2, y2] = p as [number, number, number, number, number, number, number, number];
  const spots = Array.from({ length: LOOKS }, (_, i) => ({ x: at(p, i / LOOKS, 0), y: at(p, i / LOOKS, 1) }));
  if (spots.some((spot) => inWay.some((w) => touches(w, spot)))) return undefined;
  return { d: pathOf(p), mid: { x: at(p, HALF, 0), y: at(p, HALF, 1) }, ends: [{ x: x1, y: y1 }, { x: x2, y: y2 }] };
}

/** Shut in on every side, the curve behind the cards is still better than no line. */
function round(a: Box, b: Box, ground: Ground, runs: Runs): { d: string; mid: Point } {
  const way = wayRound(a, b, ground, runs);
  return way ? { d: roundPath(way), mid: middle(way) } : plain(a, b, [])!;
}

/** By who they join, whenever they last spoke: each line takes its lane after the ones before it, so a new message must not change their order. */
export const inOrder = (ties: readonly Tie[]) => ties.map((tie) => ({ ...tie, at: 0 })).sort((x, y) => (`${x.a}|${x.b}` < `${y.a}|${y.b}` ? -1 : 1));

export function routesOf(ties: readonly Tie[], boxes: ReadonlyMap<string, Box>, ground: Ground): Route[] {
  const drawn = ties.flatMap((tie) => { const [a, b] = [boxes.get(tie.a), boxes.get(tie.b)]; return a && b ? [{ tie, a, b, line: plain(a, b, ground.walls) }] : []; });
  const runs: Runs = [];
  for (const { line } of drawn) if (line) keepRun(runs, ...line.ends);
  return drawn.map(({ tie, a, b, line }) => { const { d, mid } = line ?? round(a, b, ground, runs); return { a: tie.a, b: tie.b, d, mid, tie }; });
}

const CLASS: Record<Tie["kind"], string> = { talk: "old", link: "tie", wire: "tie", asking: "asking" };

export function linesMarkup(routes: readonly Route[], lit: string | undefined, hueOf: (key: string) => number): string {
  // Talk first, so a lasting link is drawn over it.
  const order = [...routes].sort((x, y) => Number(x.tie.kind !== "talk") - Number(y.tie.kind !== "talk"));
  return order.map((r) => {
    const on = lit !== undefined && (r.a === lit || r.b === lit);
    const cls = `${CLASS[r.tie.kind]}${r.tie.waiting ? " waiting" : ""}${on ? " lit" : ""}`;
    const hue = r.tie.kind === "talk" ? ` data-hue="${hueOf(r.a)}"` : "";
    return `<path class="${cls}" data-a="${r.a}" data-b="${r.b}" d="${r.d}"${hue}/>`;
  }).join("");
}

const SVG = "http://www.w3.org/2000/svg";

/** A message under way: its line draws, a dot runs along it, then the line fades; `landed` runs when the dot arrives. back: it goes from the line's end to its start. */
export function run(svg: SVGSVGElement, d: string, back: boolean, landed: () => void): void {
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("class", "new");
  path.setAttribute("d", d);
  svg.append(path);
  const length = path.getTotalLength();
  path.style.strokeDasharray = String(length);
  path.animate([{ strokeDashoffset: back ? -length : length }, { strokeDashoffset: 0 }], { duration: DRAW_MS, easing: "ease-in-out" });
  path.animate([{ opacity: 1 }, { opacity: 1, offset: HOLD }, { opacity: 0 }], { duration: FADE_MS, fill: "forwards" }).onfinish = () => path.remove();
  const dot = document.createElementNS(SVG, "circle");
  dot.setAttribute("class", "pkt");
  dot.setAttribute("r", "5");
  dot.style.offsetPath = `path("${d}")`;
  svg.append(dot);
  dot.animate([{ offsetDistance: back ? "100%" : "0%" }, { offsetDistance: back ? "0%" : "100%" }], { duration: DRAW_MS, easing: "ease-in-out", fill: "forwards" }).onfinish = () => { dot.remove(); landed(); };
}
