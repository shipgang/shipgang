// This machine heads the board; each other one is a box beside it, with how it is reached. A found one is dashed and offers Join; quiet ones fold when many.
import type { Board, Contact, Machine, MachineAct } from "../view.ts";
import { agoShort } from "./model.ts";
import { asksWords } from "./cards.ts";
import { ROUTE } from "../../../plugin/shared/invite-words.ts";
import { ADD } from "./invite.ts";
import { element, type Keyed, sr } from "./dom.ts";
import type { Act } from "./send.ts";
import { chipKey } from "./zones.ts";
import { icon } from "./marks.ts";
import { address, findSwitch, from, joinedHere, nearbyText, spaced, standing } from "./nearby.ts";
import { markShares, shares, type SharesUi } from "./shares.ts";

// Nothing says yet whether a machine is a laptop or a server, so every one gets the same plain mark.
const machineMark = () => { const svg = icon("machine"); svg.classList.add("ic"); return svg; };

// A pasted invite with eight addresses, IPv6 ones included, is some 700 characters.
const LINE_MAX = 1100;
/** More machines than this and the offline ones fold into one zone of names. */
const OPEN_MAX = 5;
/** A Join pressed keeps its card this long while the relay's list catches up. */
const JOIN_HOLD_MS = 90_000;
const SESSIONS_SHOWN = 6;
/** The relay keeps a machine's name to this many characters. */
const NAME_MAX = 32;

export const STATE: Record<Machine["state"], string> = {
  alone: "", joining: "waiting for the other machine to let it in", online: "connected", offline: "offline",
  removed: "no longer with these machines", found: "has ShipGang", asking: "asks to join", nearby: "nearby", invites: "invites this machine", blocked: "blocked",
};
/** The order buttons stand in, whatever order the acts come in: the way forward first, leaving last. */
const ORDER: readonly MachineAct[] = ["machine-join", "machine-accept", "machine-refuse", "machine-invite", "machine-invite-end", "machine-paste", "machine-remove", "machine-unblock", "machine-leave"];
const INVITE = /^\/shipgang join \S+$/;

function paste(send: (act: Act) => void, quiet: boolean): HTMLElement {
  const form = element("form", "paste");
  const label = element("label", "", "Have an invite?");
  const input = element("input");
  input.maxLength = LINE_MAX;
  input.required = true;
  input.placeholder = "/shipgang join …";
  input.spellcheck = false;
  label.append(input);
  const join = Object.assign(element("button", quiet ? "quiet-btn" : "go", "Join"), { type: "submit" as const });
  form.append(label, join);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (text) send({ input: { act: "machine-paste", on: "m:here", text }, names: [], doing: "Joining with that invite…", anchor: "m:here", until: joinedHere });
  });
  // A whole invite pasted is the person's intent; anything else waits for Join.
  input.addEventListener("paste", () => setTimeout(() => { if (INVITE.test(input.value.trim()) && !join.disabled) form.requestSubmit(); }));
  return form;
}

/** confirming: which press is asked about in place, "leave" or "remove:" and the machine's key. nearby: another machine is on the board, so what it offers is the first way and Add a machine the second.
 * waits: no session takes these acts for a moment, so each keeps its place, turned off. others: how many machines are joined with this one.
 * renaming: this machine's name is being typed. */
export type MachineUi = SharesUi & {
  busy: boolean; confirming?: string; confirm: (what?: string) => void; hold: (machine: Machine) => void;
  /** One column: the sessions come first, and what this machine offers is one line under them that opens. */
  narrow: boolean;
  add: () => void; nearby: boolean; twins: ReadonlySet<string>; alone: boolean;
  /** This machine's name, as the other one shows it. */
  here: string;
  renaming?: boolean; rename: (on: boolean) => void;
  /** An invite still open while its card is closed: what it says, and its End now. */
  invite?: { says: string; end: () => void };
  /** What was pressed open, by key. */
  open: ReadonlySet<string>;
  /** The sessions of other machines that sessions here talked with, by their place on the board. */
  met: ReadonlyMap<string, Contact>;
};

