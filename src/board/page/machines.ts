// Each machine is a zone of its own, with how it is reached; a found one is dashed and offers Connect. Quiet ones fold when many.
import type { Board, Contact, Machine, MachineAct } from "../view.ts";
import { agoShort } from "./model.ts";
import { asksWords } from "./cards.ts";
import { ROUTE } from "../../../plugin/shared/invite-words.ts";
import { ADD } from "./invite.ts";
import { choice, element, type Keyed } from "./dom.ts";
import type { Act } from "./send.ts";
import { chipKey, type Tie } from "./zones.ts";
import { icon } from "./marks.ts";
import { address, findSwitch, from, joinedHere, nearbyText, spaced, standing } from "./nearby.ts";

// Nothing says yet whether a machine is a laptop or a server, so every one gets the same plain mark.
const machineMark = () => { const svg = icon("machine"); svg.classList.add("ic"); return svg; };

// A pasted invite with eight addresses, IPv6 ones included, is some 700 characters.
const LINE_MAX = 1100;
/** More machines than this and the offline ones fold into one zone of names. */
const OPEN_MAX = 5;
/** A Connect pressed keeps its card this long while the relay's list catches up. */
const JOIN_HOLD_MS = 90_000;
const SESSIONS_SHOWN = 6;
/** The relay keeps a machine's name to this many characters. */
const NAME_MAX = 32;

