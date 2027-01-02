// A way round the cards for a line whose plain curve would run behind one: straight runs in the gaps beside them, with round corners.
export type Rect = { left: number; right: number; top: number; bottom: number };
export type Point = { x: number; y: number };
type Run = { across: boolean; at: number; from: number; to: number; wide?: true };
/** What already runs straight, lines and the edges of projects: the next line takes another lane where there is one. */
export type Runs = Run[];

/** A line this close to a card would seem to touch it. */
const TOUCH = 3;
const CHIP_HEIGHT = 40;
/** Between two chips a line has 8 px, between two cards 12: these are the middle of each. */
const NEAR_CHIP = 4;
const NEAR_CARD = 6;
/** Where there is room a line keeps this far away: between a card and its project's edge, the middle. */
const FAR_CHIP = 10;
const FAR_CARD = 11;
/** The middle of the gap between two projects. */
const BETWEEN = 8;
const CLOSE_COST = 1.3;
const SHARED_COST = 4;
const TURN_COST = 60;
const EDGE = 4;
const CORNER = 16;
const SAME = 2.5;
/** A line this close to a project's edge reads as part of it. */
const BESIDE = 5;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

const nearOf = (r: Rect) => (r.bottom - r.top < CHIP_HEIGHT ? NEAR_CHIP : NEAR_CARD);
const farOf = (r: Rect) => (r.bottom - r.top < CHIP_HEIGHT ? FAR_CHIP : FAR_CARD);
export const touches = (r: Rect, p: Point) => p.x > r.left - TOUCH && p.x < r.right + TOUCH && p.y > r.top - TOUCH && p.y < r.bottom + TOUCH;
export const holds = (r: Rect, o: Rect) => r.left <= o.left && r.right >= o.right && r.top <= o.top && r.bottom >= o.bottom;

/** What stands in the way from a to b: not the two themselves, what holds them, nor what they hold. */
export const between = (a: Rect, b: Rect, walls: readonly Rect[]) => walls.filter((w) => !holds(w, a) && !holds(w, b) && !holds(a, w) && !holds(b, w));

const edgesOf = ({ left, right, top, bottom }: Rect): Runs => [
  { across: true, at: top, from: left, to: right, wide: true }, { across: true, at: bottom, from: left, to: right, wide: true },
  { across: false, at: left, from: top, to: bottom, wide: true }, { across: false, at: right, from: top, to: bottom, wide: true },
];
/** A curve between two cards side by side is a straight run like any other. */
export function keepRun(runs: Runs, p: Point, q: Point): void {
  if (Math.abs(p.y - q.y) < SAME) runs.push({ across: true, at: (p.y + q.y) / 2, from: Math.min(p.x, q.x), to: Math.max(p.x, q.x) });
  else if (Math.abs(p.x - q.x) < SAME) runs.push({ across: false, at: (p.x + q.x) / 2, from: Math.min(p.y, q.y), to: Math.max(p.y, q.y) });
}

/** The cheapest first. */
function heap<T extends { cost: number }>() {
  const list: T[] = [];
  const swap = (i: number, j: number) => { const was = list[i]!; list[i] = list[j]!; list[j] = was; };
  return {
    push(item: T): void {
      let i = list.push(item) - 1;
      for (let up = (i - 1) >> 1; i > 0 && list[i]!.cost < list[up]!.cost; i = up, up = (i - 1) >> 1) swap(i, up);
    },
    pop(): T | undefined {
      const top = list[0];
      const last = list.pop();
      if (!list.length || !last) return top;
      list[0] = last;
      for (let i = 0; ;) {
        const [l, r] = [2 * i + 1, 2 * i + 2];
        let least = i;
        if (l < list.length && list[l]!.cost < list[least]!.cost) least = l;
        if (r < list.length && list[r]!.cost < list[least]!.cost) least = r;
        if (least === i) return top;
        swap(i, least);
        i = least;
      }
    },
  };
}