/** Until a session of this version tells its name, the card's name already is these words. */
const self = (here: Machine) => (here.name === "This machine" ? "" : "this machine");

const button = (text: string, cls: string, on: () => void) => {
  const b = Object.assign(element("button", cls, text), { type: "button" as const });
  b.addEventListener("click", on);
  return b;
};

// Removed, the machine hears nothing from the relay any more, so the board is the only place that can say why.
const removedBy = (here: Machine) => (here.state === "removed" ? `${here.host ? address(here.host) : "The host"} removed this machine.` : undefined);
const noteOf = (here: Machine) => here.note ?? (here.state === "offline" ? "The machine that hosts these does not answer. This one connects again by itself once it does." : removedBy(here));

export function inviteAct(machine: Machine): Act {
  const was = machine.invited?.until;
  const ended = (board: Board) => {
    const n = board.machines?.find((m) => m.key === machine.key);
    return !n || (n.invited !== undefined && n.invited.state !== "open" && n.invited.until !== was);
  };
  return { input: { act: "machine-invite", on: machine.key }, names: [], doing: `Inviting ${machine.name}…`, anchor: machine.key, until: ended };
}

function acts(machine: Machine, ui: MachineUi): HTMLElement[] {
  const out: HTMLElement[] = [];
  const act = (a: MachineAct, doing: string, done?: string) => ui.send({ input: { act: a, on: machine.key }, names: [], doing, anchor: machine.key, ...(done && { done }),
    ...(a === "machine-join" && { until: joinedHere }) });
  const asked = (what: string, words: string, yes: string, go: () => void) => {
    if (ui.confirming !== what) return [button(yes, "faint-btn", () => ui.confirm(what))];
    return [element("span", "confirm", words), button(yes, "btn", () => { ui.confirm(); go(); }), button("Keep", "quiet-btn", () => ui.confirm())];
  };
  const here = machine.key === "m:here";
  for (const a of ORDER.filter((o) => machine.acts.includes(o))) {
    if (a === "machine-paste") out.push(paste(ui.send, ui.nearby));
    else if (a === "machine-join") out.push(button("Join", "btn", () => { ui.hold(machine); act(a, `Joining ${machine.name}…`); }));
    else if (a === "machine-accept") out.push(button("Accept", "btn", () => act(a, `Letting ${machine.name} in…`)));
    else if (a === "machine-refuse") out.push(button("Refuse", "quiet-btn", () => act(a, `Refusing ${machine.name}…`, `${machine.name} was refused`)));
    // Beside machines nearby the words must not be taken for their Invite, and one button keeps one name.
    else if (a === "machine-invite" && here) out.push(Object.assign(button(ADD, ui.nearby || ui.others || ui.invite ? "quiet-btn" : "btn", ui.add), { id: "add-machine" }));
    else if (a === "machine-invite") out.push(button(standing(machine, ui.now) ? "Invite again" : "Invite", "btn", () => ui.send(inviteAct(machine))));
    else if (a === "machine-unblock") out.push(button("Unblock", "quiet-btn", () => act(a, `Unblocking ${machine.name}…`, `${machine.name} can invite this machine again`)));
    else if (a === "machine-invite-end") { if (!here) out.push(button("Take back", "quiet-btn", () => act(a, "Taking the invitation back…", `The invitation to ${machine.name} is taken back`))); }
    else if (a === "machine-remove") {
      out.push(...asked(`remove:${machine.key}`, `Remove ${machine.name}? From now on it cannot reach sessions here; answers it already has stay with it.`, "Remove",
        () => act(a, `Removing ${machine.name}…`, `${machine.name} was removed`)));
    }
    // A join under way is stopped.
    else if (here && machine.state === "joining") out.push(button("Stop joining", "faint-btn", () => act(a, "Stopping…", "This machine is on its own again")));
    // Only one joined by the file stays removed: nothing is left to cut off.
    else if (here && machine.state === "removed") out.push(button("Leave", "faint-btn", () => act(a, "Leaving…", "This machine is on its own again")));
    else if (machine.acts.includes("machine-line")) {
      out.push(...asked("leave", `Leave? ${ui.others + 1} machines here stop reaching each other.`, "Leave", () => act(a, "Leaving these machines…", "These machines are each on their own again")));
    }
    // One press would cut every other machine off: asked once, in place.
    else out.push(...asked("leave", "Leave these machines? Their sessions stop showing here." + (machine.state === "offline" ? " If this machine hosted them, each is on its own too." : ""), "Leave", () => act(a, "Leaving these machines…", "This machine left the others")));
  }
  return out;
}

