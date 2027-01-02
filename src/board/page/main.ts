// The board page, for Orca's panel and for /shipgang web: draws the Board its host sends, and asks for the next one when told.
import type { Board, Machine } from "../view.ts";
import { reconcile, roam } from "./dom.ts";
import { transport } from "./transport.ts";
import { linker } from "./link.ts";
import { paintEmpty, restarts, unsaid } from "./empty.ts";
import { hereKeyed, joinHold, machineBoxes, TOOLS } from "./machines.ts";
import { type Act, sender } from "./send.ts";
import { cutQuestion } from "./acts.ts";
import { beforeSend, paintInvite, type InviteState } from "./invite.ts";
import { cardSays } from "../../../plugin/shared/invite-words.ts";
import { waitings } from "./asks.ts";
import { invitations, standsAlready } from "./nearby.ts";
import { header } from "./head.ts";
import { run } from "./lines.ts";
import { peekCard, peekWords } from "./peek.ts";
import { seaView } from "./sea.ts";
import { talker } from "./talk.ts";
import { agoWords, displayNames } from "./model.ts";
import { youBox } from "./you.ts";
import { boardLayout, keepMemory, keptMemory, PLAIN, spotOf, tieHue, zoneKey } from "./zones.ts";

/** Also keeps the host's lease: a host stops watching a page that has not asked for 90 s. */
const TICK_MS = 30_000;
const SEEN_EVERY_MS = 30_000;
/** "You were here" moves only after someone moved, pressed or scrolled within this long. */
const LOOK_MS = 60_000;
/** A burst of rows moves at most this many dots; the rest just appear. */
const ARRIVALS_MAX = 8;
/** Room kept under a card that sits over the board. */
const OVER_PAD = 16;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const ui = {
  bar: $("bar"), you: $("you"), asks: $("asks"), moreAsks: $("more-asks"), head: $("head"), find: $<HTMLInputElement>("find"), theme: $("theme"),
  sea: $("sea"), note: $("note"), empty: $("empty"), here: $("here"), tools: $("tools"), zones: $("zones"), frame: $("frame"), none: $("none"), away: $("away"), outside: $("outside"), machines: $("machines"),
  cuts: $("cuts"), result: $("result"), invite: $("invite"), talk: $("talk"), side: $("side"), unsaid: $("unsaid"), fresh: $("fresh"),
  lines: document.getElementById("lines") as unknown as SVGSVGElement,
};
const host = transport();
document.documentElement.classList.toggle("orca", Boolean((globalThis as { orca?: unknown }).orca));
const still = matchMedia("(prefers-reduced-motion: reduce)");
/** One column, with the cables in the margin left of it; as in the page's styles. */
const narrow = matchMedia("(max-width: 759px)");

const state = {
  board: undefined as Board | undefined,
  at: 0, failed: false, again: false,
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
};
// Orca's panel may run without storage, or refuse it: then the order holds only while the page is open.
const store = (() => { try { return localStorage; } catch { return undefined; } })();
const mem = keptMemory(store);
const joins = joinHold();
const wanted = new Map<string, boolean>();
/** When an invite let each machine in, kept after that invite ends: for its first minute it may still be heard nearby too. */
const joinedAt = new Map<string, number>();
const caches = { machines: new Map<string, HTMLElement>() };
const sea = seaView(ui);
const toRestart = restarts();
const you = youBox(ui, narrow, () => render());
const talk = talker(ui.talk, ui.side, ui.fresh, still);
const head = header(ui, store, () => render(), () => ui.sea.querySelector<HTMLElement>("#zones .party:not([hidden]) .t, .chip:not([hidden])")?.focus());

const nameOf = (key: string) => state.names.get(key) ?? state.board?.parties.find((p) => p.key === key)?.name ?? state.board?.machines?.find((m) => m.key === key)?.name ?? key;
/** What this machine's own acts were pressed on. */
const hereAt = () => caches.machines.get(TOOLS) ?? caches.machines.get("m:here");
const where = (key: string) => (key === "invite" && !ui.invite.hidden ? ui.invite : key === "m:here" ? hereAt() : undefined) ?? sea.cards.get(key) ?? caches.machines.get(key) ?? you.at(key)
  // A machine that went, as one removed does, leaves its line to this machine's card.
  ?? (/^[mfqn]:/.test(key) ? hereAt() : undefined);
