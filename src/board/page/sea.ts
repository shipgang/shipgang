// The board: a zone per project with its cards in three columns, the idle projects as pills, and the lines between cards.
import type { Board, Party } from "../view.ts";
import { appCard, contactCard, partyCard, partyLine, type Look } from "./cards.ts";
import { markOf } from "./marks.ts";
import { element, type Keyed, reconcile } from "./dom.ts";
import { type Box, boxesOf, linesMarkup, type Route, groundOf, inOrder, routesOf } from "./lines.ts";
import { counts } from "./model.ts";
import { type Pill, type Side, type Tie, type Zone } from "./zones.ts";

export type SeaUi = { sea: HTMLElement; zones: HTMLElement; idle: HTMLElement; lines: SVGSVGElement; cuts: HTMLElement; links: HTMLElement };
export type SeaInput = {
  board: Board; zones: readonly Zone[]; pills: readonly Pill[]; names: ReadonlyMap<string, string>; now: number;
  hover?: string; open: ReadonlySet<string>; unheard: (party: Party) => boolean; hue: (key: string) => number;
};

const MARKS_MAX = 3;

function marks(parties: readonly Party[]): HTMLElement {
  const count = new Map<string, { n: number; party: Party }>();
  for (const p of parties) { const id = p.agent ?? p.kind; const c = count.get(id); count.set(id, { n: (c?.n ?? 0) + 1, party: c?.party ?? p }); }
  const box = element("span", "marks");
  box.append(...[...count.values()].sort((a, b) => b.n - a.n).slice(0, MARKS_MAX).map((c) => markOf(c.party, true)));
  return box;
}

/** Under its project's own heading the project in a name only takes the room of what tells two of them apart. */
const inProject = (name: string, party: Party, project: string) => (party.project === project ? name.replace(` · ${project}`, "") : name);

