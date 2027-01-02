// The questions at the top. One the board can answer gets its buttons here; one only a terminal can answer gets Answer when that
// terminal opens from here, and otherwise says where it is, so no button promises what it cannot do.
import type { Ask, Party } from "../view.ts";
import { element, type Keyed } from "./dom.ts";
import { ago } from "./model.ts";
import { spaced } from "./nearby.ts";
import type { Act } from "./send.ts";

export type AsksUi = { send: (act: Act) => void; busy: boolean; now: number; open: (key: string) => void };

const VERB: Record<Ask["kind"], string> = { permission: "asks to go ahead", question: "asks", pairing: "has an app asking to pair" };

/** Where the person answers when the board cannot: the terminal of the session it runs in, and its project. */
export function answerWhere(ask: Ask, names: ReadonlyMap<string, string>, parties: ReadonlyMap<string, Party>): string {
  const party = parties.get(ask.key);
  const at = party?.under ?? ask.key;
  const project = parties.get(at)?.project ?? party?.project;
  return `Answer it in ${names.get(at) ?? at}'s terminal${project ? ` (project ${project})` : ""}`;
}

/** What Allow or No sends: each carries its own ask's id, so two apps asking in one session are answered apart. */
export type AppAsk = Extract<Ask, { kind: "pairing" }>;
export function appAnswer(ask: AppAsk, who: string, allow: boolean): Act {
  const { app } = ask;
  return { input: { act: "app-answer", on: ask.key, ask: ask.id, allow }, names: [who], anchor: ask.key,
    doing: allow ? `Allowing ${app}…` : `Telling ${app} no…`, done: allow ? `${app} may ask ${who} now` : `${app} was told no` };
}

/** One card per ask: an app's by its id, as one session can have two apps asking; the kind of card is in the key, a button and a card being different elements. */
export const askKey = (ask: Ask, opens: boolean) =>
  ask.kind === "pairing" ? `${ask.key}/${ask.id}` : `${ask.key}|${ask.kind}|${ask.since}|${opens ? "opens" : "where"}`;

export function askKeyed(ask: Ask, names: ReadonlyMap<string, string>, parties: ReadonlyMap<string, Party>, ui: AsksUi): Keyed {
  const who = names.get(ask.key) ?? ask.key;
  const party = parties.get(ask.key);
  const under = party?.under;
  const head = ` ${VERB[ask.kind]}${under ? ` in ${names.get(under) ?? under}` : ""} · ${ago(ui.now - ask.since)}`;
  const app = ask.kind === "pairing" ? ask : undefined;
  const opens = !app && Boolean(party?.opens);
  const where = app || opens ? "" : answerWhere(ask, names, parties);
  const button = (text: string, cls: string, on: () => void) => {
    const b = Object.assign(element("button", cls, text), { type: "button" as const });
    b.addEventListener("click", on);
    return b;
  };
  return {
    key: askKey(ask, opens), sig: [head, ask.text, app?.code, where].join("|"),
    // Only an ask whose whole card does one thing is one button; one with two answers, or none here, is a card.
    make: () => (opens ? Object.assign(element("button", "ask"), { type: "button" as const }) : element("section", "ask still")),
    mark: (el) => { for (const b of el.querySelectorAll<HTMLButtonElement>(".ask-acts button")) b.disabled = ui.busy; },
    fill: (el) => {
      const line = element("span", "ask-head");
      line.append(element("b", "", who), head);
      const text = element("span", "ask-text", ask.text);
      if (app) {
        const reply = (allow: boolean) => ui.send(appAnswer(app, who, allow));
        // What the terminal's own row says Allow means, so the board promises no less and no more.
        text.append(". It can ask and start work here, also in later sessions.");
        if (app.code) text.append(` Allow only if ${app.app} shows `, element("b", "code", spaced(app.code)), "; if you did not start it, press No.");
        const row = element("span", "ask-acts");
        row.append(button("Allow", "btn", () => reply(true)), button("No", "quiet-btn", () => reply(false)));
        el.replaceChildren(line, text, row);
      } else if (opens) {
        el.onclick = () => ui.open(ask.key);
        const go = element("span", "ask-go", "Answer →");
        go.setAttribute("aria-hidden", "true");
        el.replaceChildren(line, text, go, element("span", "sr", ". Opens its terminal to answer"));
      } else {
        el.replaceChildren(line, text, element("span", "ask-where", where));
      }
    },
  };
}