const acts = sender(ui.result, host, () => render(), where, (line) => {
  state.invite = { open: true, line, ...(state.invite.stale !== undefined && { stale: state.invite.stale }), ...(state.invite.making && { making: true }) };
  // Pressing Add a machine is the ask to copy; when the answer comes too late for the clipboard, Copy is there.
  navigator.clipboard.writeText(line).then(() => { if (state.invite.line === line) { state.invite.copied = "yes"; render(); } }, () => undefined);
  // This runs inside a render that already drew the card without the line.
  queueMicrotask(() => { render(); focusInvite(".line button"); });
}, async () => { await load(); return state.failed ? host.lost : undefined; });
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
const roaming = roam(ui.sea);
const rowOf = (key: string) => ui.sea.querySelector<HTMLElement>(`.t[data-party="${CSS.escape(key)}"]`);
const gripOf = (key: string) => ui.sea.querySelector<HTMLElement>(`[data-grip="${CSS.escape(key)}"]`);
const link = linker(ui.sea, [ui.bar, ui.side, ui.here, ui.tools, ui.zones, ui.outside, ui.machines, ui.cuts], {
  board: () => state.board,
  name: nameOf,
  busy: () => acts.busy() || state.failed,
  drop(from, to, drop) {
    const [a, b] = [nameOf(from.key), nameOf(to.key)];
    if (drop.act === "unpair") acts.ask({ ...cutQuestion({ on: from.key, a: from.key, b: to.key, conversation: drop.conversation }, nameOf)!, at: () => where(to.key), back: gripOf(from.key) });
    else if (drop.act === "pair") acts.send({ input: { act: "pair", on: from.key, to: to.key }, names: [a], doing: `Asking ${a} to link with ${b}…`, anchor: to.key }, gripOf(from.key));
    else {
      acts.words({ title: `Introduce ${a} and ${b}`, told: "Starts a turn in both right away and can't be taken back. Each is told who the other is and how to message it, with your note if you write one.", anchor: to.key, back: gripOf(from.key),
        act: (text) => ({ input: { act: "introduce", on: from.key, to: to.key, text }, names: [a, b], doing: `Introducing ${a} and ${b}…`, done: `${a} and ${b} were introduced`, anchor: to.key }) });
    }
  },
  cut(el, sure) {
    const { a, b } = el.dataset;
    const cut = cutQuestion(el.dataset, nameOf);
    if (cut && sure) acts.send(cut.act);
    // The dot is drawn anew while the question stands.
    else if (cut) acts.ask({ ...cut, at: () => [...document.querySelectorAll<HTMLElement>(".cut")].find((c) => c.dataset.a === a && c.dataset.b === b) });
  },
});

const peek = peekCard({
  words: (key) => (state.board ? peekWords(key, state.board, state.names, Date.now()) : undefined), off: () => link.picking() || acts.asking() || state.invite.open, open,
  cut: (cut, row) => { const q = cutQuestion(cut, nameOf); if (q && !acts.busy()) acts.ask({ ...q, at: () => where(row), back: rowOf(row) }); },
});

let loading: Promise<void> | undefined;
/** One at a time: asked for meanwhile, it asks once more after. */
function load(): Promise<void> {
  if (loading) { state.again = true; return loading; }
  loading = ask();
  return loading;
}

async function ask(): Promise<void> {
  try {
    const board = (await host.ask("board")) as Board;
    if (!state.board || board.revision >= state.board.revision) state.board = board;
    state.firstSeen ??= board.seen ?? 0;
    state.failed = false;
    state.at = Date.now();
    acts.unsay(host.lost);
  } catch {
    state.failed = true;
  }
  loading = undefined;
  render();
  if (state.again) { state.again = false; void load(); }
}

async function open(key: string): Promise<void> {
  const from = acts.pressed();
  const went = await host.ask("open", key).then((r) => (r as { focused?: boolean } | null)?.focused !== false, () => false);
  if (went) return;
  await load();
  acts.say(state.failed ? host.lost : `${nameOf(key)}'s terminal could not be opened.`, key, from);
}

// What the page shows once nobody answers is from before, so every press gets the one thing to do, and asks again.
for (const type of ["click", "submit"]) {
  addEventListener(type, (event) => {
    const at = event.target as Element;
    if (!state.failed || !at.closest("main, .peek") || !at.closest("button, input, label, summary, form") || at.closest(".close")) return;
    event.preventDefault();
    event.stopPropagation();
    acts.say(host.lost);
    void load();
  }, true);
}

