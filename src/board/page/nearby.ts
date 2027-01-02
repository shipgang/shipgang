// Machines heard nearby: what became of an invitation this machine sent, one sent to it, and the switch that lets them be heard at all.
import type { Board, Machine } from "../view.ts";
import { choice, element, type Keyed } from "./dom.ts";
import { agoShort, MINUTE } from "./model.ts";
import { ROUTE, timeLeft } from "../../../plugin/shared/invite-words.ts";
import type { Act } from "./send.ts";

type Send = (act: Act) => void;

const HOUR_MS = 3_600_000;

/** Once this machine is in, its zones say so, and an answer that it waits for the host would only mislead. */
export const joinedHere = (board: Board) => Boolean(board.machines?.some((m) => m.key === "m:here" && m.state === "online"));
export const spaced = (code: string) => code.replace(/^(\d{3})(\d{3})$/, "$1 $2");

/** An address without its port. */
export const address = (a: string) => a.replace(/^\[([^\]]+)\]:\d+$/, "$1").replace(/^([^:]+):\d+$/, "$1");

/** Heard nearby and on the board once already: it asks at the top to come in, or just came in and goes on being heard until it knows. */
export function standsAlready(m: Machine, machines: readonly Machine[], joined: ReadonlyMap<string, number>, now: number): boolean {
  if (!m.key.startsWith("n:")) return false;
  return machines.some((o) => o.name === m.name && (o.state === "asking"
    ? Boolean(o.from && m.from && address(o.from.address) === address(m.from.address))
    : o.key.startsWith("m:") && now - (joined.get(o.name) ?? -Infinity) < MINUTE));
}

/** The asker picks its own name, so where it comes from is said beside it. */
export function from(machine: Machine): string {
  const f = machine.from;
  if (!f) return "";
  return [`from ${f.address}`, f.tailnet && `on ${f.tailnet}`, f.owner && `owned by ${f.owner}`].filter(Boolean).join(" ");
}

/** The invitation a machine nearby still shows: one taken back needs no words, and a no or a lapse is news only for an hour. */
// The announcers compare the code for up to five seconds; past that it is said, never left blank.
const compared = (c: { code?: string; check?: string }) => c.code ? `Both screens show ${spaced(c.code)}.` : c.check === "checking" ? "Code: checking…" : "Code: could not compare.";

export function standing(m: Machine, now: number): Machine["invited"] {
  const i = m.invited;
  if (!i || i.state === "ended") return undefined;
  // It joined and can be invited: it was removed since, so it is a machine nearby like any other.
  if (i.state === "joined" && m.acts.includes("machine-invite")) return undefined;
  if ((i.state === "refused" || i.state === "expired") && now > i.until + HOUR_MS) return undefined;
  return i;
}

/** The state an n: zone says beside its name, and the sentence under it. */
/** alone: this machine is in no relay, so a host nearby can invite it. here: its name as it shows there. */
export function nearbyText(m: Machine, now: number, alone = true, here = "this machine"): { words: string; note: string } {
  if (m.state === "blocked") return { words: "blocked", note: `You refused it, so it cannot invite this machine or ask to join it until you unblock it.` };
  const i = standing(m, now);
  if (i?.state === "open") return { words: "invited", note: `Waiting for ${m.name} to press Accept, ${timeLeft(i.until, now)}. ${compared(i)}${i.check === "failed" ? " Press Invite again for new digits." : ""}` };
  if (i?.state === "refused") return { words: "refused", note: `${m.name} refused the invitation.` };
  if (i?.state === "expired") return { words: "invitation ran out", note: `${m.name} did not answer in time.` };
  if (i?.state === "joined") return { words: "joined", note: "" };
  // A member cannot invite; a dead button would only say no, so the zone says who can.
  if (m.inviter) return { words: "nearby", note: `${m.inviter} can invite it.` };
  if (m.hosts && alone) return { words: "nearby", note: `On ${m.name}, press Invite beside ${here}.` };
  return { words: "nearby", note: "" };
}

export function findSwitch(here: Machine, send: Send): HTMLElement[] {
  if (!here.find) return [];
  const on = here.find.on;
  const box = element("div", "find");
  box.append(choice("See machines nearby and be seen by them", on, (next) => send({
    input: { act: "machine-find", on: "m:here", find: next }, names: [], anchor: "m:here",
    doing: next ? "Looking for machines nearby…" : "Stopping…", done: next ? "Machines nearby and this one see each other" : "Machines nearby and this one no longer see each other",
  }), true));
  if (here.find.note) box.append(element("p", "hint", here.find.note));
  return [box];
}

