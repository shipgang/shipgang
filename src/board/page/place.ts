// Where a line over the board goes: near the card it is about, and never over one with something to press.
export type Rect = { left: number; top: number; right: number; bottom: number };
type Point = { x: number; y: number };
type Size = { w: number; h: number };

const GAP = 8;

const over = (p: Point, s: Size, r: Rect) => p.x < r.right && p.x + s.w > r.left && p.y < r.bottom && p.y + s.h > r.top;
const inside = (p: Point, s: Size, r: Rect) => p.x >= r.left && p.y >= r.top && p.x + s.w <= r.right && p.y + s.h <= r.bottom;
const far = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** The place nearest to `want` in `room` that is over none of `keep`. */
function freeSpot(want: Point, size: Size, room: Rect, keep: readonly Rect[]): Point | undefined {
  const near = keep.filter((r) => over({ x: room.left, y: room.top }, { w: room.right - room.left, h: room.bottom - room.top }, r));
  const xs = [want.x, room.left, room.right - size.w, ...near.flatMap((r) => [r.right + GAP, r.left - GAP - size.w])];
  const ys = [want.y, room.top, room.bottom - size.h, ...near.flatMap((r) => [r.bottom + GAP, r.top - GAP - size.h])];
  let best: Point | undefined;
  for (const x of xs) for (const y of ys) {
    const p = { x, y };
    if (inside(p, size, room) && (!best || far(p, want) < far(best, want)) && !near.some((r) => over(p, size, r))) best = p;
  }
  return best;
}

const rectsOf = (sea: HTMLElement, pop: HTMLElement, sel: string): Rect[] =>
  [...sea.querySelectorAll<HTMLElement>(sel)].filter((el) => !pop.contains(el)).map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0);
/** Cards that ask something or hold buttons, and the card that is open over the board. */
const PRESSED = "#top, .ask, .mach, .alone, .invite";
const SESSIONS = ".card, .zone h2, .pill, .link-row";

export function placer(pop: HTMLElement) {
  let stood: { sig: string | undefined; x: number; y: number } | undefined;
  return {
    forget(): void { stood = undefined; },
    at(anchor: HTMLElement | undefined): void {
      const sea = pop.offsetParent as HTMLElement | null;
      if (!sea) return;
      const o = sea.getBoundingClientRect();
      const size = { w: Math.min(pop.offsetWidth, sea.clientWidth - 2 * GAP), h: pop.offsetHeight };
      const room = { left: o.left + GAP, right: o.left + sea.clientWidth - GAP, top: GAP, bottom: innerHeight - GAP };
      const pressed = rectsOf(sea, pop, PRESSED);
      const { sig } = pop.dataset;
      // It stays where it is while the board moves under it, unless it would then lie over something to press.
      if (stood) {
        const p = { x: o.left + stood.x, y: o.top + stood.y };
        if (!pressed.some((r) => over(p, size, r)) && (stood.sig === sig || inside(p, size, room))) { stood.sig = sig; return; }
      }
      const r = (anchor ?? document.getElementById("top"))?.getBoundingClientRect();
      if (!r) return;
      const want = { x: Math.max(room.left, Math.min(room.right - size.w, r.left)), y: r.bottom + GAP };
      const spot = freeSpot(want, size, room, [...pressed, ...rectsOf(sea, pop, SESSIONS)]) ?? freeSpot(want, size, room, pressed)
        // A narrow panel may show nothing but cards: then over their words, not over what they ask or a button.
        ?? freeSpot(want, size, room, rectsOf(sea, pop, "#top, .ask, .invite, button, input, summary, label")) ?? want;
      stood = { sig, x: spot.x - o.left, y: spot.y - o.top };
      pop.style.left = `${stood.x}px`;
      pop.style.top = `${stood.y}px`;
    },
  };
}
