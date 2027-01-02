// What waits for the person, in one box that stays in view: each session that waits, each app asking to pair, each machine asking in.
// One the board can answer has its buttons here; one only a terminal can answer gets Answer when that terminal opens from here,
// and otherwise says where it is, so no button promises what it cannot do.
import type { Ask, Board, Party } from "../view.ts";
import { waitWords } from "./cards.ts";
import { element, type Keyed, sr } from "./dom.ts";
import { ago } from "./model.ts";
import { spaced } from "./nearby.ts";
import type { Act } from "./send.ts";

export type AsksUi = { send: (act: Act) => void; busy: boolean; now: number; open: (key: string) => void };
/** since: for the order, oldest first. session: it is a session that waits, no app or machine. */
export type Waiting = Keyed & { since: number; session?: true };

/** Where the person answers when the board cannot: the session whose terminal it is, and its folder. */
export function answerWhere(key: string, names: ReadonlyMap<string, string>, parties: ReadonlyMap<string, Party>): string {
  const party = parties.get(key);
  const at = party?.under ?? key;
  const home = parties.get(at) ?? party;
  const folder = home?.folder ?? home?.project;
  return `Answer it in ${names.get(at) ?? at}'s terminal${folder ? `, in ${folder}` : ""}`;
}

/** What Allow or No sends: each carries its own ask's id, so two apps asking in one session are answered apart. */
export type AppAsk = Extract<Ask, { kind: "pairing" }>;
export function appAnswer(ask: AppAsk, who: string, allow: boolean): Act {
  const { app } = ask;
  return { input: { act: "app-answer", on: ask.key, ask: ask.id, allow }, names: [who], anchor: ask.key,
    doing: allow ? `Allowing ${app}…` : `Telling ${app} no…`, done: allow ? `${app} may ask ${who} now` : `${app} was told no` };
}

/** One row per ask: an app's by its id, as one session can have two apps asking. */
export const askKey = (ask: Ask) => (ask.kind === "pairing" ? `${ask.key}/${ask.id}` : ask.key);

const button = (text: string, cls: string, on: () => void) => {
  const b = Object.assign(element("button", cls, text), { type: "button" as const });
  b.addEventListener("click", on);
  return b;
};

function pairing(ask: AppAsk, who: string, ui: AsksUi): Waiting {
  const head = ` has an app asking to pair · ${ago(ui.now - ask.since)}`;
  return {
    key: askKey(ask), since: ask.since, sig: [who, head, ask.text, ask.code].join("|"),
    make: () => element("section", "ask"),
    mark: (el) => { for (const b of el.querySelectorAll<HTMLButtonElement>(".ask-acts button")) b.disabled = ui.busy; },
    fill: (el) => {
      const line = element("span", "ask-head");
      line.append(element("b", "", who), head);
      // What the terminal's own row says Allow means, so the board promises no less and no more.
      const text = element("span", "ask-text", `${ask.text}. It can ask and start work here, also in later sessions.`);
      if (ask.code) text.append(` Allow only if ${ask.app} shows `, element("b", "code", spaced(ask.code)), "; if you did not start it, press No.");
      const row = element("span", "ask-acts");
      row.append(button("Allow", "btn", () => ui.send(appAnswer(ask, who, true))), button("No", "quiet-btn", () => ui.send(appAnswer(ask, who, false))));
      el.replaceChildren(line, text, row);
    },
  };
}

function waiting(party: Party, ask: Ask | undefined, names: ReadonlyMap<string, string>, parties: ReadonlyMap<string, Party>, ui: AsksUi): Waiting {
  const who = names.get(party.key) ?? party.name;
  const since = ask?.since ?? party.since;
  const inside = party.under ? ` in ${names.get(party.under) ?? party.under}` : "";
  const age = since === undefined ? "" : ` ${ago(ui.now - since)}`;
  const words = waitWords(party, ask);
  const where = party.opens ? "" : answerWhere(party.key, names, parties);
  return {
    key: party.key, session: true, since: since ?? Number.MAX_SAFE_INTEGER, sig: [who, inside, age, words, where].join("|"),
    make: () => element("section", "ask brief"),
    fill: (el) => {
      const line = element("span", "ask-head");
      line.append(element("b", "", who), inside, element("span", "waits", " waits"), age);
      const text = words ? [sr(": "), element("span", "ask-text", words)] : [];
      if (where) { el.replaceChildren(line, ...text, element("span", "ask-where", where)); return; }
      const row = element("span", "ask-acts");
      const answer = button("Answer", "btn", () => ui.open(party.key));
      answer.setAttribute("aria-label", `Answer ${who} in its terminal`);
      row.append(answer);
      el.replaceChildren(line, ...text, row);
    },
  };
}

/** Everything that waits, but for the machines asking in. */
export function waitings(board: Board, names: ReadonlyMap<string, string>, parties: ReadonlyMap<string, Party>, ui: AsksUi): Waiting[] {
  const asks = new Map(board.asks.flatMap((a) => (a.kind === "pairing" ? [] : [[a.key, a] as const])));
  const who = new Map(board.parties.filter((p) => p.state === "waiting" || asks.has(p.key)).map((p) => [p.key, p]));
  return [...board.asks.flatMap((a) => (a.kind === "pairing" ? [pairing(a, names.get(a.key) ?? a.key, ui)] : [])), ...[...who.values()].map((p) => waiting(p, asks.get(p.key), names, parties, ui))];
}