const NAMED_MAX = 3;

/** What Accept gives, before it is pressed: to whom, which sessions, and what that lets happen. */
export function gives(m: Machine, here: Machine | undefined): string {
  const who = m.state === "invites" ? `${m.name} and the machines with it` : m.name;
  if (!here?.shares) return `${who} can then message this machine's shared sessions, which may act on it.`;
  const names = here.shares.rows.filter((r) => r.on).map((r) => r.name);
  const on = names.length + (here.shares.more?.on ?? 0);
  const later = here.shares.fresh ? "; also each session you open later" : "";
  if (!on) return here.shares.fresh ? `${who} can then message each session you open here later, which may act on it. None is shared now.` : `${who} can message no session here yet: none is shared.`;
  // One more takes the room of the words that would hide it.
  const shown = names.length === on && on <= NAMED_MAX + 1 ? names : [...names.slice(0, NAMED_MAX), `${on - Math.min(names.length, NAMED_MAX)} more`];
  return `${who} can then message ${on} session${on === 1 ? "" : "s"} here, which may act on it: ${shown.join(", ")}${later}.`;
}

/** An invitation to this machine, or a machine asking to join, stands with the questions at the top, where the eye goes first. */
export function invitations(machines: readonly Machine[] | undefined, ui: { send: Send; busy: boolean; now: number; twins: ReadonlySet<string> }): (Keyed & { since: number })[] {
  const here = machines?.find((m) => m.key === "m:here");
  const off = ui.busy || Boolean(here?.waits);
  const asks = (machines ?? []).filter((m) => m.state === "invites" || m.state === "asking");
  return asks.map((m) => {
    const invites = m.state === "invites";
    const when = m.since ? agoShort(ui.now - m.since) : "";
    // An invitation lasts while the inviter announces it, so only one with a deadline counts down.
    const left = m.until ? timeLeft(m.until, ui.now) : when;
    const route = m.route ? ROUTE[m.route] : "";
    // Accept's answer names the machine as the relay named it, so only Refuse brings its own words.
    const act = (a: "machine-accept" | "machine-refuse", doing: string, done?: string) =>
      ui.send({ input: { act: a, on: m.key }, names: [], doing, anchor: m.key, ...(done && { done }), ...(invites && a === "machine-accept" && { until: joinedHere }) });
    const given = m.acts.includes("machine-accept") ? gives(m, here) : "";
    const came = m.near ? "You invited it. " : m.invite ? "It has your invite. " : "";
    const button = (text: string, cls: string, on: () => void) => {
      const b = Object.assign(element("button", cls, text), { type: "button" as const });
      b.addEventListener("click", on);
      return b;
    };
    return {
      key: m.key, since: m.since ?? Number.MAX_SAFE_INTEGER, sig: [m.name, route, m.code, m.check, m.acts.join(), left, from(m), came, given, ui.twins.has(m.name)].join("|"),
      make: () => element("section", "ask"),
      mark: (el) => { for (const b of el.querySelectorAll<HTMLButtonElement>("button")) b.disabled = off; },
      fill: (el) => {
        el.setAttribute("aria-label", invites ? `${m.name} invites this machine` : `${m.name} asks to join`);
        const head = element("span", "ask-head");
        head.append(element("b", "", m.name), [invites ? " invites this machine to join" : " asks to join these machines", invites && !ui.twins.has(m.name) ? "" : from(m), route, left].filter(Boolean).join(" · "));
        const text = element("span", "ask-text");
        if (invites && m.code) text.append(`Accept only if you pressed Invite on ${m.name}. Both screens show `, element("b", "code", spaced(m.code)), ".");
        else if (m.check) text.append(`${invites ? `Accept only if you pressed Invite on ${m.name}. ` : came}${compared(m)}`);
        else if (m.code) text.append(`${came}Accept only if its screen shows `, element("b", "code", spaced(m.code)), ".");
        else text.append(`${came}Accept only if you know this machine.`);
        if (given) text.append(" ", element("span", "gives", given));
        const row = element("span", "ask-acts");
        if (m.acts.includes("machine-accept")) row.append(button("Accept", "btn", () => act("machine-accept", invites ? `Joining ${m.name}…` : `Letting ${m.name} in…`)));
        if (m.acts.includes("machine-refuse")) {
          row.append(button("Refuse", "quiet-btn", () => act("machine-refuse", "Refusing…", invites ? `${m.name}'s invitation was refused` : `${m.name} was refused`)));
        }
        el.replaceChildren(head, text, row);
      },
    };
  });
}