const STATE: Record<Machine["state"], string> = {
  alone: "alone", joining: "waiting for the other machine to let it in", online: "connected", offline: "offline",
  removed: "no longer with these machines", found: "has ShipGang", asking: "asks to join", nearby: "nearby", invites: "invites this machine", blocked: "blocked",
};
/** The order buttons stand in, whatever order the acts come in: the way forward first, leaving last. */
const ORDER: readonly MachineAct[] = ["machine-join", "machine-accept", "machine-refuse", "machine-invite", "machine-invite-end", "machine-paste", "machine-remove", "machine-unblock", "machine-leave"];
const INVITE = /^\/shipgang join \S+$/;
export const machinesShown = (machines: readonly Machine[] | undefined) =>
  Boolean(machines && (machines.length > 1 || machines.some((m) => m.state === "found" || m.state === "nearby" || m.state === "blocked")));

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
export type MachineUi = {
  send: (act: Act) => void; busy: boolean; now: number; confirming?: string; confirm: (what?: string) => void; hold: (machine: Machine) => void;
  add: () => void; nearby: boolean; twins: ReadonlySet<string>; alone: boolean; others: number; waits: boolean;
  renaming?: boolean; rename: (on: boolean) => void;
  /** Switches pressed and not answered yet, by session, so each stays where the person put it. */
  wanted: Map<string, boolean>;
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
    if (ui.confirming !== what) return [button(yes, yes === "Leave" ? "faint-btn" : "quiet-btn", () => ui.confirm(what))];
    return [element("span", "confirm", words), button(yes, "btn", () => { ui.confirm(); go(); }), button("Keep", "quiet-btn", () => ui.confirm())];
  };
  const here = machine.key === "m:here";
  for (const a of ORDER.filter((o) => machine.acts.includes(o))) {
    if (a === "machine-paste") out.push(paste(ui.send, ui.nearby));
    else if (a === "machine-join") out.push(button("Connect", "btn", () => { ui.hold(machine); act(a, `Connecting to ${machine.name}…`); }));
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

const plural = (n: number) => `${n} session${n === 1 ? "" : "s"}`;
/** seen: other machines are connected now. Alone, offline or removed, nobody sees a session yet, and the words say so. */
export const sharesWords = (on: number, all: number, seen: boolean) => (seen ? `Shares ${on} of ${plural(all)}` : `Will share ${on} of ${plural(all)}`);
export const sharedWords = (name: string, on: boolean, seen: boolean) =>
  !on ? `${name} shows on this machine only` : seen ? `The other machines see ${name}` : `${name} is shared once this machine is connected`;

/** Which of this machine's sessions the others see: one folded line, opened for a switch each. */
function shares(here: Machine, ui: MachineUi): HTMLElement[] {
  const s = here.shares;
  if (!s) return [];
  const box = element("details", "shares");
  const left = s.more ?? { on: 0, off: 0 };
  const count = s.rows.filter((r) => r.on).length + left.on;
  const seen = here.state === "online" && ui.others > 0;
  box.append(element("summary", "", sharesWords(count, s.rows.length + left.on + left.off, seen)));
  const share = (session: string, name: string, on: boolean) => { ui.wanted.set(session, on); ui.send({ queue: true, input: { act: "machine-share", on: "m:here", session, share: on }, names: [], anchor: "m:here",
    ...(session === "new"
      ? { doing: "Changing how new sessions start…", done: on ? "New sessions start shared" : "New sessions start on this machine only" }
      : { doing: on ? `Sharing ${name}…` : `Keeping ${name} to this machine…`, done: sharedWords(name, on, seen) }) }); };
  const rows = s.rows.map((r) => {
    const row = choice(r.name, ui.wanted.get(r.id) ?? r.on, (on) => share(r.id, r.name, on), true);
    if (r.as && seen) row.append(element("small", "", `others see ${r.as}`));
    return row;
  });
  box.append(...rows,
    ...(s.more ? [element("p", "", `${left.on + left.off} more, too many to list: ${left.on} shared.`)] : []), choice("New sessions start shared", ui.wanted.get("new") ?? s.fresh, (on) => share("new", "", on), true));
  return [box];
}

const sharesOff = (el: HTMLElement, here: Machine, ui: MachineUi) => { for (const input of el.querySelectorAll<HTMLInputElement>(".shares input")) input.disabled = ui.waits || !here.acts.includes("machine-share"); };

/** A redraw keeps what the person had open or focused in this machine's card. */
function refill(el: HTMLElement, parts: HTMLElement[]): void {
  const open = el.querySelector<HTMLDetailsElement>("details.shares")?.open;
  const typed = el.querySelector<HTMLInputElement>("input.rename")?.value;
  const at = document.activeElement as HTMLElement | null;
  const kept = at && el.contains(at) ? at.dataset.f : undefined;
  el.replaceChildren(...parts);
  const details = el.querySelector<HTMLDetailsElement>("details.shares");
  if (details && open) details.open = true;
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

const hereSig = (here: Machine, ui: MachineUi) => [ui.invite?.says, here.note, JSON.stringify(here.shares), JSON.stringify([...ui.wanted]), ui.renaming, ui.others].join("|");

function zone(machine: Machine, ui: MachineUi, joining: boolean): Keyed {
  const here = machine.key === "m:here";
  const found = machine.state === "found";
  const near = machine.state === "nearby" || machine.state === "blocked" ? nearbyText(machine, ui.now, ui.alone) : undefined;
  // Two machines may give the same name; only where each is heard tells them apart.
  const twin = ui.twins.has(machine.name) && machine.from ? `from ${address(machine.from.address)}` : "";
  const route = machine.route ? ROUTE[machine.route] : "";
  const words = joining ? "connecting: waiting for the other machine to let it in"
    : here && machine.state === "removed" ? "removed"
    : machine.code && here ? `waiting to be let in: check the other screen shows ${spaced(machine.code)}`
    : near ? near.words
    : found && !machine.acts.includes("machine-join") ? `on another Tailscale account: press ${ADD} there and paste what it shows here`
    : found && route ? `has ShipGang, on your ${route}` : STATE[machine.state];
  const when = machine.since ? agoShort(ui.now - machine.since) : "";
  const state = [here && self(machine), words, !found && route, twin, when].filter(Boolean).join(" · ");
  const key = [machine.name, state, machine.acts.join(), machine.sessions.join(), machine.sessions.map((s) => { const c = ui.met.get(chipKey(machine.key, s)); return c ? `+${c.asks ? asksWords(c.asks, ui.now) : ""}` : ""; }).join(), machine.more, ui.open.has(machine.key), ui.confirming, joining, machine.code,
    near?.note, ui.nearby, here && JSON.stringify(machine.find), here && hereSig(machine, ui)].join("|");
  // Those with a line here are never among the ones behind the button.
  const most = new Set([...machine.sessions].sort((a, b) => Number(ui.met.has(chipKey(machine.key, b))) - Number(ui.met.has(chipKey(machine.key, a)))).slice(0, SESSIONS_SHOWN));
  return {
    key: machine.key, sig: key,
    make: () => element("section", "zone mach"),
    mark: (el) => { for (const b of el.querySelectorAll<HTMLButtonElement>("button")) b.disabled = ui.waits ? !b.matches(".pill") : ui.busy && !b.matches(".port, .pill"); sharesOff(el, machine, ui); },
    fill: (el) => {
      el.className = `zone mach${(found || near) && machine.state !== "blocked" ? " found" : ""}${machine.state === "blocked" ? " blocked" : ""}${near?.words === "refused" ? " refused" : ""}${machine.state === "offline" || machine.state === "removed" ? " quiet" : ""}${joining ? " joining" : ""}`;
      el.setAttribute("aria-label", [machine.name, here && self(machine)].filter(Boolean).join(", "));
      const h = nameLine(machine, state, here ? ui : undefined);
      const f = found ? from(machine) : "";
      const where = [near?.note, f && `${f[0]!.toUpperCase()}${f.slice(1)}.`, here && noteOf(machine)].filter(Boolean).join(" ");
      const more = machine.more ?? 0;
      // One more takes the room of the button that would hide it.
      const many = machine.sessions.length > SESSIONS_SHOWN + 1;
      const all = !many || ui.open.has(machine.key);
      const names: HTMLElement[] = machine.sessions.filter((s) => all || most.has(s)).map((s) => {
        const chip = element("span", "pill", s);
        chip.dataset.chip = chipKey(machine.key, s);
        const asks = ui.met.get(chip.dataset.chip)?.asks;
        if (asks) { chip.classList.add("asks"); chip.append(element("span", "", asksWords(asks, ui.now))); }
        return chip;
      });
      if (many) {
        if (all && more) names.push(element("span", "pill", `and ${more} more`));
        const fold = Object.assign(element("button", "pill", all ? "Fewer" : `${machine.sessions.length - SESSIONS_SHOWN + more} more`), { type: "button" as const });
        fold.dataset.project = machine.key;
        fold.setAttribute("aria-expanded", String(all));
        names.push(fold);
      }
      const pills = element("div", "pills");
      pills.append(...names);
      const row = element("div", "machine-acts");
      row.append(...(joining ? [] : acts(machine, ui)));
      refill(el, [h, ...(where ? [element("p", "", where)] : []), ...(names.length ? [pills] : []), ...(here ? [...shares(machine, ui), ...openInvite(ui)] : []), ...(row.childElementCount ? [row] : []),
        ...(here ? findSwitch(machine, ui.send) : [])]);
      if (here) {
        const port = element("button", "port");
        port.type = "button";
        port.dataset.machineGrip = "m:here";
        port.dataset.tip = "Drag onto a machine nearby to invite it";
        port.setAttribute("aria-label", "Invite or connect to another machine: drag onto it, or press and pick one");
        el.append(port);
      }
    },
  };
}

/** What a Connect leaves behind: the found card stays, saying it is connecting, until the relay's list shows the join. */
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

/** This machine, then the ones it is with, then the ones it could be with. */
const RANK = (m: Machine) => (m.key === "m:here" ? 0 : m.key.startsWith("m:") ? (m.state === "online" ? 1 : 2) : 3);

export function machineZones(all: readonly Machine[], joining: ReadonlySet<string>, ui: MachineUi): Keyed[] {
  const machines = [...all].sort((a, b) => RANK(a) - RANK(b));
  const quiet = machines.filter((m) => m.state === "offline" || m.state === "removed");
  const fold = machines.length > OPEN_MAX && quiet.length > 1;
  const open = fold ? machines.filter((m) => !quiet.includes(m)) : machines;
  const zones = open.map((m) => zone(m, ui, joining.has(m.key)));
  if (fold) {
    zones.push({
      key: "m:*", sig: quiet.map((m) => m.name + m.state).join(","), make: () => element("section", "zone mach quiet"),
      fill: (el) => {
        const h = element("h2", "", "Other machines");
        h.prepend(machineMark());
        h.append(element("span", "", `${quiet.length} not connected now`));
        const pills = element("div", "pills");
        pills.append(...quiet.map((m) => element("span", "pill", `${m.name} · ${STATE[m.state]}`)));
        el.replaceChildren(h, pills);
      },
    });
  }
  return zones;
}

/** Lines from this machine: lasting to each joined one, dashed to one found. */
export function machineTies(machines: readonly Machine[]): Tie[] {
  if (!machines.some((m) => m.key === "m:here")) return [];
  return machines.flatMap((m): Tie[] => {
    if (m.key === "m:here") return [];
    if (m.key.startsWith("m:")) return [{ a: "m:here", b: m.key, kind: "link", at: 0, ...(m.state !== "online" && { waiting: true }) }];
    // Being heard or invited connects nothing yet, and a line to a machine nearby would cross the others on its row.
    if (!m.key.startsWith("f:")) return [];
    return [{ a: "m:here", b: m.key, kind: "asking", at: 0 }];
  });
}

/** Alone: no zones, only the ways in, and what a join under way waits for. */
export function aloneKeyed(here: Machine | undefined, ui: MachineUi): Keyed[] {
  if (!here || (!here.acts.length && !here.code && !noteOf(here))) return [];
  return [{
    key: "m:here", sig: [here.name, here.state, here.host, here.acts.join(), here.code, ui.confirming, ui.nearby, JSON.stringify(here.find), hereSig(here, ui)].join("|"),
    make: () => element("div", "alone"),
    mark: (d) => { for (const b of d.querySelectorAll<HTMLButtonElement>("button")) b.disabled = ui.busy || ui.waits; sharesOff(d, here, ui); },
    fill: (d) => {
      const row = element("div", "machine-acts");
      row.append(...acts(here, ui));
      const note = noteOf(here);
      const said = note ? [element("p", "note", note)]
        : here.code ? [element("p", "", `Waiting to be let in: check the other screen shows ${spaced(here.code)}.`)] : [];
      const state = [self(here), here.state !== "alone" && (here.state === "removed" ? "removed" : STATE[here.state])].filter(Boolean).join(" · ");
      refill(d, [nameLine(here, state, ui), ...said, ...shares(here, ui), ...openInvite(ui), row, ...findSwitch(here, ui.send)]);
    },
  }];
}
