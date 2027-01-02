// The switchboard: a card per project with a row per session, what is outside this machine beside them, and the cables between rows.
import type { Ask, Board, Party } from "../view.ts";
import { appRow, contactRow, type Look, partyRow } from "./cards.ts";
import { element, type Keyed, reconcile } from "./dom.ts";
import { inOrder, lineLooks, lineOf, measure, type Route, routesOf } from "./lines.ts";
import { inProject, sharedStart } from "./model.ts";
import { type Layout, type Tie, type Zone } from "./zones.ts";

export type SeaUi = { sea: HTMLElement; zones: HTMLElement; none: HTMLElement; outside: HTMLElement; machines: HTMLElement; lines: SVGSVGElement; cuts: HTMLElement };
export type SeaInput = {
  board: Board; layout: Layout; names: ReadonlyMap<string, string>; now: number; asks: ReadonlyMap<string, Ask>;
  /** Whether the person looks for this name; the others are out of the way meanwhile. find: what they typed. */
  hit: (name: string) => boolean; find: string;
  hover?: string; hue: (key: string) => number; tieHue: (tie: Tie) => number;
};

/** Up to this many sessions the lead stands beside its project, with the cables in between; with more, each project is one card in columns. */
const FEW = 14;
/** Packed once, the board opens up again only under this many, so one session more or less does not turn it over. */
const FEW_AGAIN = 11;
/** A lead beside its project takes this width. */
const BESIDE_MIN = 560;
const COLUMN_MIN = 270;
const COLUMN_GAP = 64;
const COLUMNS_MAX = 4;
/** From this many cables on, the ones not pointed at are fainter. */
const MANY = 20;
const ROW = 50;
const HEAD = 50;