export function seaView(ui: SeaUi) {
  const cards = new Map<string, HTMLElement>();
  const zoneCache = new Map<string, HTMLElement>();
  const idleCache = new Map<string, HTMLElement>();
  const cutCache = new Map<string, HTMLElement>();
  const linkCache = new Map<string, HTMLElement>();
  let routes: Route[] = [];
  let drawnFor = "";

  /** One idle session is that session, with its name, its terminal and its own circle; more of one project are a group to open. */
  const single = (pill: Pill, input: SeaInput): Keyed => {
    const party = pill.parties[0]!;
    const name = input.names.get(party.key) ?? party.name;
    return partyCard(party, name, name === pill.label || name.includes(` · ${pill.label}`) ? "" : pill.label, { side: "right", hub: false, hue: pill.hue, unheard: false, hovered: input.hover === party.key });
  };

  function cardFor(key: string, side: Side, hue: number, project: string, input: SeaInput): Keyed | undefined {
    const { board, names, now } = input;
    const look: Look = { side, hub: side === "mid", hue, unheard: false, hovered: input.hover === key };
    const party = board.parties.find((p) => p.key === key);
    if (party) return partyCard(party, inProject(names.get(key) ?? party.name, party, project), partyLine(party, board, names, now), { ...look, unheard: input.unheard(party) });
    const app = board.apps?.find((a) => a.key === key);
    if (app) return appCard(app, names, now, look);
    const contact = board.contacts?.find((c) => c.key === key);
    return contact && contactCard(contact, now, look);
  }

  const column = (el: Element, keys: readonly string[], side: Side, hue: number, project: string, input: SeaInput) =>
    reconcile(el as HTMLElement, keys.flatMap((k) => { const c = cardFor(k, side, hue, project, input); return c ? [c] : []; }), cards);

  function zoneKeyed(zone: Zone, input: SeaInput): Keyed {
    const { working, waiting } = counts(input.board.parties.filter((p) => [zone.hub, ...zone.left, ...zone.right].includes(p.key)));
    // Alone in its project, its card says it all.
    const head = zone.parties < 2 ? "" : `${zone.parties} here${working ? ` · ${working} working` : ""}${waiting ? " · " : ""}`;
    const waits = head && waiting ? `${waiting} waiting` : "";
    return {
      key: zone.key, sig: [zone.title, head, waits, zone.hue].join("|"),
      make: () => {
        const el = element("section", "zone");
        const gang = element("div", "gang");
        gang.append(element("div", "col left"), element("div", "col mid"), element("div", "col right"));
        el.append(element("h2"), gang, element("div", "fold"));
        return el;
      },
      fill: (el) => {
        el.style.setProperty("--hue", String(zone.hue));
        el.classList.toggle("flat", !zone.hub);
        el.classList.toggle("small", zone.left.length + zone.right.length + (zone.hub ? 1 : 0) <= 3);
        el.setAttribute("aria-label", zone.title);
        const h = el.querySelector("h2")!;
        const count = element("span", "", head);
        if (waits) count.append(element("span", "waits", waits));
        h.replaceChildren(zone.title, ...(head ? [count] : []));
      },
    };
  }

  function paintZones(input: SeaInput): void {
    const els = reconcile(ui.zones, input.zones.map((z) => zoneKeyed(z, input)), zoneCache);
    input.zones.forEach((zone, i) => {
      const el = els[i]!;
      const [left, mid, right] = el.querySelectorAll(".col");
      // A side with nobody on it takes no room.
      el.querySelector(".gang")!.className = `gang${zone.left.length ? " l" : ""}${zone.right.length ? " r" : ""}${zone.hub ? "" : " flat"}`;
      column(left!, zone.left, "left", zone.hue, zone.label, input);
      column(mid!, zone.hub ? [zone.hub] : [], "mid", zone.hue, zone.label, input);
      column(right!, zone.right, "right", zone.hue, zone.label, input);
      const fold = el.querySelector<HTMLElement>(".fold")!;
      const opened = input.open.has(zone.key);
      const more = zone.folded.length || opened;
      fold.hidden = !more;
      if (more) {
        const sig = `${zone.folded.length}|${opened}`;
        if (fold.dataset.sig !== sig) {
          fold.dataset.sig = sig;
          const b = Object.assign(element("button", "pill", opened ? "Fewer" : `${zone.folded.length} more idle`), { type: "button" as const });
          b.dataset.project = zone.key;
          b.dataset.more = `See ${zone.folded.length} more of ${zone.title}`;
          b.setAttribute("aria-expanded", String(opened));
          fold.replaceChildren(b);
        }
      }
    });
  }

  function paintIdle(input: SeaInput): void {
    const total = input.pills.reduce((n, p) => n + p.parties.length, 0);
    ui.idle.hidden = !total;
    const h = ui.idle.querySelector("h2")!;
    const text = `${total}`;
    if (h.dataset.sig !== text) { h.dataset.sig = text; h.replaceChildren("Idle", element("span", "", text)); }
    const items: Keyed[] = input.pills.map((pill) => {
      const opened = input.open.has(pill.key);
      if (pill.parties.length === 1) return { key: pill.key, sig: "one", make: () => element("div", "idle-project"), fill: (el) => { el.className = "idle-project"; el.replaceChildren(element("div", "one")); } };
      return {
        key: pill.key, sig: [pill.label, pill.parties.length, opened, pill.hue, pill.parties.map((p) => p.agent ?? p.kind).join()].join("|"),
        make: () => element("div", "idle-project"),
        fill: (el) => {
          el.classList.toggle("open", opened);
          el.style.setProperty("--hue", String(pill.hue));
          const b = Object.assign(element("button", "pill"), { type: "button" as const });
          b.dataset.project = pill.key;
          b.setAttribute("aria-expanded", String(opened));
          b.title = opened ? "Fold these back" : `Show these ${pill.parties.length}`;
          b.dataset.more = `See the ${pill.parties.length} sessions of ${pill.label}`;
          b.append(marks(pill.parties), pill.label, element("span", "", String(pill.parties.length)));
          el.replaceChildren(b, ...(opened ? [element("div", "col opened")] : []));
        },
      };
    });
    const els = reconcile(ui.idle.querySelector<HTMLElement>(".pills")!, items, idleCache);
    input.pills.forEach((pill, i) => {
      const one = els[i]!.querySelector<HTMLElement>(".one");
      if (one) reconcile(one, [single(pill, input)], cards);
      const list = els[i]!.querySelector(".opened");
      if (list) column(list, pill.parties.map((p) => p.key), "right", pill.hue, pill.label, input);
    });
  }

  /** Lines where there is room for them; the links, then, as a list with their Cut. */
  function paintLines(ties: readonly Tie[], zones: ReadonlyMap<string, HTMLElement>, lit: string | undefined, input: SeaInput, drawn: boolean): Route[] {
    const w = ui.sea.clientWidth;
    // Measured without the lines themselves, or the page could only ever grow.
    ui.lines.setAttribute("height", "0");
    const h = ui.sea.scrollHeight;
    ui.lines.setAttribute("viewBox", `0 0 ${w} ${h}`);
    ui.lines.setAttribute("width", String(w));
    ui.lines.setAttribute("height", String(h));
    const chips = new Map([...ui.sea.querySelectorAll<HTMLElement>("#machines .pill[data-chip]")].map((el) => [el.dataset.chip!, el]));
    const boxes = drawn ? boxesOf(ui.sea, new Map([...cards, ...zones, ...chips])) : new Map<string, Box>();
    const ground = { ...groundOf(ui.sea), width: w, height: h };
    // Finding a way is the dear part, and most redraws move nothing.
    const pairs = inOrder(ties);
    const sig = JSON.stringify([pairs, [...boxes], ground]);
    if (sig !== drawnFor) { drawnFor = sig; routes = routesOf(pairs, boxes, ground); }
    const markup = linesMarkup(routes, lit, input.hue);
    if (ui.lines.dataset.sig !== markup) {
      ui.lines.innerHTML = markup;
      ui.lines.dataset.sig = markup;
      // The web page's CSP refuses style attributes in markup; set through the CSSOM, the hue holds.
      for (const p of ui.lines.querySelectorAll<SVGPathElement>("path[data-hue]")) p.style.setProperty("--hue", p.dataset.hue!);
    }
    const cuts = routes.filter((r) => r.tie.cut);
    reconcile(ui.cuts, cuts.map((r) => cutKeyed(r, input.names)), cutCache);
    const cuttable = drawn ? [] : ties.filter((t) => t.cut);
    reconcile(ui.links, cuttable.map((t) => linkKeyed(t, input.names)), linkCache);
    return routes;
  }

  return { paintZones, paintIdle, paintLines, cards, routes: () => routes };
}