const lanes = (values: number[], max: number) => [...new Set(values.map(Math.round))].filter((v) => v >= EDGE && v <= max - EDGE).sort((a, b) => a - b);

/** walls: everything a line must not run behind or across; zones: the projects, which it may cross but not run along the edge of. */
export type Ground = { walls: readonly Rect[]; zones: readonly Rect[]; width: number; height: number };

/** What a step between two crossings costs for each pixel, going right and going down from each crossing; 0 is shut. Marked once, as a search asks for the same step many times. */
function costs(xs: readonly number[], ys: readonly number[], walls: readonly Rect[], taken: Runs) {
  const [wide, high] = [xs.length, ys.length];
  const at = (i: number, j: number) => i * high + j;
  const right = new Float64Array(wide * high).fill(1);
  const down = new Float64Array(wide * high).fill(1);
  const around = (r: Rect, by: number, cost: number) => {
    for (let i = 0; i < wide && xs[i]! < r.right + by; i++) for (let j = 0; j < high && ys[j]! < r.bottom + by; j++) {
      if (ys[j]! > r.top - by && xs[i + 1]! > r.left - by) right[at(i, j)] = cost;
      if (xs[i]! > r.left - by && ys[j + 1]! > r.top - by) down[at(i, j)] = cost;
    }
  };
  for (const r of walls) around(r, farOf(r) - 1, CLOSE_COST);
  for (const r of taken) {
    const [lines, along, cost] = r.across ? [ys, xs, right] : [xs, ys, down];
    lines.forEach((line, n) => {
      if (Math.abs(r.at - line) >= (r.wide ? BESIDE : SAME)) return;
      for (let m = 0; m + 1 < along.length && along[m]! < r.to; m++) {
        const k = r.across ? at(m, n) : at(n, m);
        // Two runs in one lane make it no dearer than one.
        if (along[m + 1]! > r.from && cost[k]! < SHARED_COST) cost[k]! *= SHARED_COST;
      }
    });
  }
  for (const r of walls) around(r, TOUCH, 0);
  /** From one crossing to the next one beside it. */
  return (i: number, j: number, i2: number, j2: number) => (j === j2 ? right : down)[at(Math.min(i, i2), Math.min(j, j2))]!;
}

