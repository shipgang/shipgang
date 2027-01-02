// Linking by drag, with the page's own pointer events as t3code's map does, or by pressing the handle and picking with the keyboard.
// Both end in one drop; a lasting link is cut by pressing its end, pulling it off, or Delete on it.
import type { Board, Machine, Party } from "../view.ts";
import { reach, type Reach } from "./acts.ts";
import { element } from "./dom.ts";
import { ADD } from "./invite.ts";
import { curve, pathOf, sideOf, type Box } from "./lines.ts";

/** Under this a press is a press, so a shaky click still picks by keyboard's way. */
const DRAG_PX = 5;
const PULL_PX = 28;
// Less than this between press and let go is a click, which cuts as Enter does.
const CLICK_PX = 4;
const TIP_GAP = 6;
/** The tip sits below and right of the pointer, clear of the finger or cursor. */
const NEAR_X = 12;
const NEAR_Y = 8;
const BEND_MIN = 36;
/** Long enough to pass over a group on the way elsewhere. */
const HOLD_MS = 450;
const ARROWS: Record<string, readonly [number, number] | undefined> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
const near = (event: PointerEvent) => ({ x: event.clientX + NEAR_X, y: event.clientY + NEAR_Y });
const boxOf = (el: HTMLElement): Box => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, side: sideOf(el) }; };

/** The middle of the side of r that faces x, with the way out of that side. A point in r's own column gets the side facing the board's
 * middle, where lasting lines run: leaving by the top or bottom would cross the cards stacked above and below. */
function edge(r: DOMRect, x: number, middle: number): { x: number; y: number; ux: number } {
  const out = x < r.left || x > r.right ? x > r.right : r.left + r.width / 2 < middle;
  return { x: out ? r.right : r.left, y: r.top + r.height / 2, ux: out ? 1 : -1 };
}

/** What a tip says holds while its element is on the page and still says it: one that went sends no event to hide it. */
export const tipHolds = (from: { el: Pick<HTMLElement, "isConnected" | "dataset" | "getClientRects">; tip: string | undefined }) =>
  from.el.isConnected && from.el.getClientRects().length > 0 && from.el.dataset.tip === from.tip;

export type Drop = Exclude<Reach, { why: string }>;
type Spot = Reach | { act: "unfold"; words: string };

export type LinkHost = {
  board(): Board | undefined;
  name(key: string): string;
  /** A request is out: no new one starts until it is answered. */
  busy(): boolean;
  drop(from: Party, to: Party, drop: Drop): void;
  /** A group held over, or picked: its sessions come out, the drag goes on. */
  unfold(key: string): void;
  /** This machine's port let go on a found machine. */
  connect(to: Machine): void;
  /** sure: pulled off its line, which nobody does by mistake; anything else is asked about. */
  cut(el: HTMLElement, sure: boolean): void;
};