const cutWords = (tie: Tie, names: ReadonlyMap<string, string>) => {
  const [a, b] = [names.get(tie.a) ?? tie.a, names.get(tie.b) ?? tie.b];
  return tie.cut?.app ? `Cut: ${b} may no longer ask ${a}` : `Cut the link between ${a} and ${b}`;
};

function cutData(el: HTMLElement, tie: Tie): void {
  el.dataset.on = tie.cut!.on;
  if (tie.cut!.conversation) el.dataset.conversation = tie.cut!.conversation;
  if (tie.cut!.app) el.dataset.app = tie.cut!.app;
  el.dataset.a = tie.a;
  el.dataset.b = tie.b;
}

/** On the line itself: a dot, and the word when the line is pointed at or the dot is focused. */
function cutKeyed(route: Route, names: ReadonlyMap<string, string>): Keyed {
  const words = cutWords(route.tie, names);
  return {
    key: `${route.a}|${route.b}`, sig: [route.mid.x, route.mid.y, words].join("|"),
    make: () => {
      const b = Object.assign(element("button", "cut"), { type: "button" as const });
      b.append(element("span", "", "Cut"));
      return b;
    },
    fill: (el) => {
      cutData(el, route.tie);
      el.style.transform = `translate(${route.mid.x}px, ${route.mid.y}px)`;
      el.dataset.tip = `${words}: press, or pull the dot off the line`;
      el.setAttribute("aria-label", words);
    },
  };
}

function linkKeyed(tie: Tie, names: ReadonlyMap<string, string>): Keyed {
  const [a, b] = [names.get(tie.a) ?? tie.a, names.get(tie.b) ?? tie.b];
  return {
    key: `${tie.a}|${tie.b}`, sig: [a, b, tie.waiting].join("|"),
    make: () => element("li", "link-row"),
    fill: (el) => {
      const cut = Object.assign(element("button", "unlink link", "Cut"), { type: "button" as const });
      cutData(cut, tie);
      cut.setAttribute("aria-label", cutWords(tie, names));
      el.replaceChildren(element("span", "", `${a} → ${b} · ${tie.waiting ? "linking" : "linked"}`), cut);
    },
  };
}