function nameLine(machine: Machine, state: string, ui?: MachineUi): HTMLElement {
  const h = element("h2");
  h.append(machineMark(), ...(ui ? [hereName(machine, ui)] : [machine.name]), element("span", "", state));
  return h;
}

/** This machine's name, renamed by pressing it: Enter keeps the new one, Escape or leaving the box keeps the old. */
function hereName(here: Machine, ui: MachineUi): HTMLElement | string {
  if (!here.acts.includes("machine-rename")) return here.name;
  if (!ui.renaming) {
    const b = button(here.name, "name-btn", () => ui.rename(true));
    b.title = "Press to rename this machine";
    b.setAttribute("aria-label", `${here.name}: rename this machine`);
    return b;
  }
  const input = Object.assign(element("input", "rename"), { value: here.name, maxLength: NAME_MAX, spellcheck: false });
  input.setAttribute("aria-label", "This machine's name; Enter keeps it");
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.stopPropagation(); ui.rename(false); }
    if (event.key !== "Enter") return;
    const text = input.value.trim();
    ui.rename(false);
    if (text && text !== here.name) {
      ui.send({ input: { act: "machine-rename", on: "m:here", text }, names: [], doing: `Renaming this machine to ${text}…`, anchor: "m:here",
        until: (board) => board.machines?.find((m) => m.key === "m:here")?.name !== here.name });
    }
  });
  input.addEventListener("blur", () => ui.rename(false));
  queueMicrotask(() => { input.focus(); input.select(); });
  return input;
}

/** A redraw keeps what the person had open or focused in this machine's card. */
function refill(el: HTMLElement, parts: HTMLElement[]): void {
  const open = [...el.querySelectorAll<HTMLDetailsElement>("details[open]")].map((o) => o.className);
  const typed = el.querySelector<HTMLInputElement>("input.rename")?.value;
  const at = document.activeElement as HTMLElement | null;
  const kept = at && el.contains(at) ? at.dataset.f : undefined;
  el.replaceChildren(...parts);
  for (const details of el.querySelectorAll("details")) if (open.includes(details.className)) details.open = true;
  const rename = el.querySelector<HTMLInputElement>("input.rename");
  if (rename && typed !== undefined) rename.value = typed;
  if (kept) el.querySelector<HTMLElement>(`[data-f="${CSS.escape(kept)}"]`)?.focus();
}

function openInvite(ui: MachineUi): HTMLElement[] {
  if (!ui.invite) return [];
  const line = element("p", "open-invite", `An invite is open. ${ui.invite.says} `);
  line.append(button("End now", "link", ui.invite.end));
  return [line];
}

/** In words: what state it is in, how it is reached, and since when where that is known. */
function wordsOf(machine: Machine, ui: MachineUi, joining: boolean, near?: string): string {
  const here = machine.key === "m:here";
  const found = machine.state === "found";
  // Two machines may give the same name; only where each is heard tells them apart.
  const twin = ui.twins.has(machine.name) && machine.from ? `from ${address(machine.from.address)}` : "";
  const route = machine.route ? ROUTE[machine.route] : "";
  const words = joining ? "joining: waiting for the other machine to let it in"
    : here && machine.state === "removed" ? "removed"
    : machine.code && here ? `waiting to be let in: check the other screen shows ${spaced(machine.code)}`
    : near ? near
    : found && !machine.acts.includes("machine-join") ? `on another Tailscale account: press ${ADD} there and paste what it shows here`
    : found && route ? `has ShipGang, on your ${route}` : STATE[machine.state];
  return [here && self(machine), words, !found && route, twin, machine.since ? agoShort(ui.now - machine.since) : ""].filter(Boolean).join(" · ");
}