/** From the middle of a side of a to the middle of a side of b, or nothing when every way is shut. */
export function wayRound(a: Rect, b: Rect, { walls, zones, width, height }: Ground, runs: Runs): Point[] | undefined {
  const all = [...between(a, b, walls), a, b];
  const mid = (r: Rect) => ({ x: Math.round((r.left + r.right) / 2), y: Math.round((r.top + r.bottom) / 2) });
  const [ma, mb] = [mid(a), mid(b)];
  const beside = (low: "left" | "top", high: "right" | "bottom") => [
    ...all.flatMap((r) => [r[low] - nearOf(r), r[low] - farOf(r), r[high] + nearOf(r), r[high] + farOf(r)]), ...zones.flatMap((r) => [r[low] - BETWEEN, r[high] + BETWEEN])];
  const taken = [...runs, ...zones.flatMap(edgesOf)];
  const xs = lanes([...beside("left", "right"), ma.x, mb.x], width);
  const ys = lanes([...beside("top", "bottom"), ma.y, mb.y], height);
  const door = (r: Rect, m: Point, [dx, dy]: readonly [number, number]) => {
    const edge = { x: dx ? (dx > 0 ? r.right : r.left) : m.x, y: dy ? (dy > 0 ? r.bottom : r.top) : m.y };
    return { edge, i: xs.indexOf(Math.round(edge.x + dx * nearOf(r))), j: ys.indexOf(Math.round(edge.y + dy * nearOf(r))) };
  };
  const costOf = costs(xs, ys, all, taken);
  // Never more than what is left, so the first way that arrives is the cheapest.
  const left = (i: number, j: number) => {
    const [x, y, n] = [xs[i]!, ys[j]!, nearOf(b) + 1];
    return Math.max(0, b.left - n - x, x - b.right - n) + Math.max(0, b.top - n - y, y - b.bottom - n);
  };
  /** cost: spent so far and at least still to come. */
  type State = { i: number; j: number; d: number; spent: number; cost: number; was?: State };
  const queue = heap<State>();
  const idOf = (i: number, j: number, d: number) => (i * ys.length + j) * SIDES.length + d;
  const ends = new Map<number, Point>();
  SIDES.forEach((side, d) => {
    const out = door(a, ma, side);
    if (out.i >= 0 && out.j >= 0 && !all.some((r) => touches(r, { x: xs[out.i]!, y: ys[out.j]! }))) queue.push({ i: out.i, j: out.j, d, spent: 0, cost: left(out.i, out.j) });
    const into = door(b, mb, side);
    // Going in is the way out turned round.
    if (into.i >= 0 && into.j >= 0) ends.set(idOf(into.i, into.j, d ^ 1), into.edge);
  });
  const done = new Set<number>();
  for (let s = queue.pop(); s; s = queue.pop()) {
    const id = idOf(s.i, s.j, s.d);
    if (done.has(id)) continue;
    done.add(id);
    const end = ends.get(id);
    if (end) {
      const points: Point[] = [end];
      let first = s;
      for (let p: State | undefined = s; p; p = p.was) { points.unshift({ x: xs[p.i]!, y: ys[p.j]! }); first = p; }
      points.unshift(door(a, ma, SIDES[first.d]!).edge);
      const way = points.filter((p, i) => { const [u, v] = [points[i - 1], points[i + 1]]; return !u || !v || !((u.x === p.x && p.x === v.x) || (u.y === p.y && p.y === v.y)); });
      way.forEach((p, i) => { const q = way[i + 1]; if (q) keepRun(runs, p, q); });
      return way;
    }
    SIDES.forEach(([dx, dy], d) => {
      if (d === (s.d ^ 1)) return;
      const [i, j] = [s.i + dx, s.j + dy];
      if (!(i in xs) || !(j in ys) || done.has(idOf(i, j, d))) return;
      const cost = costOf(s.i, s.j, i, j);
      if (!cost) return;
      const spent = s.spent + (Math.abs(xs[i]! - xs[s.i]!) + Math.abs(ys[j]! - ys[s.j]!)) * cost + (d === s.d ? 0 : TURN_COST);
      queue.push({ i, j, d, was: s, spent, cost: spent + left(i, j) });
    });
  }
  return undefined;
}

const gap = (p: Point, q: Point) => Math.hypot(q.x - p.x, q.y - p.y);
const toward = (p: Point, q: Point, by: number): Point => { const d = gap(p, q) || 1; return { x: p.x + (q.x - p.x) * by / d, y: p.y + (q.y - p.y) * by / d }; };

export function roundPath(way: readonly Point[]): string {
  return way.map((p, i) => {
    const [u, v] = [way[i - 1], way[i + 1]];
    if (!u) return `M${p.x} ${p.y}`;
    if (!v) return `L${p.x} ${p.y}`;
    const r = Math.min(CORNER, gap(u, p) / 2, gap(p, v) / 2);
    const [s, e] = [toward(p, u, r), toward(p, v, r)];
    return `L${s.x} ${s.y}Q${p.x} ${p.y} ${e.x} ${e.y}`;
  }).join("");
}

/** The middle of its longest run, where its Cut has the most room. */
export function middle(way: readonly Point[]): Point {
  let best: readonly [Point, Point] = [way[0]!, way[1]!];
  way.forEach((p, i) => { const q = way[i + 1]; if (q && gap(p, q) > gap(...best)) best = [p, q]; });
  return { x: (best[0].x + best[1].x) / 2, y: (best[0].y + best[1].y) / 2 };
}
