// Cables run in the gaps beside the cards: out of a row's side, along a lane of their own, past a column only between two of its cards.
export type Rect = { left: number; right: number; top: number; bottom: number };
export type Point = { x: number; y: number };
/** A row, and the card it stands in, whose sides its cables leave from. */
export type Box = Rect & { card: Rect };
export type Ground = { cards: readonly Rect[]; width: number; /** One column: every cable runs in the margin left of it. */ slim: boolean };

/** Cards that share this much across stand in one column. */
const SHARE = 20;
/** A lane keeps this far from a card. */
const CLEAR = 12;
const LANE = 12;
const LANE_MIN = 6;
const SLIM_CLEAR = 6;
const SLIM_LANE = 5;
const SLIM_MIN = 4;
const PORT = 9;
const PORT_EDGE = 8;
/** Two runs in one lane end and start this far apart. */
const APART = 8;
const CORNER = 8;
/** Two ends this close are drawn level. */
const LEVEL = 6;
const OVER = 10;
const HALF = 0.5;

type Column = { left: number; right: number; cards: Rect[] };
type Run = { way: Way; from: number; to: number; x: number };
type Way = { a: Box; b: Box; ya: number; yb: number; first: number; last: number; runs: Run[]; gaps: number[] };

function columnsOf(cards: readonly Rect[]): Column[] {
  const out: Column[] = [];
  for (const card of [...cards].sort((a, b) => a.left - b.left || a.top - b.top)) {
    const col = out.at(-1);
    if (col && card.left < col.right - SHARE) { col.cards.push(card); col.right = Math.max(col.right, card.right); }
    else out.push({ left: card.left, right: card.right, cards: [card] });
  }
  for (const col of out) col.cards.sort((a, b) => a.top - b.top);
  return out;
}

const cy = (r: Rect) => (r.top + r.bottom) / 2;

/** Where a cable gets past a column on its way from one height to another: the gap between two cards, or over or under all, that costs least. */
function past({ cards }: Column, from: number, to: number): number {
  const gaps = [cards[0]!.top - OVER, ...cards.slice(1).map((c, i) => (cards[i]!.bottom + c.top) / 2), cards.at(-1)!.bottom + OVER];
  const cost = (y: number) => Math.abs(y - from) + Math.abs(y - to);
  return gaps.reduce((best, y) => (cost(y) < cost(best) ? y : best));
}

/** The heights at which each cable meets its rows: spread over the row, in the order of where they go, so they do not cross at once. */
function spread(ways: readonly Way[], slim: boolean): void {
  const ports = new Map<string, { way: Way; end: "ya" | "yb"; row: Box; to: number }[]>();
  const add = (way: Way, end: "ya" | "yb", row: Box, other: Box, side: string) => {
    const id = `${row.left} ${row.top} ${side}`;
    ports.set(id, [...(ports.get(id) ?? []), { way, end, row, to: cy(other) }]);
  };
  for (const w of ways) {
    add(w, "ya", w.a, w.b, slim ? "left" : "right");
    add(w, "yb", w.b, w.a, slim || w.first !== w.last ? "left" : "right");
  }
  for (const list of ports.values()) {
    list.sort((p, q) => p.to - q.to);
    const gap = Math.min(PORT, (list[0]!.row.bottom - list[0]!.row.top - 2 * PORT_EDGE) / list.length);
    list.forEach((p, i) => { p.way[p.end] = Math.round(cy(p.row) + (i - (list.length - 1) / 2) * gap); });
  }
}

/** Short runs stay near the cards; each takes the first lane where nothing else runs beside it. */
function lanes(runs: readonly Run[], start: number, room: number, [lane, least]: readonly [number, number], out: 1 | -1): void {
  const taken: [number, number][][] = [];
  const at = new Map<Run, number>();
  for (const run of [...runs].sort((p, q) => Math.abs(p.from - p.to) - Math.abs(q.from - q.to))) {
    const [low, high] = [Math.min(run.from, run.to) - APART, Math.max(run.from, run.to) + APART];
    let n = taken.findIndex((t) => t.every(([l, h]) => h <= low || l >= high));
    if (n < 0) n = taken.push([]) - 1;
    taken[n]!.push([low, high]);
    at.set(run, n);
  }
  // With more than fit, the longest go together in the last one, as a trunk.
  const count = Math.max(1, Math.min(taken.length, Math.floor(room / least)));
  const step = Math.min(lane, room / count);
  for (const [run, n] of at) run.x = Math.round(start + out * Math.min(n, count - 1) * step);
}