export function linker(box: HTMLElement, fenced: readonly HTMLElement[], host: LinkHost) {
  const bar = element("div", "pickbar");
  bar.hidden = true;
  const layer = element("div", "picks");
  layer.hidden = true;
  box.prepend(bar);
  box.append(layer);
  const tip = element("div", "linktip");
  tip.hidden = true;
  tip.setAttribute("role", "tooltip");
  tip.id = "linktip";
  const ghost = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  ghost.classList.add("ghost");
  ghost.setAttribute("aria-hidden", "true");
  const beam = document.createElementNS("http://www.w3.org/2000/svg", "path");
  ghost.append(beam);
  ghost.style.display = "none";
  document.body.append(tip, ghost);
  const picks = new Map<string, HTMLButtonElement>();
  let pick: { from: string; keys: boolean } | undefined;
  let held: { key: string; timer: ReturnType<typeof setTimeout> } | undefined;
  let drag: { id: number; x: number; y: number; moved: boolean; from: string } | undefined;
  let pull: { id: number; x: number; y: number; el: HTMLElement; pulled: boolean; moved: boolean } | undefined;
  let pulledFrom: HTMLElement | undefined;
  let swallow = false;
  let tipped: Parameters<typeof tipHolds>[0] | undefined;

  const party = (key: string) => host.board()?.parties.find((p) => p.key === key);
  const named = (p: Party) => host.name(p.key);
  const reachOf = (from: Party, to: Party) => reach(from, to, host.board()?.pairs ?? [], named);
  const say = (text: string) => { const line = bar.querySelector(".say"); if (line) line.textContent = text; };
  const machine = (key: string) => host.board()?.machines?.find((m) => m.key === key);
  const machineDrag = () => pick?.from === "m:here";
  /** Another machine's session has its name on its chip only. */
  const called = (key: string) => box.querySelector<HTMLElement>(`[data-chip="${CSS.escape(key)}"]`)?.firstChild?.textContent ?? host.name(key);
  const gripOf = (key: string) => box.querySelector<HTMLElement>(key === "m:here" ? "[data-machine-grip]" : `[data-grip="${CSS.escape(key)}"]`);

  function show(text: string, near: HTMLElement | { x: number; y: number }): void {
    tipped = near instanceof HTMLElement ? { el: near, tip: near.dataset.tip } : undefined;
    tip.textContent = text;
    tip.hidden = false;
    const r = near instanceof HTMLElement ? near.getBoundingClientRect() : { left: near.x, bottom: near.y + NEAR_X, top: near.y };
    const w = tip.offsetWidth;
    tip.style.left = `${Math.max(4, Math.min(innerWidth - w - 4, r.left))}px`;
    const below = r.bottom + TIP_GAP;
    tip.style.top = `${below + tip.offsetHeight > innerHeight ? r.top - tip.offsetHeight - TIP_GAP : below}px`;
  }
  const hide = () => { tip.hidden = true; tipped = undefined; };

  /** Everything a drop can land on, with where it is: also groups, and what only says why it takes none. */
  function spots(): { key: string; el: HTMLElement }[] {
    const out: { key: string; el: HTMLElement }[] = [];
    const sel = machineDrag() ? "#machines > .zone[data-key]" : "#zones .card[data-key], #idle .card[data-key], [data-more][aria-expanded=false], #machines [data-chip]";
    for (const el of box.querySelectorAll<HTMLElement>(sel)) {
      const key = el.dataset.key ?? el.dataset.project ?? el.dataset.chip;
      if (key && el.offsetParent) out.push({ key, el });
    }
    return out;
  }

  /** What letting go here does: for this machine's port, connecting to a found one. */
  function reachTo(key: string): Spot {
    if (machineDrag()) {
      const m = machine(key);
      if (!m || key === "m:here") return { why: "That is this machine." };
      if (machine("m:here")?.waits) return { why: "No session here can do that now. Try again in a moment." };
      if (m.acts.includes("machine-invite")) return { act: "introduce", words: `Invite ${m.name}` };
      if (m.acts.includes("machine-join")) return { act: "introduce", words: `Connect this machine to ${m.name}` };
      return { why: m.state === "blocked" ? `You blocked ${m.name}: unblock it first.` : m.hosts && machine("m:here")?.state === "alone" ? `Press Invite on ${m.name}.` : m.inviter ? `${m.inviter} can invite it.` : m.invited?.state === "open" ? `Waiting for ${m.name} to press Accept.`
        : m.state === "found" ? `It is on another Tailscale account: press ${ADD} there and paste what it shows here.` : "It is already one of these machines." };
    }
    const from = party(pick!.from);
    const to = party(key);
    if (from && to) return reachOf(from, to);
    const more = box.querySelector<HTMLElement>(`[data-project="${CSS.escape(key)}"]`)?.dataset.more;
    if (more) return { act: "unfold", words: more };
    if (!from || host.board()?.apps?.some((a) => a.key === key)) return { why: "An app asks to pair by itself; it cannot be linked from here." };
    return { why: `it needs no link. Tell ${named(from)} what to ask it.` };
  }

  function paint(): void {
    if (tipped && !tipHolds(tipped)) hide();
    const board = host.board();
    const from = pick && (machineDrag() ? machine(pick.from) : party(pick.from));
    if (!pick || !board || !from) { if (pick) end(false); return; }
    const origin = box.getBoundingClientRect();
    const seen = new Set<string>();
    for (const { key, el } of spots()) {
      if (seen.has(key)) continue;
      seen.add(key);
      const result = reachTo(key);
      let button = picks.get(key);
      if (!button) {
        button = element("button", "pick");
        button.type = "button";
        button.dataset.pick = key;
        picks.set(key, button);
        layer.append(button);
      }
      const r = el.getBoundingClientRect();
      const can = !("why" in result);
      const self = key === from.key;
      button.className = `pick ${self ? "self" : can ? "can" : "no"}`;
      Object.assign(button.style, { left: `${r.left - origin.left}px`, top: `${r.top - origin.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      const words = "why" in result ? `${called(key)}: ${result.why}` : result.words;
      button.dataset.tip = words;
      button.setAttribute("aria-label", can ? words : `${called(key)}: not this one. ${"why" in result ? result.why : ""}`);
      if (can) button.removeAttribute("aria-disabled");
      else button.setAttribute("aria-disabled", "true");
      button.tabIndex = self ? -1 : 0;
    }
    for (const [key, button] of picks) if (!seen.has(key)) { button.remove(); picks.delete(key); }
  }

  function start(from: string, keys: boolean): void {
    pick = { from, keys };
    const name = host.name(from);
    bar.replaceChildren(
      element("span", "say", machineDrag() ? (keys ? "Connect this machine: pick a machine, then press Enter." : "Connect this machine: let go on a machine.")
        : keys ? `Link ${name}: press a session, or pick one with the arrows and press Enter.` : `Link ${name}: let go on a session.`),
      Object.assign(element("button", "stop", "Stop"), { type: "button" }),
    );
    // By mouse the label at the target says it all; the bar is for picking by keyboard.
    bar.hidden = !keys;
    layer.hidden = false;
    box.classList.add("picking");
    // Only the picks and the bar take focus while picking by keyboard, so Tab walks the choices and nothing else.
    if (keys) for (const el of fenced) el.inert = true;
    paint();
    if (keys) (layer.querySelector<HTMLElement>(".pick.can") ?? layer.querySelector<HTMLElement>(".pick.no") ?? bar.querySelector<HTMLElement>(".stop"))?.focus();
  }

  /** A group held over while dragging opens; passed over, it stays shut. */
  function hold(key: string | undefined): void {
    if (held?.key === key) return;
    clearTimeout(held?.timer);
    held = undefined;
    if (!key) return;
    const result = reachTo(key);
    if (!("why" in result) && result.act === "unfold") held = { key, timer: setTimeout(() => { held = undefined; if (drag && pick) host.unfold(key); }, HOLD_MS) };
  }

  function end(refocus: boolean): void {
    hold(undefined);
    const from = pick?.from;
    // A redraw leaves the machines alone during a pick, so what changed meanwhile shows now.
    if (pick) queueMicrotask(() => document.dispatchEvent(new Event("board-redraw")));
    pick = undefined;
    drag = undefined;
    for (const el of fenced) el.inert = false;
    bar.hidden = true;
    layer.hidden = true;
    layer.replaceChildren();
    picks.clear();
    box.classList.remove("picking");
    ghost.style.display = "none";
    hide();
    if (refocus && from) gripOf(from)?.focus();
  }

  function choose(key: string): void {
    if (!pick) return;
    const result = reachTo(key);
    if ("why" in result) { say(`${called(key)}: ${result.why}`); return; }
    if (result.act === "unfold") {
      const had = new Set(picks.keys());
      host.unfold(key);
      [...picks].find(([k, b]) => !had.has(k) && b.classList.contains("can"))?.[1].focus();
      return;
    }
    if (machineDrag()) { const m = machine(key)!; end(false); host.connect(m); return; }
    const from = party(pick.from);
    const to = party(key);
    if (!from || !to) return;
    end(false);
    host.drop(from, to, result as Drop);
  }

  const over = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<HTMLElement>(".pick")?.dataset.pick;

  box.addEventListener("pointerdown", (event) => {
    const el = (event.target as HTMLElement).closest<HTMLElement>(".port:not(.off)");
    if (!el || event.button !== 0 || host.busy()) return;
    event.preventDefault();
    el.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, from: el.dataset.grip ?? el.dataset.machineGrip! };
  });
  box.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_PX) return;
      drag.moved = true;
      start(drag.from, false);
      ghost.style.display = "";
    }
    const key = over(event.clientX, event.clientY);
    const hit = key ? picks.get(key) : undefined;
    const ownEl = gripOf(drag.from)?.closest<HTMLElement>(".card, .zone");
    const hitEl = key ? spots().find((s) => s.key === key)?.el : undefined;
    // Over a card the ghost is a plain curve to it: finding the way round is too dear at each move.
    // Elsewhere it leaves the side of its card facing the pointer, so it never crosses that card or its neighbours' names.
    if (ownEl && hitEl) {
      // Measured on the board and drawn on the window, as the drag may scroll it.
      const o = box.getBoundingClientRect();
      const on = (el: HTMLElement): Box => { const b = boxOf(el); return { left: b.left - o.left, right: b.right - o.left, top: b.top - o.top, bottom: b.bottom - o.top, side: b.side }; };
      beam.setAttribute("d", pathOf(curve(on(ownEl), on(hitEl))));
      beam.setAttribute("transform", `translate(${o.left} ${o.top})`);
    }
    else {
      const o = box.getBoundingClientRect();
      beam.removeAttribute("transform");
      const a = ownEl ? edge(ownEl.getBoundingClientRect(), event.clientX, o.left + o.width / 2) : { x: drag.x, y: drag.y, ux: 0 };
      const bend = Math.max(BEND_MIN, Math.abs(event.clientX - a.x) / 2);
      beam.setAttribute("d", `M${a.x} ${a.y}C${a.x + a.ux * bend} ${a.y} ${event.clientX} ${event.clientY} ${event.clientX} ${event.clientY}`);
    }
    for (const [k, button] of picks) button.classList.toggle("over", k === key);
    hold(key);
    const group = key ? box.querySelector(`[data-more][data-project="${CSS.escape(key)}"]`) : undefined;
    const tipWords = key ? picks.get(key)?.dataset.tip : undefined;
    const words = tipWords && group ? `${tipWords}: hold here` : tipWords;
    if (words && hit) show(words, hit);
    else show(machineDrag() ? "Let go on a machine" : "Let go on a session to link it", near(event));
  });
  const release = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return;
    const moved = drag.moved;
    drag = undefined;
    if (!moved) return;
    swallow = true;
    const key = event.type === "pointerup" ? over(event.clientX, event.clientY) : undefined;
    const result = key && pick ? reachTo(key) : undefined;
    // Let go before the group opened: it opens, and the pick goes on by press.
    if (result && !("why" in result) && result.act === "unfold") { hold(undefined); ghost.style.display = "none"; hide(); start(pick!.from, true); }
    if (key && result && !("why" in result)) choose(key);
    else end(false);
  };
  box.addEventListener("pointerup", release);
  box.addEventListener("pointercancel", release);

  document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    if (swallow) { swallow = false; if (target.closest(".port")) { event.stopPropagation(); return; } }
    const gripEl = target.closest<HTMLElement>(".port");
    if (gripEl) {
      event.stopPropagation();
      if (gripEl.classList.contains("off")) { show(gripEl.dataset.tip!, gripEl); return; }
      if (host.busy()) { show("Wait for the answer to the last one first.", gripEl); return; }
      const from = gripEl.dataset.grip ?? gripEl.dataset.machineGrip!;
      if (pick?.from === from) end(true);
      else start(from, true);
      return;
    }
    if (!pick) return;
    const chosen = target.closest<HTMLElement>(".pick");
    if (chosen) { event.stopPropagation(); if (chosen.classList.contains("can")) choose(chosen.dataset.pick!); else say(chosen.dataset.tip!); return; }
    if (target.closest(".stop") || !target.closest(".pickbar")) { event.stopPropagation(); end(true); }
  }, true);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && pick) { event.preventDefault(); end(true); return; }
    if (pick?.keys && ARROWS[event.key]) { event.preventDefault(); step(ARROWS[event.key]!); return; }
    const cut = (event.target as HTMLElement).closest?.<HTMLElement>(".cut");
    if (cut && (event.key === "Delete" || event.key === "Backspace")) { event.preventDefault(); cutFrom(cut); }
  });
  // While dragging the sentence rides at the pointer; otherwise a target's sentence goes in the bar, never over the card.
  const tipFor = (event: Event) => {
    // A card's own reason comes on focus or a press, not on pointing: on a real board most cards carry one.
    const el = (event.target as HTMLElement).closest?.<HTMLElement>(event.type === "pointerover" ? ".port, .pick, .cut, .tag" : ".port, .pick, .cut, .tag, .card .t");
    if (!el?.dataset.tip || drag) return;
    // Focus handed back after a mouse drag is not a question; only keyboard focus asks for the sentence.
    if (event.type === "focusin" && !el.matches(":focus-visible")) return;
    if (el.classList.contains("pick")) say(pick?.keys && el.classList.contains("can") ? `${el.dataset.tip}: press Enter` : el.dataset.tip);
    else show(el.dataset.tip, el);
  };
  document.addEventListener("focusin", tipFor);
  document.addEventListener("pointerover", tipFor);
  document.addEventListener("click", (event) => { const t = (event.target as HTMLElement).closest?.<HTMLElement>(".card .t"); if (t?.dataset.tip && !drag) show(t.dataset.tip, t); });
  document.addEventListener("focusout", () => { if (!drag && !pull) hide(); });
  document.addEventListener("pointerout", (event) => { if (!drag && !pull && (event.target as HTMLElement).closest?.(".port, .pick, .cut, .tag")) hide(); });

  function cutFrom(el: HTMLElement, sure = false): void {
    if (!host.busy()) host.cut(el, sure);
  }

  /** Arrows go to the nearest target that way, as the cards sit on screen. */
  function step([dx, dy]: readonly [number, number]): void {
    const here = (document.activeElement as HTMLElement | null)?.getBoundingClientRect();
    const all = [...layer.querySelectorAll<HTMLElement>(".pick:not(.self)")];
    if (!here || !all.length) return;
    const cx = here.left + here.width / 2;
    const cy = here.top + here.height / 2;
    let best: HTMLElement | undefined;
    let score = Infinity;
    for (const el of all) {
      if (el === document.activeElement) continue;
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2 - cx;
      const y = r.top + r.height / 2 - cy;
      const along = x * dx + y * dy;
      if (along <= 0) continue;
      const s = along + 2 * Math.abs(x * dy - y * dx);
      if (s < score) { score = s; best = el; }
    }
    best?.focus();
  }
  box.addEventListener("pointerdown", (event) => {
    const el = (event.target as HTMLElement).closest<HTMLElement>(".cut");
    if (!el || event.button !== 0) return;
    event.preventDefault();
    el.setPointerCapture(event.pointerId);
    pulledFrom = undefined;
    pull = { id: event.pointerId, x: event.clientX, y: event.clientY, el, pulled: false, moved: false };
  });
  box.addEventListener("pointermove", (event) => {
    if (!pull || event.pointerId !== pull.id) return;
    const dx = event.clientX - pull.x;
    const dy = event.clientY - pull.y;
    const far = Math.hypot(dx, dy);
    pull.moved ||= far >= CLICK_PX;
    pull.pulled = far >= PULL_PX;
    pull.el.style.translate = `${dx}px ${dy}px`;
    pull.el.classList.toggle("off", pull.pulled);
    show(pull.pulled ? "Let go to cut the link" : "Pull further to cut it", near(event));
  });
  const letGo = (event: PointerEvent) => {
    if (!pull || event.pointerId !== pull.id) return;
    const { el, pulled, moved } = pull;
    pull = undefined;
    el.style.translate = "";
    el.classList.remove("off");
    hide();
    // A pull makes a click too: that click is the pull's, cut or not.
    if (moved && event.type === "pointerup") pulledFrom = el;
    if (pulled && event.type === "pointerup") cutFrom(el, true);
  };
  box.addEventListener("pointerup", letGo);
  box.addEventListener("pointercancel", letGo);
  box.addEventListener("click", (event) => {
    const el = (event.target as HTMLElement).closest<HTMLElement>(".cut, .unlink");
    if (!el) return;
    if (el === pulledFrom) { pulledFrom = undefined; return; }
    cutFrom(el);
  });

  return { paint, picking: () => pick !== undefined, end: () => end(false) };
}
