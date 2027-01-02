// The board page, for Orca's panel and for /shipgang web: draws the Board its host sends, and asks for the next one when told.
import type { Board, Machine, Party } from "../view.ts";
import { element, reconcile, roam } from "./dom.ts";
import { transport } from "./transport.ts";
import { linker } from "./link.ts";
import { aloneKeyed, inviteAct, joinHold, machinesShown, machineTies, machineZones } from "./machines.ts";
import { type Act, sender } from "./send.ts";
import { cutQuestion } from "./acts.ts";
import { beforeSend, paintInvite, type InviteState } from "./invite.ts";
import { cardSays } from "../../../plugin/shared/invite-words.ts";
import { askKeyed } from "./asks.ts";
import { invitations, joinedHere, standsAlready } from "./nearby.ts";
import { run } from "./lines.ts";
import { peekCard, peekWords } from "./peek.ts";
import { seaView } from "./sea.ts";
import { talker } from "./talk.ts";
import { agoWords, counts, displayNames } from "./model.ts";
import { boardLayout, hueOf, keepMemory, keptMemory, OUTSIDE, spotOf, ZONE_IDLE_MAX, ZONE_IDLE_NARROW, zoneKey } from "./zones.ts";

/** Also keeps the host's lease: a host stops watching a page that has not asked for 90 s. */
const TICK_MS = 30_000;
const SEEN_EVERY_MS = 30_000;
/** "You were here" moves only after someone moved, pressed or scrolled within this long. */
const LOOK_MS = 60_000;
/** A burst of rows moves at most this many dots; the rest just appear. */
const ARRIVALS_MAX = 8;
/** The card that heard shows the words this long, then calms down. */
const HEARD_MS = 3200;
/** Room kept under a card that sits over the board. */
const OVER_PAD = 16;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const ui = {
  sea: $("sea"), asks: $("asks"), head: $("head"), note: $("note"), empty: $("empty"), zones: $("zones"), links: $("links"),
  idle: $("idle"), machines: $("machines"), cuts: $("cuts"), result: $("result"), invite: $("invite"), talk: $("talk"), side: $("side"), fresh: $("fresh"),
  lines: document.getElementById("lines") as unknown as SVGSVGElement,
};
const host = transport();
document.documentElement.classList.toggle("orca", Boolean((globalThis as { orca?: unknown }).orca));
const still = matchMedia("(prefers-reduced-motion: reduce)");
const narrow = matchMedia("(max-width: 699px)");

const state = {
  board: undefined as Board | undefined,
  at: 0, failed: false, loading: false, again: false,
  firstSeen: undefined as number | undefined, savedSeen: 0, savedAt: 0,
  open: new Set<string>(),
  hover: undefined as string | undefined,
  lit: undefined as string | undefined,
  names: new Map<string, string>() as ReadonlyMap<string, string>,
  looked: Date.now(),
  confirming: undefined as string | undefined,
  renaming: false,
  invite: { open: false } as InviteState,
  bringInvite: false,
  kept: "",
  unfolding: false,
};
// Orca's panel may run without storage, or refuse it: then the order holds only while the page is open.
const store = (() => { try { return localStorage; } catch { return undefined; } })();
const mem = keptMemory(store);
const joins = joinHold();
const wanted = new Map<string, boolean>();
/** When an invite let each machine in, kept after that invite ends: for its first minute it may still be heard nearby too. */
const joinedAt = new Map<string, number>();
const caches = { asks: new Map<string, HTMLElement>(), machines: new Map<string, HTMLElement>() };
const sea = seaView(ui);
const talk = talker(ui.talk, ui.side, ui.fresh, still);

const nameOf = (key: string) => state.names.get(key) ?? state.board?.parties.find((p) => p.key === key)?.name ?? state.board?.machines?.find((m) => m.key === key)?.name ?? key;
const where = (key: string) => (key === "invite" && !ui.invite.hidden ? ui.invite : undefined) ?? sea.cards.get(key) ?? caches.machines.get(key) ?? caches.asks.get(key)
  // A machine that went, as one removed does, leaves its line to this machine's card.
  ?? (/^[mfqn]:/.test(key) ? caches.machines.get("m:here") : undefined);