export function seaView(ui: SeaUi) {
  const cards = new Map<string, HTMLElement>();
  const zoneCache = new Map<string, HTMLElement>();
  const columnCache = new Map<string, HTMLElement>();
  const cutCache = new Map<string, HTMLElement>();
  /** The column each card was put in; it holds until the number of columns changes. */
  let put = { columns: 0, in: new Map<string, number>() };
  let packed = false;
  let routes: Route[] = [];
  let drawnFor = "";

  /** Decided before the layout, as a small project stands by itself only where there is room. */
  function packs(board: Board): boolean {
    const n = board.parties.length;
    packed = n > (packed ? FEW_AGAIN : FEW);
    return packed;
  }

  /** What the names of each project begin with alike. */
  function startsOf(input: SeaInput): Map<string, string> {
    const names = new Map<string, string[]>();
    for (const p of input.board.parties) names.set(p.project, [...(names.get(p.project) ?? []), inProject(input.names.get(p.key) ?? p.name, p.project)]);
    return new Map([...names].map(([project, list]) => [project, sharedStart(list)]));
  }

  function rows(zone: Zone, keys: readonly string[], input: SeaInput, parties: ReadonlyMap<string, Party>, starts: ReadonlyMap<string, string>): Keyed[] {
    return keys.map((key) => {
      const party = parties.get(key)!;
      const ask = input.asks.get(key);
      const look: Look = {
        board: input.board, names: input.names, now: input.now, start: starts.get(party.project)!, hue: input.hue(key), hovered: input.hover === key, miss: !input.hit(input.names.get(key) ?? party.name),
        lead: key === zone.lead, under: party.under !== undefined && party.under !== zone.lead && keys.includes(party.under), ...(zone.mixed && { project: party.project }), ...(ask && { ask }),
      };
      return partyRow(party, look);
    });
  }

  const zoneKeyed = (zone: Zone): Keyed => ({
    key: zone.key, sig: zone.label,
    make: () => {
      const el = element("section", "zone");
      const [solo, card] = [element("div", "solo"), element("div", "card")];
      card.append(element("h3"), element("div", "rows"));
      el.append(solo, card);
      return el;
    },
    fill: (el) => { el.setAttribute("aria-label", zone.label); el.querySelector("h3")!.textContent = zone.label; },
  });

  /** Each card in the shortest column when it comes, by how many rows it has, and there it stays. */
  function columnsOf(zones: readonly Zone[], n: number): Zone[][] {
    if (put.columns !== n) put = { columns: n, in: new Map() };
    const out = Array.from({ length: n }, (): Zone[] => []);
    const high = Array.from({ length: n }, () => 0);
    const size = (z: Zone) => HEAD + ROW * (z.rows.length + (z.lead ? 1 : 0));
    for (const key of put.in.keys()) if (!zones.some((z) => z.key === key)) put.in.delete(key);
    for (const z of zones) { const c = put.in.get(z.key); if (c !== undefined) high[c]! += size(z); }
    for (const z of zones) {
      let c = put.in.get(z.key);
      if (c === undefined) { c = high.indexOf(Math.min(...high)); put.in.set(z.key, c); high[c]! += size(z); }
      out[c]!.push(z);
    }
    return out;
  }

  function paintZones(input: SeaInput): void {
    const { zones } = input.layout;
    const parties = new Map(input.board.parties.map((p) => [p.key, p]));
    const width = ui.zones.clientWidth;
    const beside = !packed && width >= BESIDE_MIN && zones.some((z) => z.lead);
    const n = beside ? 1 : Math.max(1, Math.min(zones.length, COLUMNS_MAX, Math.floor((width + COLUMN_GAP) / (COLUMN_MIN + COLUMN_GAP))));
    ui.zones.className = beside ? "beside" : "packed";
    const starts = startsOf(input);
    const split = columnsOf(zones, n);
    const els = reconcile(ui.zones, split.map((_, i) => ({ key: `column:${i}`, sig: "", make: () => element("div", "column"), fill: () => undefined })), columnCache);
    split.forEach((list, i) => {
      reconcile(els[i]!, list.map(zoneKeyed), zoneCache).forEach((el, j) => {
        const zone = list[j]!;
        const [solo, card] = [el.querySelector<HTMLElement>(".solo")!, el.querySelector<HTMLElement>(".card")!];
        const all = rows(zone, [...(zone.lead ? [zone.lead] : []), ...zone.rows], input, parties, starts);
        el.hidden = zone.rows.concat(zone.lead ?? []).every((k) => !input.hit(input.names.get(k) ?? parties.get(k)!.name));
        const apart = beside && zone.lead ? 1 : 0;
        for (const [box, on] of [[solo, apart], [card, all.length - apart]] as const) { box.hidden = !on; box.toggleAttribute("data-card", Boolean(on)); }
        reconcile(solo, all.slice(0, apart), cards);
        reconcile(card.querySelector<HTMLElement>(".rows")!, all.slice(apart), cards);
      });
    });
    const { apps = [], contacts = [] } = input.board;
    const outside = input.layout.outside.flatMap((key) => {
      const [app, contact] = [apps.find((a) => a.key === key), contacts.find((c) => c.key === key)];
      return app ? [appRow(app, input.names, input.now)] : contact ? [contactRow(contact, input.now)] : [];
    });
    const finds = Boolean(input.find);
    for (const mach of ui.machines.children as Iterable<HTMLElement>) {
      const chips = [...mach.querySelectorAll<HTMLElement>(".chip")];
      for (const chip of chips) chip.hidden = finds && !(chip.dataset.chip && input.hit(chip.querySelector("b")!.textContent!));
      mach.hidden = finds && chips.every((c) => c.hidden);
    }
    const others = reconcile(ui.outside.querySelector<HTMLElement>(".rows")!, outside, cards);
    for (const el of others) el.hidden = finds && !input.hit(el.querySelector(".name")!.textContent!);
    ui.outside.hidden = others.every((el) => el.hidden);
    ui.none.hidden = !finds || [...zoneCache.values(), ...ui.machines.children as Iterable<HTMLElement>, ui.outside].some((el) => !el.hidden);
    const none = `No session is named “${input.find}”.`;
    if (!ui.none.hidden && ui.none.textContent !== none) ui.none.textContent = none;
  }

  function paintLines(ties: readonly Tie[], lit: string | undefined, input: SeaInput, slim: boolean): void {
    const ends = new Map<string, HTMLElement>();
    for (const el of ui.machines.querySelectorAll<HTMLElement>("[data-chip]")) ends.set(el.dataset.chip!, el);
    const order = inOrder(ties);
    for (const key of new Set(order.flatMap((t) => [t.a, t.b]))) { const el = cards.get(key); if (el) ends.set(key, el); }
    const { boxes, cards: walls } = order.length ? measure(ui.sea, ends) : { boxes: new Map(), cards: [] };
    const ground = { cards: walls, width: ui.sea.clientWidth, slim };
    // Most redraws move nothing: then only how old and how wide each is can have changed.
    const sig = JSON.stringify([order.map((t) => [t.a, t.b, t.kind, t.cut, t.waiting]), [...boxes], ground]);
    if (sig !== drawnFor) { drawnFor = sig; routes = routesOf(order, boxes, ground); }
    const looks = lineLooks(routes, new Map(order.map((t) => [`${t.a}|${t.b}`, t])), { ...(lit !== undefined && { lit }), now: input.now, slim, hue: input.tieHue });
    const drawn = JSON.stringify(looks);
    if (ui.lines.dataset.sig !== drawn) {
      // Dots under way go on.
      const dots = [...ui.lines.querySelectorAll(".dot")];
      ui.lines.replaceChildren(...looks.map(lineOf), ...dots);
      ui.lines.dataset.sig = drawn;
    }
    ui.lines.classList.toggle("many", routes.length >= MANY);
    reconcile(ui.cuts, routes.filter((r) => r.tie.cut).map((r) => cutKeyed(r, input.names)), cutCache);
  }

  return { packs, paintZones, paintLines, cards, routes: () => routes };
}

const cutWords = (tie: Tie, names: ReadonlyMap<string, string>) => {
  const [a, b] = [names.get(tie.a) ?? tie.a, names.get(tie.b) ?? tie.b];
  return tie.cut?.app ? `Cut: ${b} may no longer ask ${a}` : `Cut the link between ${a} and ${b}`;
};

/** On the cable itself: a dot, and the word when the cable is pointed at or the dot is focused. */
function cutKeyed(route: Route, names: ReadonlyMap<string, string>): Keyed {
  const words = cutWords(route.tie, names);
  return {
    key: `${route.a}|${route.b}`, sig: [route.cut.x, route.cut.y, route.cut.shift, words].join("|"),
    make: () => {
      const b = Object.assign(element("button", "cut"), { type: "button" as const });
      b.append(element("span", "", "Cut"));
      return b;
    },
    fill: (el) => {
      const { a, b, cut } = route.tie;
      Object.assign(el.dataset, { on: cut!.on, a, b, ...(cut!.conversation && { conversation: cut!.conversation }), ...(cut!.app && { app: cut!.app }) });
      el.style.transform = `translate(${route.cut.x + route.cut.shift}px, ${route.cut.y}px)`;
      el.style.setProperty("--shift", `${route.cut.shift}px`);
      el.dataset.tip = `${words}: press, or pull the dot off the cable`;
      el.setAttribute("aria-label", words);
    },
  };
}