/** data-about: it is about a session, but pressing it does not open that session's terminal. */
function partyAt(target: EventTarget | null): string | undefined {
  const at = target instanceof Element ? target.closest<HTMLElement>("[data-party], [data-about]")?.dataset : undefined;
  return at?.party ?? at?.about;
}

function render(): void {
  talk.hold();
  const board = state.board;
  const now = Date.now();
  state.lit = state.hover ?? partyAt(document.activeElement);
  you.lost(state.failed ? host.lost : undefined, state.at ? ` What you see is from ${agoWords(now - state.at)}.` : "");
  if (!board) { ui.empty.hidden = state.failed; return; }
  const names = displayNames(board, board.parties);
  for (const app of board.apps ?? []) names.set(app.key, app.name);
  for (const contact of board.contacts ?? []) names.set(contact.key, contact.name);
  state.names = names;
  const parties = new Map(board.parties.map((p) => [p.key, p]));
  const old = toRestart(board.parties, now);
  ui.unsaid.hidden = !unsaid(board, old);
  document.body.classList.toggle("side", board.talk.length > 0 || !ui.unsaid.hidden);
  ui.frame.hidden = !board.parties.length && !board.machines?.some((m) => m.key === "m:here");
  const ask = { send: acts.send, busy: acts.busy(), now, open: (key: string) => void open(key) };
  const waiting = [...invitations(board.machines, { ...ask, twins: twinsOf(board.machines) }), ...waitings(board, names, parties, ask)].sort((a, b) => a.since - b.since);
  you.paint(waiting, now, state.failed);
  head.paint(board, state.failed ? 0 : waiting.length);
  const layout = boardLayout(board, mem, now, sea.packs(board));
  const leads = new Set(layout.zones.flatMap((z) => (z.lead ? [z.lead] : [])));
  const hueOfTie = (tie: Parameters<typeof tieHue>[0]) => tieHue(tie, mem, leads);
  // Nothing moves under a drag: the rows stay where the person is aiming.
  if (!link.picking()) {
    const keys = new Set([...board.parties, ...(board.apps ?? []), ...(board.contacts ?? [])].map((p) => p.key));
    for (const p of board.parties) keys.add(zoneKey(p.project));
    state.kept = keepMemory(mem, store, keys, state.kept);
    // A row that has focus draws its own ring; focus on its row in Talk lights it as pointing does.
    const pointed = state.hover ?? document.activeElement?.closest<HTMLElement>("[data-about]")?.dataset.about;
    const asks = new Map(board.asks.flatMap((a) => (a.kind === "pairing" ? [] : [[a.key, a] as const])));
    const input = { board, layout, names, now, asks, hit: head.hit, find: head.sought(), hue: (key: string) => mem.hues.get(key) ?? PLAIN, tieHue: hueOfTie, ...(pointed && { hover: pointed }) };
    renderMachines(board, names, now);
    sea.paintZones(input);
    paintEmpty(ui.empty, board, old, names);
    cables = () => sea.paintLines(layout.ties, state.lit, input, narrow.matches);
    stand();
    cables();
    roaming();
  }
  const arrived = talk.paint(board, state.firstSeen || undefined, { names, parties, now, ...(state.lit && { lit: state.lit }) });
  if (!still.matches) arrivals(arrived.slice(-ARRIVALS_MAX), hueOfTie);
  acts.paint(board, now);
  link.paint();
  peek.paint();
  fitOver();
  saveSeen(board);
}