const acts = sender(ui.result, host, () => render(), where, (line) => {
  state.invite = { open: true, line, ...(state.invite.stale !== undefined && { stale: state.invite.stale }), ...(state.invite.making && { making: true }) };
  // Pressing Add a machine is the ask to copy; when the answer comes too late for the clipboard, Copy is there.
  navigator.clipboard.writeText(line).then(() => { if (state.invite.line === line) { state.invite.copied = "yes"; render(); } }, () => undefined);
  // This runs inside a render that already drew the card without the line.
  queueMicrotask(() => { render(); focusInvite(".line button"); });
});
// On the page: while an act runs the card's own controls are off, and the focus they held is the page's.
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && state.invite.open && !link.picking()) closeInvite(); });

/** Into the card, unless the person already moved on to something else. */
function focusInvite(selector: string): void {
  const at = document.activeElement;
  if (at && at !== document.body && at.id !== "add-machine" && !ui.invite.contains(at)) return;
  (ui.invite.querySelector<HTMLElement>(selector) ?? ui.invite.querySelector<HTMLElement>(".close"))?.focus();
}

function closeInvite(refocus = true): void {
  state.invite = { open: false };
  render();
  if (refocus) document.getElementById("add-machine")?.focus();
}
// A press elsewhere on the board is the person moving on, as with any card over a page; the line below the card is part of it.
document.addEventListener("pointerdown", (event) => {
  const at = event.target as Element;
  if (state.invite.open && !ui.invite.contains(at) && !ui.result.contains(at) && !at.closest("#add-machine")) closeInvite(false);
});

/** Opens the card at once; the line comes with the answer, or is already known for an invite still open. */
function addMachine(here: Machine): void {
  // One ended a moment ago still shows open until the board catches up; it is not the one to copy.
  const live = here.card?.state === "open" && state.invite.ended !== here.card.until;
  state.invite = { ...state.invite, open: true, copied: undefined, ended: undefined };
  state.bringInvite = true;
  if (live && state.invite.line && state.invite.until === here.card?.until) copyLine();
  else if (live && here.acts.includes("machine-line")) inviteSend({ input: { act: "machine-line", on: "m:here" }, names: [], doing: "Getting the invite…", anchor: "invite" });
  else inviteSend({ input: { act: "machine-invite", on: "m:here", kind: "one" }, names: [], doing: "Making the invite…", anchor: "invite" });
  render();
  focusInvite(".line button");
}

function inviteSend(act: Act): void {
  state.invite = beforeSend(state.invite, act.input.act, state.board?.machines?.find((m) => m.key === "m:here")?.card?.until);
  state.bringInvite = state.invite.open;
  acts.send(act);
}

function copyLine(code?: HTMLElement): void {
  const line = state.invite.line;
  if (!line) return;
  navigator.clipboard.writeText(line).then(() => { state.invite.copied = "yes"; render(); }, () => {
    if (code) getSelection()?.selectAllChildren(code);
    state.invite.copied = "selected";
    render();
  });
}
const gripOf = (key: string) => ui.sea.querySelector<HTMLElement>(`[data-grip="${CSS.escape(key)}"]`);
const link = linker(ui.sea, [ui.asks, ui.side, ui.zones, ui.idle, ui.machines, ui.cuts, ui.links], {
  board: () => state.board,
  name: nameOf,
  busy: () => acts.busy(),
  drop(from, to, drop) {
    const [a, b] = [nameOf(from.key), nameOf(to.key)];
    if (drop.act === "unpair") acts.ask({ ...cutQuestion({ on: from.key, a: from.key, b: to.key, conversation: drop.conversation }, nameOf)!, at: () => where(to.key), back: gripOf(from.key) });
    else if (drop.act === "pair") acts.send({ input: { act: "pair", on: from.key, to: to.key }, names: [a], doing: `Asking ${a} to link with ${b}…`, anchor: to.key }, gripOf(from.key));
    else {
      acts.words({ title: `Introduce ${a} and ${b}`, told: "Each gets a prompt that says who the other is and how to message it, with your note if you write one.", anchor: to.key, back: gripOf(from.key),
        act: (text) => ({ input: { act: "introduce", on: from.key, to: to.key, text }, names: [a, b], doing: `Introducing ${a} and ${b}…`, done: `${a} and ${b} were introduced`, anchor: to.key }) });
    }
  },
  unfold(key) {
    state.open.add(key);
    state.unfolding = true;
    render();
    state.unfolding = false;
  },
  connect(to) {
    if (to.acts.includes("machine-invite")) { acts.send(inviteAct(to)); return; }
    joins.hold(to);
    acts.send({ input: { act: "machine-join", on: to.key }, names: [], doing: `Connecting to ${to.name}…`, anchor: to.key, until: joinedHere });
  },
  cut(el, sure) {
    const { a, b } = el.dataset;
    const cut = cutQuestion(el.dataset, nameOf);
    if (cut && sure) acts.send(cut.act);
    // The dot or the list's Cut is drawn anew while the question stands.
    else if (cut) acts.ask({ ...cut, at: () => [...document.querySelectorAll<HTMLElement>(".cut, .unlink")].find((c) => c.dataset.a === a && c.dataset.b === b) });
  },
});

