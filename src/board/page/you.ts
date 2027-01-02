// The box under the head with everything that waits for the person; once nobody answers the page, what to do about that stands there instead.
import { element, reconcile } from "./dom.ts";
import type { Waiting } from "./asks.ts";

/** While the pointer is over the board its rows come and go this much later at most: what is aimed at would move. */
const HOLD_MS = 5000;
const NARROW_MAX = 2;

export type YouUi = { you: HTMLElement; asks: HTMLElement; moreAsks: HTMLElement; note: HTMLElement };

export function youBox(ui: YouUi, narrow: MediaQueryList, redraw: () => void) {
  const cache = new Map<string, HTMLElement>();
  /** In a narrow page, whether every ask is shown and not only the first few. */
  let whole = false;
  let over = false;
  let pressed = -Infinity;
  let pressedAsk: Element | null = null;
  let drawn: readonly Waiting[] | undefined;
  let held: { timer: ReturnType<typeof setTimeout>; due?: true } | undefined;
  const aim = (on: boolean) => { over = on; if (!on && held) redraw(); };
  document.addEventListener("pointerover", (event) => {
    const at = event.target as Element;
    const ask = at.closest?.(".ask");
    // On to the next one: that must hold still again.
    if (ask && ask !== pressedAsk) pressed = -Infinity;
    aim(event.pointerType === "mouse" && Boolean(at.closest?.("main, #you, .peek")));
  });
  document.documentElement.addEventListener("pointerleave", () => aim(false));
  // What the person answers here goes when it is answered.
  ui.you.addEventListener("click", (event) => { pressed = Date.now(); pressedAsk = (event.target as Element).closest(".ask"); });
  ui.moreAsks.addEventListener("click", () => { whole = !whole; redraw(); });

  /** The rows to draw: these, or the ones from before for a while longer. */
  function settle(all: readonly Waiting[], now: number): readonly Waiting[] {
    const same = drawn && drawn.length === all.length && drawn.every((d) => all.some((a) => a.key === d.key));
    if (drawn && !same && over && now - pressed > HOLD_MS && !held?.due) {
      held ??= { timer: setTimeout(() => { held!.due = true; redraw(); }, HOLD_MS) };
      return drawn.map((d) => all.find((a) => a.key === d.key) ?? d);
    }
    clearTimeout(held?.timer);
    held = undefined;
    return all;
  }

  return {
    at: (key: string) => cache.get(key),
    /** With nothing waiting the box is gone. */
    paint(waiting: readonly Waiting[], now: number, lost: boolean): void {
      const all = settle(waiting, now);
      drawn = all;
      ui.you.hidden = lost || !all.length;
      // A narrow page keeps its room for the sessions: the oldest whole, one more in short, the rest behind a press.
      const few = narrow.matches && !whole;
      const more = all.length - NARROW_MAX;
      ui.you.classList.toggle("few", few);
      ui.moreAsks.hidden = !narrow.matches || more <= 0;
      const words = few ? `+${more} more` : "Fewer";
      if (ui.moreAsks.textContent !== words) ui.moreAsks.textContent = words;
      ui.moreAsks.setAttribute("aria-expanded", String(!few));
      const one = all.length === 1;
      const what = all.every((a) => a.session) ? ` session${one ? "" : "s"}` : "";
      const text = `${all.length}${what} wait${one ? "s" : ""} for you`;
      const count = ui.you.querySelector("small")!;
      if (count.textContent !== text) count.textContent = text;
      reconcile(ui.asks, few ? all.slice(0, NARROW_MAX) : all, cache);
    },
    /** says: why nobody answers, and what to do; from: how old what the page still shows is. */
    lost(says: string | undefined, from: string): void {
      document.body.classList.toggle("lost", Boolean(says));
      ui.note.hidden = !says;
      if (says && ui.note.textContent !== says + from) ui.note.replaceChildren(element("b", "", says), from);
    },
  };
}
