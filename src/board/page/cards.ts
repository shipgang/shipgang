// One row for a session, an app or a contact: what it is, its name, its state, one line on what it does, and where a cable starts.
import type { App, Ask, Board, Contact, Party } from "../view.ts";
import { gripWhy } from "./acts.ts";
import { element, type Keyed, sr } from "./dom.ts";
import { icon, markOf } from "./marks.ts";
import { agoShort, apart, inProject, lasted } from "./model.ts";

export const RESTART = "Its work and messages show here once it restarts: in its terminal, quit, then run claude --resume. It keeps the conversation.";

/** The small card of a session's own row. */
export const peekOfParty = (key: string) => `party:${key}`;

/** Why nothing can be linked with this one, said in its small card and not only during a drag. */
export function whyNot(party: Party): string | undefined {
  if (party.kind === "claude") return gripWhy(party);
  if (party.kind === "agent") return "It runs inside another session; link that session instead.";
  return party.pairs ? undefined : "ShipGang cannot see this terminal's conversation, so it cannot be linked.";
}

const since = (party: Party, now: number) => (party.since === undefined ? "" : lasted(now - party.since));
export const stateWords = (party: Party, now: number) => (party.state === "working" ? "working" : party.state === "waiting" ? "waits for you" : "idle") + since(party, now);

const linkWords = (party: Party, board: Board, names: ReadonlyMap<string, string>) => {
  const pair = (board.pairs ?? []).find((p) => p.to.key === party.key && (p.state === "joined" || p.state === "waiting"));
  return pair && `${pair.state === "waiting" ? "linking to" : "linked to"} ${names.get(pair.from) ?? pair.from}`;
};

/** In one line: what it is linked to or runs in, and its state; with no terminal to open from here, where its answer goes. */
export function partyLine(party: Party, board: Board, names: ReadonlyMap<string, string>, now: number): string {
  const link = linkWords(party, board, names);
  if (link) return link;
  const under = party.under ? `in ${names.get(party.under) ?? party.under} · ` : "";
  const there = party.state !== "waiting" || party.opens ? "" : party.under ? " there" : " in its terminal";
  return there ? `${under}waits for you${there}${since(party, now)}` : under + stateWords(party, now);
}

/** What a session waits for, as far as it is known: an agent's own words, else the kind of wait and the call it is about. */
export function waitWords(party: Party, ask?: Ask): string {
  if (ask) return ask.text;
  // Of several at once nobody says which one asks.
  const under = party.work?.tools.filter((t) => t.on) ?? [];
  const call = under.length === 1 ? under[0]!.text : undefined;
  if (party.waits === "request") return ASKS;
  if (party.waits === "permission") return !call ? ASKS : wants(call);
  if (party.waits === "question") return call?.startsWith(ASKING) ? call.slice(ASKING.length) : "Has a question for you";
  return party.waits === "dialog" ? "Has a dialog open for you" : "";
}
const ASKING = "AskUserQuestion: ";
const ASKS = "Asks for your permission";
// A command often comes with what it is for instead of itself, so the words fit both.
const VERBS: Partial<Record<string, string>> = { Bash: "run a command:", Edit: "change", NotebookEdit: "change", Write: "write", Read: "read" };
function wants(call: string): string {
  if (call === "ExitPlanMode") return "Has a plan for you to approve";
  const [, tool, what] = /^(\w+):? (.+)$/s.exec(call) ?? [];
  const verb = tool && VERBS[tool];
  return verb ? `Wants to ${verb} ${what}` : `Wants to use ${call}`;
}

export type Look = {
  board: Board; names: ReadonlyMap<string, string>; now: number;
  /** The beginning its project's names share, drawn fainter. */
  start: string;
  hue: number;
  lead?: boolean;
  /** Under the session above it, which it runs in. */
  under?: boolean;
  /** Where several projects share a card each row names its own. */
  project?: string;
  hovered?: boolean;
  /** Not one the person looks for. */
  miss?: boolean;
  ask?: Ask;
};

function port(party: Party, name: string): HTMLElement[] {
  if (party.kind !== "claude" || !party.live) return [];
  const why = gripWhy(party);
  const button = element("button", why ? "port off" : "port");
  button.type = "button";
  button.dataset.grip = party.key;
  if (why) {
    button.setAttribute("aria-disabled", "true");
    button.dataset.tip = why;
    button.setAttribute("aria-label", `Introduce ${name}: not now. ${why}`);
  } else {
    button.dataset.tip = "Drag to introduce";
    button.setAttribute("aria-label", `Introduce ${name} to another session`);
  }
  return [button];
}