const peek = peekCard((key) => (state.board ? peekWords(key, state.board, state.names, Date.now()) : undefined), () => link.picking());

async function load(): Promise<void> {
  if (state.loading) { state.again = true; return; }
  state.loading = true;
  try {
    const board = (await host.ask("board")) as Board;
    if (!state.board || board.revision >= state.board.revision) state.board = board;
    state.firstSeen ??= board.seen ?? 0;
    state.failed = false;
    state.at = Date.now();
  } catch {
    state.failed = true;
  } finally {
    state.loading = false;
  }
  render();
  if (state.again) { state.again = false; void load(); }
}

function open(key: string): void {
  host.ask("open", key).catch(() => acts.say(`${nameOf(key)}'s terminal could not be opened.`, key));
}

/** data-about: it is about a session, but pressing it does not open that session's terminal. */
function partyAt(target: EventTarget | null): string | undefined {
  const at = target instanceof Element ? target.closest<HTMLElement>("[data-party], [data-about]")?.dataset : undefined;
  return at?.party ?? at?.about;
}

function hueOfParty(board: Board): (key: string) => number {
  const project = new Map(board.parties.map((p) => [p.key, p.project]));
  return (key) => hueOf(project.get(key) ?? OUTSIDE.slice(2));
}

function render(): void {
  talk.hold();
  const board = state.board;
  const now = Date.now();
  state.lit = state.hover ?? partyAt(document.activeElement);
  fillNote(now);
  if (!board) return;
  const names = displayNames(board, board.parties);
  for (const app of board.apps ?? []) names.set(app.key, app.name);
  for (const contact of board.contacts ?? []) names.set(contact.key, contact.name);
  state.names = names;
  const parties = new Map(board.parties.map((p) => [p.key, p]));
  const hue = hueOfParty(board);
  document.body.classList.toggle("side", board.talk.length > 0);
  renderAsks(board, names, parties, now);
  renderHead(board);
  // Nothing moves under a drag but the group it opens: the cards stay where the person is aiming.
  if (!link.picking() || state.unfolding) {
    const layout = boardLayout(board, mem, state.open, now, narrow.matches ? ZONE_IDLE_NARROW : ZONE_IDLE_MAX);
    // A project keeps its place also while it rests in Idle.
    const keys = new Set([...board.parties, ...(board.apps ?? []), ...(board.contacts ?? []), ...layout.zones].map((p) => p.key));
    for (const p of board.parties) keys.add(zoneKey(p.project));
    state.kept = keepMemory(mem, store, keys, state.kept);
    // When no session is heard one sentence says so; marking every card would only make working ones look dead.
    const live = board.parties.some((p) => p.live);
    const unheard = (p: Party) => live && p.kind === "claude" && !p.live && p.state !== "quiet";
    // A card that has focus draws its own ring; focus on its row lights it as pointing does.
    const pointed = state.hover ?? document.activeElement?.closest<HTMLElement>("[data-about]")?.dataset.about;
    const input = { board, zones: layout.zones, pills: layout.pills, names, now, open: state.open, unheard, hue, ...(pointed && { hover: pointed }) };
    sea.paintZones(input);
    sea.paintIdle(input);
    const machines = renderMachines(board, names, now);
    renderEmpty(board);
    sea.paintLines([...layout.ties, ...machineTies(machines)], caches.machines, state.lit, input, !narrow.matches);
  }
  const arrived = talk.paint(board, state.firstSeen || undefined, { names, parties, now, hue, ...(state.lit && { lit: state.lit }) });
  if (!still.matches) arrivals(arrived.slice(-ARRIVALS_MAX));
  acts.paint(board, now);
  link.paint();
  peek.paint();
  fitOver();
  saveSeen(board);
}