/** The way of each pair, in the order given; that order, not who spoke last, decides the lanes. */
export function waysOf(pairs: readonly (readonly [Box, Box])[], { cards, width, slim }: Ground): Point[][] {
  const columns = columnsOf(cards);
  const columnOf = (b: Box) => Math.max(0, columns.findIndex((c) => b.card.left >= c.left && b.card.left < c.right));
  const ways = pairs.map(([p, q]): Way & { turned: boolean } => {
    const turned = !slim && columnOf(p) > columnOf(q);
    const [a, b] = turned ? [q, p] : [p, q];
    return { a, b, ya: 0, yb: 0, first: columnOf(a), last: columnOf(b), runs: [], gaps: [], turned };
  });
  spread(ways, slim);
  const gutters = new Map<number, Run[]>();
  const run = (way: Way, gutter: number, from: number, to: number) => {
    const r: Run = { way, from, to, x: 0 };
    way.runs.push(r);
    gutters.set(gutter, [...(gutters.get(gutter) ?? []), r]);
  };
  for (const w of ways) {
    if (slim || w.first === w.last) { run(w, slim ? -1 : w.first, w.ya, w.yb); continue; }
    let y = w.ya;
    for (let c = w.first; c < w.last; c++) {
      if (c + 1 === w.last && Math.abs(y - w.yb) < LEVEL) w.yb = y;
      const next = c + 1 === w.last ? w.yb : past(columns[c + 1]!, y, w.yb);
      run(w, c, y, next);
      if (c + 1 < w.last) w.gaps.push(next);
      y = next;
    }
  }
  for (const [gutter, runs] of gutters) {
    if (slim) { lanes(runs, columns[0]!.left - SLIM_CLEAR, columns[0]!.left - 2 * SLIM_CLEAR, [SLIM_LANE, SLIM_MIN], -1); continue; }
    const from = columns[gutter]!.right;
    const to = columns[gutter + 1]?.left ?? width;
    lanes(runs, from + CLEAR, Math.max(LANE, to - from - 2 * CLEAR), [LANE, LANE_MIN], 1);
  }
  return ways.map((w) => {
    const [xa, xb] = [slim ? w.a.card.left : w.a.card.right, slim || w.first !== w.last ? w.b.card.left : w.b.card.right];
    const points = [{ x: xa, y: w.ya }, ...w.runs.flatMap((r) => [{ x: r.x, y: r.from }, { x: r.x, y: r.to }]), { x: xb, y: w.yb }];
    const way = points.filter((p, i) => { const [u, v] = [points[i - 1], points[i + 1]]; return !u || !v || !((u.x === p.x && p.x === v.x) || (u.y === p.y && p.y === v.y)); });
    return w.turned ? way.reverse() : way;
  });
}

const gap = (p: Point, q: Point) => Math.hypot(q.x - p.x, q.y - p.y);
const TENTHS = 10;
const tenth = (n: number) => Math.round(n * TENTHS) / TENTHS;
const toward = (p: Point, q: Point, by: number): Point => { const d = gap(p, q) || 1; return { x: tenth(p.x + (q.x - p.x) * by / d), y: tenth(p.y + (q.y - p.y) * by / d) }; };

export function roundPath(way: readonly Point[]): string {
  return way.map((p, i) => {
    const [u, v] = [way[i - 1], way[i + 1]];
    if (!u) return `M${p.x} ${p.y}`;
    if (!v) return `L${p.x} ${p.y}`;
    const r = Math.min(CORNER, gap(u, p) * HALF, gap(p, v) * HALF);
    const [s, e] = [toward(p, u, r), toward(p, v, r)];
    return `L${s.x} ${s.y}Q${p.x} ${p.y} ${e.x} ${e.y}`;
  }).join("");
}

const CUT_HIGH = 24;
/** As in the page's styles. */
const CUT_WIDE = 42;
const CUT_SLIM = 34;

/** Where a cable takes its Cut: the middle of its longest run that has room for the word between the cards and the page's edge. shift: how far the button moves off the cable for that. */
export function cutSpot(way: readonly Point[], { cards, width, slim }: Ground): Point & { shift: number } {
  const wide = slim ? CUT_SLIM : CUT_WIDE;
  const spots = way.slice(1).map((q, i) => ({ long: gap(way[i]!, q), x: (way[i]!.x + q.x) / 2, y: (way[i]!.y + q.y) / 2 })).sort((a, b) => b.long - a.long).map(({ x, y }) => {
    const beside = cards.filter((c) => c.top < y + CUT_HIGH * HALF && c.bottom > y - CUT_HIGH * HALF);
    const left = Math.max(0, ...beside.filter((c) => c.right <= x).map((c) => c.right));
    const right = Math.min(width, ...beside.filter((c) => c.left >= x).map((c) => c.left));
    const clear = right - left >= wide;
    const at = clear ? Math.max(left + wide * HALF, Math.min(right - wide * HALF, x)) : Math.max(wide, left + right) * HALF;
    return { x, y, shift: Math.round(at - x), free: clear && !beside.some((c) => c.left < x && c.right > x) };
  });
  const { x, y, shift } = spots.find((s) => s.free) ?? spots[0]!;
  return { x, y, shift };
}
