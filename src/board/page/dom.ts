// Keyed DOM: an element lives as long as its key, so scroll, focus and a running slide survive every redraw.
import type { Party, Row } from "../view.ts";
import { ago, agoWords, agoShort, GONE, type Item, receivers, targetKey } from "./model.ts";
import { keyMark, markOf } from "./marks.ts";

/** `fill` runs when `sig` changes; `mark` runs on every pass, for what must not rebuild the element, such as the light that follows focus. */
export type Keyed = { key: string; make: () => HTMLElement; sig: string; fill: (el: HTMLElement) => void; mark?: (el: HTMLElement) => void };

/** Puts exactly these elements in this order into `parent`, moving only those out of place. */
export function reconcile(parent: HTMLElement, items: readonly Keyed[], cache: Map<string, HTMLElement>): HTMLElement[] {
  const wanted = new Set(items.map((item) => item.key));
  for (const [key, el] of cache) if (!wanted.has(key) && el.parentElement === parent) { el.remove(); cache.delete(key); }
  let at = parent.firstElementChild;
  return items.map((item) => {
    let el = cache.get(item.key);
    if (!el) {
      el = item.make();
      el.dataset.key = item.key;
      cache.set(item.key, el);
    }
    if (el.dataset.sig !== item.sig) {
      const focused = el.contains(document.activeElement) ? [...el.querySelectorAll("button")].indexOf(document.activeElement as HTMLButtonElement) : -1;
      item.fill(el);
      el.dataset.sig = item.sig;
      // One that gave focus back by name knows better than the place in the row.
      if (focused >= 0 && !el.contains(document.activeElement)) el.querySelectorAll("button")[focused]?.focus();
    }
    item.mark?.(el);
    if (el === at) at = at.nextElementSibling;
    else parent.insertBefore(el, at);
    return el;
  });
}

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

const sr = (text: string) => element("span", "sr", text);

/** A name that opens its terminal; pointing at it or focusing it marks its rows. */
export function partyButton(key: string, name: string, party: Party | undefined): HTMLElement {
  if (!party) return element("span", "name gone", name);
  const button = element("button", party.opens ? "name opens" : "name", name);
  button.type = "button";
  button.dataset.party = key;
  // Pointing and pressing do different things, and nothing on screen says so but this.
  button.title = party.opens ? `Press to open ${party.name}'s terminal. Pointing lights what it said.` : `${party.name} has no terminal here to open. Pointing lights what it said.`;
  return button;
}

export function dot(party: Party | undefined): HTMLElement {
  const el = element("i", `dot ${party?.state ?? "quiet"}`);
  el.setAttribute("aria-hidden", "true");
  return el;
}

export type RowView = { names: ReadonlyMap<string, string>; parties: ReadonlyMap<string, Party>; lit?: string; now: number; hue: (key: string) => number };

export function itemKeyed(item: Item, view: RowView): Keyed {
  if (item.type === "silence") {
    const text = `${ago(item.ms)}, nobody spoke`;
    return { key: item.id, sig: text, make: () => element("li", "gap"), fill: (el) => { el.textContent = text; } };
  }
  if (item.type === "seen") {
    const text = `you were here ${agoShort(view.now - item.at)}`;
    return { key: item.id, sig: text, make: () => element("li", "here"), fill: (el) => { el.textContent = text; } };
  }
  const { row } = item;
  const lit = view.lit && (row.from === view.lit || row.to.some((to) => to.key === view.lit));
  const sig = [row.text, row.delivered, row.unsent, ago(view.now - row.at), view.names.get(row.from), row.to.map((to) => `${targetKey(to)} ${view.names.get(targetKey(to)) ?? to.name}`).join(), view.hue(row.from)].join("|");
  return {
    key: item.id, sig, make: () => element("li", "row"), fill: (el) => fillRow(el, row, view),
    mark: (el) => el.classList.toggle("lit", Boolean(lit)),
  };
}

/** A row's words, with what came of them before. */
export function said(row: Row): HTMLElement {
  const text = element("p", "text");
  if (row.kind === "handoff") text.append(element("span", "kind", "hands over "));
  if (row.delivered === false) text.append(element("span", "kind", row.unsent ? "not sent " : "not picked up yet "));
  text.append(row.text ?? "");
  return text;
}