/** The invite card and the line over the board are out of its flow, so the board grows to hold them: the dots and Talk then reach as far. */
function fitOver(): void {
  const top = ui.sea.getBoundingClientRect().top;
  const low = Math.max(0, ...[ui.invite, ui.result].filter((el) => !el.hidden).map((el) => el.getBoundingClientRect().bottom - top + OVER_PAD));
  const min = low ? `${Math.ceil(low)}px` : "";
  if (ui.sea.style.minHeight !== min) ui.sea.style.minHeight = min;
  // It opens below this machine, which may be low on the page, and grows as the line and End now come: in view until the person moves on.
  state.bringInvite &&= !ui.invite.hidden;
  if (state.bringInvite) ui.invite.scrollIntoView({ block: "nearest" });
}

/** A message under way: its line draws and a dot runs, then the card that heard shows the words and calms down. */
function arrivals(rows: ReturnType<typeof talk.paint>): void {
  const spots = new Map((state.board?.contacts ?? []).map((c) => [c.key, spotOf(c)]));
  for (const row of rows) {
    for (const to of row.to) {
      if (!to.key) continue;
      const [a, b] = [spots.get(row.from) ?? row.from, spots.get(to.key) ?? to.key];
      const route = sea.routes().find((r) => (r.a === a && r.b === b) || (r.b === a && r.a === b));
      const heard = () => hear(b, `${nameOf(row.from)}: ${row.text ?? ""}`);
      if (route) run(ui.lines, route.d, route.b === a, heard);
      else heard();
    }
  }
}

function hear(key: string, words: string): void {
  // Another machine's session has no line for the words; its name calms down as a card does.
  const chip = ui.machines.querySelector(`[data-chip="${CSS.escape(key)}"]`);
  if (chip) { chip.classList.add("hit"); setTimeout(() => chip.classList.remove("hit"), HEARD_MS); return; }
  const card = sea.cards.get(key);
  const small = card?.querySelector("small");
  if (!card || !small) return;
  small.dataset.was ??= small.textContent ?? "";
  // The card keeps its height, so nothing below it moves under the pointer.
  small.style.height = `${small.getBoundingClientRect().height}px`;
  card.classList.add("hit");
  small.textContent = words;
  small.classList.remove("swap");
  void small.offsetWidth;
  small.classList.add("swap");
  setTimeout(() => {
    // Drawn anew meanwhile, or a later message holds it.
    if (!small.isConnected || small.textContent !== words) return;
    card.classList.remove("hit");
    small.textContent = small.dataset.was ?? "";
    delete small.dataset.was;
    small.style.height = "";
  }, HEARD_MS);
}

function renderHead(board: Board): void {
  const { working, waiting, quiet } = counts(board.parties);
  // Only machines that joined count: one nearby, found or asking is not one of them yet.
  const joined = (board.machines ?? []).filter((m) => m.key.startsWith("m:")).length;
  const machines = joined > 1 ? joined : 0;
  const parts = ([[working, "working"], [waiting, "waiting"], [quiet, "idle"], [machines, "machines"]] as const).filter(([n, word]) => n || word === "working" || word === "idle");
  const sig = parts.flat().join("|");
  if (ui.head.dataset.sig === sig) return;
  ui.head.dataset.sig = sig;
  ui.head.replaceChildren(...parts.map(([n, word]) => {
    const span = element("span", word === "waiting" ? "waits" : "");
    if (word === "working" || word === "waiting") span.append(element("i"));
    span.append(element("strong", "", String(n)), ` ${word}`);
    return span;
  }));
}

