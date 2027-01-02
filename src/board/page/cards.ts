// One card for a session, an app or a contact: what it is, its name, one line on what it does, and where a link starts.
import type { App, Board, Contact, Party } from "../view.ts";
import { gripWhy } from "./acts.ts";
import { element, type Keyed } from "./dom.ts";
import { icon, markOf } from "./marks.ts";
import { agoShort, lasted } from "./model.ts";
import type { Side } from "./zones.ts";

const RESTART = "Its messages show here once it restarts: in its terminal, quit, then run claude --resume. It keeps the conversation.";



/** Why nothing can be linked with this one, said on the card itself and not only during a drag. */
export function whyNot(party: Party): string | undefined {
  if (party.kind === "claude") return gripWhy(party);
  if (party.kind === "agent") return "It runs inside another session; link that session instead.";
  return party.pairs ? undefined : "ShipGang cannot see this terminal's conversation, so it cannot be linked.";
}

/** The card's one line: how long it has worked or waited, what it is linked to, or how long it rests. */
export function partyLine(party: Party, board: Board, names: ReadonlyMap<string, string>, now: number): string {
  const since = party.since === undefined ? "" : lasted(now - party.since);
  const pair = (board.pairs ?? []).find((p) => p.to.key === party.key && (p.state === "joined" || p.state === "waiting"));
  const under = party.under ? `in ${names.get(party.under) ?? party.under} · ` : "";
  if (pair) return `${pair.state === "waiting" ? "linking to" : "linked to"} ${names.get(pair.from) ?? pair.from}`;
  if (party.state === "working") return `${under}working${since}`;
  // With no terminal to open from here, the card says where the answer goes instead of inviting a press.
  if (party.state === "waiting") return `${under}waits for you${party.opens ? "" : party.under ? " there" : " in its terminal"}${since}`;
  return `${under}idle${since}`;
}

export type Look = { side: Side; hub: boolean; hue: number; unheard: boolean; hovered: boolean };

function port(party: Party, name: string): HTMLElement[] {
  if (party.kind !== "claude" || !party.live) return [];
  const why = gripWhy(party);
  const button = element("button", why ? "port off" : "port");
  button.type = "button";
  button.dataset.grip = party.key;
  if (why) {
    button.setAttribute("aria-disabled", "true");
    button.dataset.tip = why;
    button.setAttribute("aria-label", `Link ${name}: not now. ${why}`);
  } else {
    button.dataset.tip = "Drag onto another session, or press and pick one";
    button.setAttribute("aria-label", `Link ${name} with another session`);
  }
  return [button];
}

function shell(el: HTMLElement, look: Look, state: string): void {
  el.className = `card ${state}${look.hub ? " hub" : ""}${look.side === "left" ? " left" : ""}`;
  el.style.setProperty("--hue", String(look.hue));
}

export function partyCard(party: Party, name: string, line: string, look: Look): Keyed {
  const state = party.state === "working" ? "work" : party.state === "waiting" ? "wait" : "rest";
  const why = whyNot(party);
  return {
    key: party.key,
    sig: [name, line, state, look.side, look.hub, look.hue, look.unheard, party.live, party.takes, party.opens, why, party.agent].join("|"),
    make: () => element("div", "card"),
    mark: (el) => el.classList.toggle("lit", look.hovered),
    fill: (el) => {
      shell(el, look, state);
      const main = element("button", party.opens ? "t opens" : "t");
      main.type = "button";
      main.dataset.party = party.key;
      main.dataset.roam = "";
      // Pointing and pressing do different things, and nothing on screen says so but this.
      main.title = party.opens ? `Press to open ${party.name}'s terminal. Pointing lights what it said.` : `${party.name} has no terminal here to open. Pointing lights what it said.`;
      if (why) main.dataset.tip = why;
      main.append(element("b", "", name), element("small", "", line));
      // What a press does, said where the pointer is, not only in a tooltip.
      if (party.opens) main.append(Object.assign(element("span", "go", "Open terminal"), { ariaHidden: "true" }));
      const av = element("span", "av");
      av.append(markOf(party));
      const tag = look.unheard ? [Object.assign(element("button", "tag", "messages not shown"), { type: "button" as const, title: RESTART })] : [];
      for (const t of tag) { t.dataset.tip = RESTART; t.setAttribute("aria-label", `${name}: messages not shown. ${RESTART}`); }
      el.replaceChildren(av, main, ...tag, ...port(party, name));
    },
  };
}

const wireWords = (app: App, names: ReadonlyMap<string, string>, now: number) => {
  const who = (key: string) => names.get(key) ?? key;
  const paired = app.wires.filter((w) => w.state === "paired");
  const asking = app.wires.find((w) => w.state === "asking");
  if (asking) return `asks to pair with ${who(asking.to)}`;
  if (paired.length) return `may ask ${paired.map((w) => who(w.to)).join(", ")}`;
  const last = Math.max(0, ...app.wires.map((w) => w.asked ?? 0));
  return last ? `asked ${agoShort(now - last)}` : "may ask when a session lets it";
};

export function appCard(app: App, names: ReadonlyMap<string, string>, now: number, look: Look): Keyed {
  const line = wireWords(app, names, now);
  const live = app.wires.some((w) => w.connected);
  const asks = app.wires.some((w) => w.state === "asking") ? " asks" : "";
  return {
    key: app.key, sig: [app.name, line, live, asks, look.side, look.hue].join("|"),
    make: () => element("div", "card"),
    fill: (el) => {
      shell(el, look, `rest app${live ? "" : " off"}${asks}`);
      const av = element("span", "av");
      av.append(icon("app"));
      const main = element("span", "t");
      main.append(element("b", "", app.name), element("small", "", line));
      el.replaceChildren(av, main);
    },
  };
}

/** A question that waits for an answer, on its card or on its name. */
export const asksWords = (asks: number, now: number) => `asks${lasted(now - asks, ", waiting ")}`;

export function contactCard(contact: Contact, now: number, look: Look): Keyed {
  const line = contact.asks ? asksWords(contact.asks, now) : `${contact.supplier ? `${contact.supplier} · ` : ""}talked ${agoShort(now - contact.at)}`;
  return {
    key: contact.key, sig: [contact.name, line, look.side, look.hue].join("|"),
    make: () => element("div", "card"),
    fill: (el) => {
      shell(el, look, contact.asks ? "wait contact" : "rest contact");
      const av = element("span", "av");
      av.append(icon("contact"));
      const main = element("span", "t");
      main.append(element("b", "", contact.name), element("small", "", line));
      el.replaceChildren(av, main);
    },
  };
}