/** The one line under the name: what it waits for, runs, or last said. */
function doing(party: Party, look: Look): string {
  const { work } = party;
  const above = look.under || !party.under ? "" : `in ${look.names.get(party.under) ?? party.under}`;
  const other = linkWords(party, look.board, look.names) ?? above;
  if (party.state === "waiting") return waitWords(party, look.ask) || other;
  if (party.state === "working") return (work?.tools.findLast((t) => t.on) ?? work?.tools.at(-1))?.text ?? other;
  // The answer before the last request is no news of how that one ended.
  return (work?.answer && work.answer.at >= (work.asked?.at ?? 0) ? work.answer.text : undefined) ?? other;
}

/** A call reads as its tool, then what it is given. */
function callParts(text: string): (Node | string)[] {
  const [, tool, rest] = /^(\w+):? (.+)$/s.exec(text) ?? [];
  return tool && rest ? [element("b", "tool", tool), " ", element("code", "", rest)] : [text];
}

const AGENTS: Record<string, string> = { claude: "Claude Code", codex: "Codex", grok: "Grok", agy: "Antigravity", muse: "Muse", opencode: "OpenCode", pi: "Pi" };
const LINE_MAX = 200;
/** What each row's line says, to leave one that did not change alone. */
const said = new WeakMap<HTMLElement, string>();
const STATES = { working: "work", waiting: "wait", quiet: "rest" } as const;
const BADGES: Partial<Record<Party["state"], string>> = { working: "run", waiting: "ask" };

export function partyRow(party: Party, look: Look): Keyed {
  const full = inProject(look.names.get(party.key) ?? party.name, party.project);
  const [same, own] = apart(full, look.start);
  const when = stateWords(party, look.now);
  // Only its start fits the row.
  const line = doing(party, look).slice(0, LINE_MAX).replaceAll("\n", " ");
  const on = look.board.machines?.find((m) => m.key === "m:here")?.name;
  const project = look.project === full ? undefined : look.project;
  return {
    key: party.key,
    sig: JSON.stringify([full, same, when, !line, project, look.hue, look.lead, look.under, party.state, party.live, party.takes, party.agent, party.opens, on]),
    make: () => element("div"),
    mark: (el) => {
      el.classList.toggle("lit", Boolean(look.hovered));
      el.hidden = Boolean(look.miss);
      // The line changes with every call, so it alone is drawn again.
      const d = line && el.querySelector<HTMLElement>(".doing");
      if (d && said.get(d) !== line) { said.set(d, line); d.replaceChildren(...(party.state === "working" && party.work?.tools.length ? callParts(line) : [line])); }
    },
    fill: (el) => {
      el.className = `party ${STATES[party.state]}${look.lead ? " lead" : ""}${look.under ? " under" : ""}`;
      el.dataset.hue = String(look.hue);
      const av = element("span", "av");
      const badge = BADGES[party.state];
      av.append(markOf(party));
      if (badge) { const b = element("i", "badge"); b.append(icon(badge)); av.append(b); }
      const main = Object.assign(element("button", "t"), { type: "button" as const });
      if (!party.opens) main.setAttribute("aria-haspopup", "dialog");
      Object.assign(main.dataset, { party: party.key, roam: "", peek: peekOfParty(party.key) });
      const name = element("b", "name");
      name.append(...(same ? [element("span", "same", same)] : []), own);
      const agent = AGENTS[party.agent ?? ""] ?? party.agent;
      main.append(name, sr([agent && `, ${agent}`, project && `, project ${project}`, on && `, on ${on}`, ", "].filter(Boolean).join("")));
      if (project) { const p = element("span", "of", project); p.setAttribute("aria-hidden", "true"); main.append(p); }
      main.append(element("span", "when", when));
      if (line) main.append(sr(". "), element("span", "doing"));
      el.replaceChildren(av, main, ...port(party, full));
    },
  };
}

/** An app or a contact: nothing to open, so nothing to press. */
function plainRow(key: string, name: string, line: string, mark: string, cls: string): Keyed {
  return {
    key, sig: [name, line, cls].join("|"),
    make: () => element("div"),
    fill: (el) => {
      el.className = `party ${cls}`;
      const av = element("span", "av");
      av.append(icon(mark));
      const main = element("span", "t");
      main.append(element("b", "name", name), sr(", "), element("span", "doing", line));
      el.replaceChildren(av, main);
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

export const appRow = (app: App, names: ReadonlyMap<string, string>, now: number): Keyed =>
  plainRow(app.key, app.name, wireWords(app, names, now), "app", `rest app${app.wires.some((w) => w.connected) ? "" : " off"}`);

/** A question that waits for an answer, on its row or on its name. */
export const asksWords = (asks: number, now: number) => `asks${lasted(now - asks, ", waiting ")}`;

export const contactRow = (contact: Contact, now: number): Keyed =>
  plainRow(contact.key, contact.name, contact.asks ? asksWords(contact.asks, now) : `${contact.supplier ? `${contact.supplier} · ` : ""}talked ${agoShort(now - contact.at)}`, "contact", "rest contact");