/** Until a session of this version tells its name, this machine still heads its sessions. */
const UNTOLD: Machine = { key: "m:here", name: "This machine", state: "alone", sessions: [], acts: [] };
/** Under the sessions in a narrow page: what this machine offers. */
export const TOOLS = "m:here/tools";

/** This machine, over its sessions: its name and Add a machine, then what it shares and how it is found. */
export function hereKeyed(told: Machine | undefined, ui: MachineUi): [Keyed, Keyed?] {
  const machine = told ?? UNTOLD;
  const state = wordsOf(machine, ui, false);
  const sig = [machine.name, state, machine.acts.join(), ui.confirming, ui.nearby, JSON.stringify(machine.find), ui.invite?.says, machine.note, JSON.stringify(machine.shares), JSON.stringify([...ui.wanted]), ui.renaming, ui.others, ui.narrow].join("|");
  const mark = (el: HTMLElement) => { for (const b of el.querySelectorAll<HTMLButtonElement>("button")) b.disabled = ui.waits || ui.busy; markShares(el, machine, ui); };
  const offers = () => {
    const all = acts(machine, ui);
    const add = all.filter((b) => b.id === "add-machine");
    return { add, more: [...shares(machine, ui), ...findSwitch(machine, ui.send), ...all.filter((b) => !add.includes(b))] };
  };
  const wrap = (parts: HTMLElement[]) => { const more = element("div", "here-more"); more.append(...parts); return parts.length ? [more] : []; };
  const top: Keyed = {
    key: machine.key, sig, mark,
    make: () => element("section", "here"),
    fill: (el) => {
      el.setAttribute("aria-label", [machine.name, self(machine)].filter(Boolean).join(", "));
      const head = element("div", "here-head");
      const { add, more } = ui.narrow ? { add: [], more: [] } : offers();
      head.append(nameLine(machine, state, ui), ...add);
      const note = noteOf(machine);
      refill(el, [head, ...(note ? [element("p", "note", note)] : []), ...openInvite(ui), ...wrap(more)]);
    },
  };
  if (!ui.narrow || !(machine.acts.length || machine.shares || machine.find)) return [top];
  return [top, {
    key: TOOLS, sig, mark,
    make: () => element("section", "here"),
    fill: (el) => {
      const { add, more } = offers();
      const box = element("details", "tools");
      box.append(element("summary", "", machine.acts.includes("machine-invite") ? "Add a machine and more" : "Shares and more"), ...wrap([...add, ...more]));
      // What is asked in place stays in sight.
      box.open = ui.confirming === "leave";
      refill(el, [box]);
    },
  }];
}