/** Names given by more than one machine this board shows. */
function twinsOf(machines: readonly Machine[] | undefined): Set<string> {
  const seen = new Set<string>();
  const twins = new Set<string>();
  for (const m of machines ?? []) if (m.key !== "m:here") (seen.has(m.name) ? twins : seen).add(m.name);
  return twins;
}

function renderMachines(board: Board, names: ReadonlyMap<string, string>, now: number): Machine[] {
  // Answered, or refused: from here the switches show what the board says.
  if (!acts.busy()) wanted.clear();
  const held = joins.with(board.machines ?? [], now);
  const here = held.list.find((m) => m.key === "m:here");
  for (const j of here?.card?.joined ?? []) joinedAt.set(j.machine, Math.max(joinedAt.get(j.machine) ?? 0, j.at));
  // One that left may come back another way; an old time would then be wrong.
  for (const name of joinedAt.keys()) if (!held.list.some((m) => m.name === name && m.key.startsWith("m:") && m.key !== "m:here")) joinedAt.delete(name);
  const all = held.list.filter((m) => !standsAlready(m, held.list, joinedAt, now));
  // An invitation to this machine, or a machine asking in, is a question for the person, drawn at the top with the others.
  // Its inviter then needs no zone of its own, nor does a machine whose invitation let it in: it stands with the joined ones.
  const invites = new Set(held.list.filter((m) => m.state === "invites").map((m) => m.key.slice(2)));
  const list = all.filter((m) => m.state !== "invites" && m.state !== "asking" && !(m.invited?.state === "joined" && !m.acts.includes("machine-invite")) && !(m.key.startsWith("n:") && invites.has(m.key.slice(2))));
  const joining = held.joining;
  const twins = twinsOf(all);
  const card = here?.card;
  // Closed, the invite goes on working, so this machine's card keeps saying so.
  const kept = card?.state === "open" && here?.acts.includes("machine-invite-end") && !state.invite.open && !(acts.busy() && state.invite.ended === card.until);
  const mui = {
    board, names, ...(state.lit && { lit: state.lit }),
    send: acts.send, busy: acts.busy(), now, hold: (m: Machine) => joins.hold(m), add: () => { if (here) addMachine(here); }, twins, alone: here?.state === "alone", waits: Boolean(here?.waits),
    wanted, open: state.open, met: new Map((board.contacts ?? []).map((c) => [spotOf(c), c])),
    ...(kept && { invite: { says: cardSays(card, now), end: () => inviteSend({ input: { act: "machine-invite-end", on: "m:here" }, names: [], doing: "Ending the invite…", anchor: "m:here", done: "The invite is ended; machines already in stay in" }) } }),
    others: held.list.filter((m) => m.key.startsWith("m:") && m.key !== "m:here").length,
    renaming: state.renaming, rename: (on: boolean) => { if (state.renaming === on) return; state.renaming = on; render(); if (!on) setTimeout(() => { if (document.activeElement === document.body) document.querySelector<HTMLElement>("#machines .name-btn")?.focus(); }); },
    nearby: held.list.length > 1,
    ...(state.confirming && { confirming: state.confirming }), confirm: (what?: string) => { state.confirming = what; render(); },
  };
  const shown = machinesShown(list);
  reconcile(ui.machines, shown ? machineZones(list, joining, mui) : aloneKeyed(here, mui), caches.machines);
  paintInvite(ui.invite, here, state.invite, { send: inviteSend, busy: acts.busy(), now, close: closeInvite, copy: copyLine }, caches.machines.get("m:here"));
  return shown ? list : [];
}

function fillNote(now: number): void {
  ui.note.hidden = !state.failed;
  const text = state.failed ? `${host.lost}${state.at ? ` What you see is from ${agoWords(now - state.at)}.` : ""}` : "";
  if (ui.note.textContent !== text) ui.note.textContent = text;
}

function renderAsks(board: Board, names: ReadonlyMap<string, string>, parties: ReadonlyMap<string, Party>, now: number): void {
  const sorted = [...board.asks].sort((a, b) => a.since - b.since);
  const ask = { send: acts.send, busy: acts.busy(), now, open };
  reconcile(ui.asks, [...invitations(board.machines, { ...ask, twins: twinsOf(board.machines) }), ...sorted.map((a) => askKeyed(a, names, parties, ask))], caches.asks);
}