let cables: () => void = () => undefined;
let stood = 0;
/** The other machines stay in view while they fit there, and their cables go with them. */
function stand(): void {
  const on = !narrow.matches && ui.bar.offsetHeight + ui.away.offsetHeight + 2 * OVER_PAD <= innerHeight;
  ui.sea.classList.toggle("stays", on);
  stood = ui.away.offsetTop;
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

/** A message under way: a dot along its cable. Its words are in Talk, where the new row lights up. */
function arrivals(rows: ReturnType<typeof talk.paint>, hue: (tie: Parameters<typeof tieHue>[0]) => number): void {
  const spots = new Map((state.board?.contacts ?? []).map((c) => [c.key, spotOf(c)]));
  for (const row of rows) {
    for (const to of row.to) {
      if (!to.key) continue;
      const [a, b] = [spots.get(row.from) ?? row.from, spots.get(to.key) ?? to.key];
      const route = sea.routes().find((r) => (r.a === a && r.b === b) || (r.b === a && r.a === b));
      if (route) run(ui.lines, route.d, route.b === a, hue(route.tie));
    }
  }
}

/** Names given by more than one machine this board shows. */
function twinsOf(machines: readonly Machine[] | undefined): Set<string> {
  const seen = new Set<string>();
  const twins = new Set<string>();
  for (const m of machines ?? []) if (m.key !== "m:here") (seen.has(m.name) ? twins : seen).add(m.name);
  return twins;
}

function renderMachines(board: Board, names: ReadonlyMap<string, string>, now: number): void {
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
    send: acts.send, busy: acts.busy(), now, hold: (m: Machine) => joins.hold(m), add: () => { if (here) addMachine(here); }, twins, alone: here?.state === "alone", waits: Boolean(here?.waits), here: here?.name ?? "this machine",
    // What the person looks for may be behind a fold.
    wanted, open: head.sought() ? new Set(list.map((m) => m.key)) : state.open, met: new Map((board.contacts ?? []).map((c) => [spotOf(c), c])),
    ...(kept && { invite: { says: cardSays(card, now), end: () => inviteSend({ input: { act: "machine-invite-end", on: "m:here" }, names: [], doing: "Ending the invite…", anchor: "m:here", done: "The invite is ended; machines already in stay in" }) } }),
    others: held.list.filter((m) => m.key.startsWith("m:") && m.key !== "m:here").length,
    renaming: state.renaming, rename: (on: boolean) => { if (state.renaming === on) return; state.renaming = on; render(); if (!on) setTimeout(() => { if (document.activeElement === document.body) document.querySelector<HTMLElement>("#here .name-btn")?.focus(); }); },
    nearby: held.list.length > 1, narrow: narrow.matches,
    ...(state.confirming && { confirming: state.confirming }), confirm: (what?: string) => { state.confirming = what; render(); },
  };
  const [top, tools] = hereKeyed(here, mui);
  reconcile(ui.here, [top], caches.machines);
  reconcile(ui.tools, tools ? [tools] : [], caches.machines);
  reconcile(ui.machines, machineBoxes(list, joining, mui), caches.machines);
  ui.sea.classList.toggle("two", ui.machines.childElementCount > 0 || (board.apps ?? []).length > 0 || (board.contacts ?? []).some((c) => !c.in));
  paintInvite(ui.invite, here, state.invite, { send: inviteSend, busy: acts.busy(), now, close: closeInvite, copy: copyLine }, [...document.querySelectorAll<HTMLElement>("#add-machine")].find((b) => b.offsetParent) ?? where("m:here"));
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
  // The card knows what a press on a session's own row does.
  if (!target || target.dataset.peek) return;
  const { party, project } = target.dataset;
  if (party) { if (state.board?.parties.find((p) => p.key === party)?.opens) void open(party); return; }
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
for (const type of ["wheel", "touchmove", "keydown", "pointerdown"]) addEventListener(type, () => { state.bringInvite = false; }, { passive: true, capture: true });
for (const type of ["pointermove", "keydown", "scroll", "focus"]) addEventListener(type, () => { state.looked = Date.now(); }, { passive: true, capture: true });
// What these do changes sizes again, so it waits for the next frame: within the same one the browser reports a loop.
const onSize = (el: HTMLElement, then: () => void) => new ResizeObserver(() => requestAnimationFrame(then)).observe(el);
const follow = () => { if (ui.away.offsetTop !== stood) { stood = ui.away.offsetTop; cables(); link.paint(); } };
// The head stays in view, with what waits; Talk beside the board starts under it, and what takes focus never hides there.
onSize(ui.bar, () => { document.documentElement.style.setProperty("--bar", `${ui.bar.offsetHeight}px`); follow(); });
let lastSize = "";
onSize(ui.sea, () => {
  const size = `${document.documentElement.clientWidth}x${ui.sea.clientHeight}`;
  if (size !== lastSize) { lastSize = size; render(); }
});
let moving = false;
addEventListener("scroll", () => { if (!moving) { moving = true; requestAnimationFrame(() => { moving = false; follow(); }); } }, { passive: true });
const visible = () => document.visibilityState === "visible";
setInterval(() => { if (visible()) void load(); }, TICK_MS);
// Each load keeps the board watched and built, which nobody looks at in a hidden tab.
document.addEventListener("visibilitychange", () => { if (visible()) void load(); });
host.listen("changed", (revision) => {
  if (!visible()) return;
  if (typeof revision !== "number" || !state.board || revision > state.board.revision || state.failed) void load();
});
void load();