/** Another machine: its sessions, each a row that a cable can end on, and what can be done with it. */
function box(machine: Machine, ui: MachineUi, joining: boolean): Keyed {
  const near = machine.state === "nearby" || machine.state === "blocked" ? nearbyText(machine, ui.now, ui.alone, ui.here) : undefined;
  const state = wordsOf(machine, ui, joining, near?.words);
  const found = machine.state === "found";
  const asksOf = (s: string) => { const asks = ui.met.get(chipKey(machine.key, s))?.asks; return asks ? asksWords(asks, ui.now) : ""; };
  // Those with a cable here are never among the ones behind the button.
  const most = new Set([...machine.sessions].sort((a, b) => Number(ui.met.has(chipKey(machine.key, b))) - Number(ui.met.has(chipKey(machine.key, a)))).slice(0, SESSIONS_SHOWN));
  return {
    key: machine.key, sig: JSON.stringify([machine.name, state, machine.acts, machine.sessions.map((s) => [s, most.has(s), asksOf(s)]), machine.more, ui.open.has(machine.key), ui.confirming, joining, near?.note, ui.nearby]),
    make: () => { const el = element("section", "mach"); el.dataset.card = ""; return el; },
    mark: (el) => { for (const b of el.querySelectorAll<HTMLButtonElement>("button:not(.chip)")) b.disabled = ui.waits || ui.busy; },
    fill: (el) => {
      const look = machine.state === "blocked" ? " blocked" : found || near ? " found" : machine.state === "offline" || machine.state === "removed" ? " away" : "";
      el.className = `mach${look}${near?.words === "refused" ? " refused" : ""}${joining ? " joining" : ""}`;
      el.setAttribute("aria-label", machine.name);
      const f = found ? from(machine) : "";
      const where = [near?.note, f && `${f[0]!.toUpperCase()}${f.slice(1)}.`].filter(Boolean).join(" ");
      const more = machine.more ?? 0;
      // One more takes the room of the button that would hide it.
      const many = machine.sessions.length > SESSIONS_SHOWN + 1;
      const all = !many || ui.open.has(machine.key);
      const names: HTMLElement[] = machine.sessions.filter((s) => all || most.has(s)).map((s) => {
        const at = chipKey(machine.key, s);
        const chip = Object.assign(element("button", asksOf(s) ? "chip asks" : "chip"), { type: "button" as const });
        // Pointing, focus or a press shows what is known of it; the arrows reach it as they do a row.
        Object.assign(chip.dataset, { chip: at, peek: at, f: at, roam: "" });
        chip.append(icon("term"), element("b", "name", s), sr(`, on ${machine.name}`), ...(asksOf(s) ? [sr(", "), element("span", "", asksOf(s))] : []));
        return chip;
      });
      if (all && more) names.push(element("span", "chip", `and ${more} more`));
      if (many) {
        const fold = Object.assign(element("button", "chip", all ? "Fewer" : `${machine.sessions.length - SESSIONS_SHOWN + more} more`), { type: "button" as const });
        fold.dataset.project = machine.key;
        fold.setAttribute("aria-expanded", String(all));
        names.push(fold);
      }
      const list = element("div", "rows");
      list.append(...names);
      const row = element("div", "machine-acts");
      row.append(...(joining ? [] : acts(machine, ui)));
      refill(el, [nameLine(machine, state), ...(where ? [element("p", "", where)] : []), ...(names.length ? [list] : []), ...(row.childElementCount ? [row] : [])]);
    },
  };
}

/** What a Join leaves behind: the found card stays, saying it is joining, until the relay's list shows the join. */
export function joinHold() {
  const held = new Map<string, { machine: Machine; until: number }>();
  return {
    hold(machine: Machine) { held.set(machine.key, { machine, until: Date.now() + JOIN_HOLD_MS }); },
    with(machines: readonly Machine[], now: number): { list: Machine[]; joining: Set<string> } {
      const here = machines.find((m) => m.key === "m:here");
      const joined = here && (here.state === "online" || machines.some((m) => m.key.startsWith("m:") && m.key !== "m:here"));
      for (const [key, h] of held) if (now > h.until || (joined && here?.state === "online")) held.delete(key);
      const list = [...machines];
      for (const [key, h] of held) if (!list.some((m) => m.key === key)) list.push({ ...h.machine, acts: [] });
      return { list, joining: new Set(held.keys()) };
    },
  };
}

/** The ones it is with, then the ones it could be with. */
const RANK = (m: Machine) => (m.key.startsWith("m:") ? (m.state === "online" ? 1 : 2) : 3);

export function machineBoxes(all: readonly Machine[], joining: ReadonlySet<string>, ui: MachineUi): Keyed[] {
  const machines = all.filter((m) => m.key !== "m:here").sort((a, b) => RANK(a) - RANK(b));
  const quiet = machines.filter((m) => m.state === "offline" || m.state === "removed");
  const fold = machines.length >= OPEN_MAX && quiet.length > 1;
  const boxes = (fold ? machines.filter((m) => !quiet.includes(m)) : machines).map((m) => box(m, ui, joining.has(m.key)));
  if (fold) {
    boxes.push({
      key: "m:*", sig: quiet.map((m) => m.name + m.state).join(","), make: () => element("section", "mach away"),
      fill: (el) => {
        const h = element("h2", "", "Other machines");
        h.prepend(machineMark());
        h.append(element("span", "", `${quiet.length} not connected now`));
        el.replaceChildren(h, element("p", "", quiet.map((m) => `${m.name} · ${STATE[m.state]}`).join(", ")));
      },
    });
  }
  return boxes;
}