// Every row names its sender: one nested under another read as the receiver speaking.
function fillRow(el: HTMLElement, row: Row, view: RowView): void {
  el.className = `row${row.kind === "handoff" ? " handoff" : ""}`;
  const from = view.parties.get(row.from);
  const who = element("div", "who");
  const called = view.names.get(row.from) ?? row.from;
  const sender = row.from.startsWith(GONE) ? element("span", "name gone", called) : partyButton(row.from, called, from);
  sender.classList.add("from");
  sender.style.setProperty("--hue", String(view.hue(row.from)));
  who.append(from ? markOf(from, true) : keyMark(row.from), sender);
  const arrow = element("span", "arrow", "→");
  arrow.setAttribute("aria-hidden", "true");
  who.append(arrow, sr(" to "));
  if (row.to.length > 3) who.append(element("span", "many", receivers(row, view.names)), sr(`: ${row.to.map((to) => to.name).join(", ")}`));
  else {
    row.to.forEach((to, i) => {
      if (i) who.append(", ");
      const name = view.names.get(targetKey(to)) ?? to.name;
      who.append(to.key ? partyButton(to.key, name, view.parties.get(to.key)) : element("span", "name gone", name));
    });
  }
  const text = said(row);
  text.title = row.text ?? "";
  const age = element("time", "age", ago(view.now - row.at));
  age.setAttribute("aria-hidden", "true");
  who.append(age);
  el.replaceChildren(who, text, sr(`, ${agoWords(view.now - row.at)}`));
}

const MOVES: Record<string, [rows: number, cols: number] | undefined> = {
  ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1],
};

/** The talk list is one Tab stop; arrows move between its names, as in a grid. */
export function rove(list: HTMLElement): void {
  list.addEventListener("keydown", (event) => {
    const move = MOVES[event.key] ?? (event.key === "Home" ? [-Infinity, 0] : event.key === "End" ? [Infinity, 0] : undefined);
    const current = document.activeElement;
    if (!move || !(current instanceof HTMLButtonElement) || !list.contains(current)) return;
    const rows = [...list.querySelectorAll<HTMLElement>(".row")].filter((row) => row.querySelector("button"));
    const row = current.closest<HTMLElement>(".row")!;
    const col = [...row.querySelectorAll("button")].indexOf(current);
    const r = Math.max(0, Math.min(rows.length - 1, rows.indexOf(row) + move[0]));
    const buttons = [...rows[r]!.querySelectorAll<HTMLButtonElement>("button")];
    const next = buttons[Math.max(0, Math.min(buttons.length - 1, col + move[1]))];
    if (!next) return;
    event.preventDefault();
    focusOnly(list, next);
  });
  list.addEventListener("focusin", (event) => {
    if (event.target instanceof HTMLButtonElement) focusOnly(list, event.target, false);
  });
}

/** The board is one Tab stop: arrows go to the nearest card that way, and a card's own port follows it in Tab order. */
export function roam(box: HTMLElement): void {
  const all = () => [...box.querySelectorAll<HTMLElement>("[data-roam]")].filter((el) => el.offsetParent);
  const settle = (current: HTMLElement | undefined) => {
    const list = all();
    const stop = current && list.includes(current) ? current : list.find((el) => el.tabIndex === 0) ?? list[0];
    for (const el of list) el.tabIndex = el === stop ? 0 : -1;
    for (const port of box.querySelectorAll<HTMLElement>(".card .port")) port.tabIndex = stop && port.closest(".card") === stop.closest(".card") ? 0 : -1;
  };
  box.addEventListener("keydown", (event) => {
    const dir = MOVES[event.key];
    const current = document.activeElement as HTMLElement | null;
    if (!dir || !current?.hasAttribute("data-roam") || !box.contains(current)) return;
    const here = current.getBoundingClientRect();
    let best: HTMLElement | undefined;
    let score = Infinity;
    for (const el of all()) {
      if (el === current) continue;
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2 - (here.left + here.width / 2);
      const y = r.top + r.height / 2 - (here.top + here.height / 2);
      const along = x * dir[1] + y * dir[0];
      if (along <= 0) continue;
      const s = along + 2 * Math.abs(x * dir[0] - y * dir[1]);
      if (s < score) { score = s; best = el; }
    }
    if (!best) return;
    event.preventDefault();
    settle(best);
    best.focus();
  });
  box.addEventListener("focusin", (event) => { if ((event.target as HTMLElement).hasAttribute?.("data-roam")) settle(event.target as HTMLElement); });
  return void Object.assign(box, { settle: () => settle(undefined) });
}

export function focusOnly(list: HTMLElement, target: HTMLButtonElement | null, focus = true): void {
  for (const button of list.querySelectorAll("button")) button.tabIndex = button === target ? 0 : -1;
  if (focus) target?.focus();
}

/** After a redraw: keep the one Tab stop, or give it to the newest row. */
export function keepStop(list: HTMLElement): void {
  const buttons = [...list.querySelectorAll<HTMLButtonElement>("button")];
  const stop = buttons.find((button) => button.tabIndex === 0) ?? buttons[0] ?? null;
  for (const button of buttons) button.tabIndex = button === stop ? 0 : -1;
}

/** A checkbox in its label; sw draws it as a switch. data-f lets a redraw give focus back to it, so it is one of a kind. */
export function choice(text: string, on: boolean, change: (on: boolean) => void, sw = false, key = text): HTMLElement {
  const label = element("label", "opt");
  const box = Object.assign(element("input"), { type: "checkbox", checked: on });
  if (sw) box.setAttribute("role", "switch");
  box.dataset.f = key;
  box.addEventListener("change", () => change(box.checked));
  label.append(box, text);
  return label;
}