function renderEmpty(board: Board): void {
  const quiet = !board.talk.length;
  ui.empty.hidden = !quiet;
  if (!quiet) return;
  const sig = !board.parties.length ? "none" : board.parties.some((p) => p.live) ? "live" : "first";
  if (ui.empty.dataset.sig === sig) return;
  ui.empty.dataset.sig = sig;
  if (sig === "none") ui.empty.replaceChildren(element("strong", "", "No Claude Code session is running yet."), element("p", "", "Start one and it shows here."));
  // What it gives first, then the one thing to do, with the command set apart.
  else if (sig === "first") ui.empty.replaceChildren(element("strong", "", "No messages yet."), element("p", "", "To see what your sessions say to each other, quit each one in its terminal, then run"), element("code", "", "claude --resume"), element("p", "", "It keeps the conversation."));
  else ui.empty.replaceChildren(element("strong", "", "Nothing said yet."), element("p", "", "When one session messages another, or hands work to Codex or Grok, it shows here."));
}

/** The newest row shown while the page is open is where the person stopped reading; Orca closes a hidden panel. */
function saveSeen(board: Board): void {
  const newest = board.talk.reduce((max, row) => Math.max(max, row.at), 0);
  // Only while someone is really looking: a panel left open in the background must not move the line.
  const looking = document.visibilityState === "visible" && Date.now() - state.looked < LOOK_MS;
  if (!looking || !newest || newest <= state.savedSeen || Date.now() - state.savedAt < SEEN_EVERY_MS) return;
  state.savedSeen = newest;
  state.savedAt = Date.now();
  host.ask("seen", newest).catch(() => undefined);
}

function relight(): void {
  if ((state.hover ?? partyAt(document.activeElement)) !== state.lit) render();
}

document.addEventListener("click", (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>("[data-party], [data-project]");
  if (!target) return;
  const { party, project } = target.dataset;
  if (party) { if (state.board?.parties.find((p) => p.key === party)?.opens) open(party); return; }
  if (state.open.has(project!)) state.open.delete(project!);
  else state.open.add(project!);
  render();
  document.querySelector<HTMLElement>(`[data-project="${CSS.escape(project!)}"]`)?.focus();
});
document.addEventListener("board-redraw", () => render());
document.addEventListener("pointerover", (event) => {
  const path = (event.target as Element).closest?.("#lines path[data-a]");
  for (const cut of ui.cuts.children) cut.classList.toggle("near", Boolean(path) && (cut as HTMLElement).dataset.a === path!.getAttribute("data-a") && (cut as HTMLElement).dataset.b === path!.getAttribute("data-b"));
  state.hover = partyAt(event.target);
  relight();
});
document.documentElement.addEventListener("pointerleave", () => { state.hover = undefined; relight(); });
document.addEventListener("focusin", relight);
// After a redraw moves focus to the new copy of a button, the old one's focusout must not unlight it.
document.addEventListener("focusout", () => queueMicrotask(relight));
roam(ui.sea);
for (const type of ["wheel", "touchmove", "keydown", "pointerdown"]) addEventListener(type, () => { state.bringInvite = false; }, { passive: true, capture: true });
for (const type of ["pointermove", "keydown", "scroll", "focus"]) addEventListener(type, () => { state.looked = Date.now(); }, { passive: true, capture: true });
// What these do changes sizes again, so it waits for the next frame: within the same one the browser reports a loop.
const onSize = (el: HTMLElement, then: () => void) => new ResizeObserver(() => requestAnimationFrame(then)).observe(el);
// The question card stays in view.
onSize(ui.asks, () => document.documentElement.style.setProperty("--asks-h", getComputedStyle(ui.asks).position === "sticky" ? `${ui.asks.offsetHeight}px` : "0px"));
let lastSize = "";
onSize(ui.sea, () => {
  const size = `${document.documentElement.clientWidth}x${ui.sea.clientHeight}`;
  if (size !== lastSize) { lastSize = size; render(); }
});
setInterval(() => { if (document.visibilityState === "visible") void load(); }, TICK_MS);
host.listen("changed", (revision) => {
  if (typeof revision !== "number" || !state.board || revision > state.board.revision || state.failed) void load();
});
void load();
