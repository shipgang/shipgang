// The card a press of Add a machine opens over the board: the line for the other machine, how long it works, and its two choices.
import type { Card, Machine } from "../view.ts";
import { choice, element } from "./dom.ts";
import { ASK, cardSays, PASTE, SEVERAL, SHARED, unreachable } from "../../../plugin/shared/invite-words.ts";
import type { Act } from "./send.ts";

/** One name for the button and the card it opens. */
export const ADD = "Add a machine with an invite";
const INSTALL = "https://shipgang.dev/docs/install/";

/** The line arrives with the answer to an act, not with the board, so the page keeps it while the card is open. */
/** until: the invite the line belongs to, known once the board shows it; stale: the one a new invite replaces, which it is not.
 * making: a new invite is on its way, so what the old one says is not shown; ended: the invite End now was pressed for. */
export type InviteState = { open: boolean; line?: string; until?: number; stale?: number; copied?: "yes" | "selected"; making?: true; ended?: number };
export type InviteUi = { send: (act: Act) => void; busy: boolean; now: number; close: () => void; copy: (code: HTMLElement) => void };

/** The line for this card, noting once the board shows it which invite it belongs to; one made since, here or in the terminal, has another line. */
export function lineFor(s: InviteState, card: Card | undefined): string | undefined {
  const open = card?.state === "open";
  if (s.line && s.until === undefined && open && card.until !== s.stale) s.until = card.until;
  return !card || (open && s.until === card.until) ? s.line : undefined;
}

/** Show the invite, when no line shows and none is on its way: one kept for an invite since replaced is not. */
export const offersLine = (s: InviteState, card: Card | undefined, here: Machine) =>
  card?.state === "open" && here.acts.includes("machine-line") && (!s.line || s.until !== undefined);

/** Before an act goes. A new invite ends the one before, whose line must not show for it; asking for the line of the open one
 * wants that one, even if a new invite was tried meanwhile and did not come. */
export function beforeSend(s: InviteState, act: unknown, shown: number | undefined): InviteState {
  if (act === "machine-invite") return { ...s, line: undefined, until: undefined, stale: shown, making: true };
  if (act === "machine-invite-end") return { ...s, line: undefined, until: undefined, ...(shown !== undefined && { ended: shown }) };
  return act === "machine-line" ? { ...s, stale: undefined } : s;
}

/** The old invite, said no more: one being replaced, until the new one shows or its making failed, or one ended now, until the board says so. */
export function oldCard(s: InviteState, card: Card | undefined, busy: boolean): boolean {
  if (!card) return false;
  if (s.making && card.until === s.stale && (busy || s.line !== undefined)) return true;
  return card.state === "open" && s.ended === card.until;
}

/** Drawn again only when what it says changes, so a press or Tab inside it keeps its place; the time left is set on every pass. */
export function paintInvite(box: HTMLElement, here: Machine | undefined, s: InviteState, ui: InviteUi, under: HTMLElement | undefined): void {
  box.hidden = !s.open || !here;
  if (box.hidden || !here) return;
  const card = here.card;
  const old = oldCard(s, card, ui.busy);
  const line = old ? undefined : lineFor(s, card);
  const sig = JSON.stringify([card && { ...card, until: 0 }, line, s.copied, here.acts, old]);
  if (box.dataset.sig !== sig) {
    box.dataset.sig = sig;
    const kept = (document.activeElement as HTMLElement | null)?.closest("#invite") ? (document.activeElement as HTMLElement).dataset.f : undefined;
    box.replaceChildren(...parts(here, card, line, s, ui, old));
    if (kept) box.querySelector<HTMLElement>(`[data-f="${CSS.escape(kept)}"]`)?.focus();
  }
  const left = box.querySelector(".left");
  if (left && card) left.textContent = cardSays(card, ui.now);
  const at = document.activeElement as HTMLElement | null;
  // While no session takes acts on machines the line can still be copied.
  const off = ui.busy || Boolean(here.waits);
  if (off && at && box.contains(at) && at.dataset.f) box.dataset.back = at.dataset.f;
  for (const el of box.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button:not(.close), input")) el.disabled = ui.busy || (off && !el.closest(".line"));
  // Turned off, a control loses the focus to the page or to the line that says what goes on; the keys go on where they were.
  if (!off && box.dataset.back) {
    if (!at || at === document.body || at.id === "result") box.querySelector<HTMLElement>(`[data-f="${CSS.escape(box.dataset.back)}"]`)?.focus();
    delete box.dataset.back;
  }
  place(box, under);
}

function parts(here: Machine, card: Card | undefined, line: string | undefined, s: InviteState, ui: InviteUi, old: boolean): HTMLElement[] {
  const act = (input: Record<string, unknown>, doing: string, done?: string) =>
    ui.send({ input: { on: "m:here", ...input }, names: [], doing, anchor: "invite", ...(done && { done }) });
  const button = (text: string, cls: string, on: () => void) => {
    const b = Object.assign(element("button", cls, text), { type: "button" as const });
    b.dataset.f = text;
    b.addEventListener("click", on);
    return b;
  };
  const head = element("div", "head");
  const close = button("×", "close", ui.close);
  close.setAttribute("aria-label", "Close");
  head.append(element("h2", "", ADD), close);
  const out: HTMLElement[] = [head];
  if (line) {
    const code = element("code", "", line);
    out.push(element("p", "", PASTE));
    const row = element("div", "line");
    row.append(code, button(s.copied === "yes" ? "Copied" : s.copied === "selected" ? "Selected: copy it with your keys" : "Copy", "quiet-btn", () => ui.copy(code)));
    out.push(row);
  } else if (!old && offersLine(s, card, here)) {
    out.push(button("Show the invite", "btn", () => act({ act: "machine-line" }, "Getting the invite…")));
  }
  if (card && !old) out.push(element("p", "left"));
  if (card && !old && card.state !== "open" && here.acts.includes("machine-invite")) {
    out.push(button("Make a new invite", "btn", () => act({ act: "machine-invite", kind: card.kind }, "Making the invite…")));
  }
  const unreached = !old && card?.state === "open" && unreachable(card.addresses);
  if (unreached) out.push(element("p", "warn", unreached));
  if (card && here.acts.includes("machine-invite")) {
    out.push(choice(SEVERAL, card.kind === "several", (on) =>
      act({ act: "machine-invite", kind: on ? "several" : "one" }, on ? "Making an invite for several machines…" : "Making an invite for one machine…")));
  }
  if (card && here.acts.includes("machine-ask")) {
    out.push(choice(ASK, card.ask, (on) =>
      act({ act: "machine-ask", ask: on }, on ? "Asking before each machine joins…" : "Letting the invite be enough…", on ? "Each machine waits for your Accept" : "The invite is enough now"), true));
    if (card.ask) {
      out.push(element("p", "hint", `A machine that asks waits at the top of this board, both screens show the same code, and nothing is shared until you press Accept.${
        card.kind === "one" ? " The invite is held for the machine that asked first." : ""}`));
    }
  }
  out.push(element("p", "shared", SHARED));
  const install = element("p", "hint", "No ShipGang on the other machine yet? Install it there first: ");
  install.append(Object.assign(element("a", "", "shipgang.dev/docs/install"), { href: INSTALL, target: "_blank", rel: "noreferrer" }));
  out.push(install);
  if (!old && here.acts.includes("machine-invite-end")) {
    out.push(button("End now", "faint-btn", () => act({ act: "machine-invite-end" }, "Ending the invite…", "The invite is ended; machines already in stay in")));
  }
  return out;
}

const GAP = 8;

function place(box: HTMLElement, under: HTMLElement | undefined): void {
  const sea = box.offsetParent as HTMLElement | null;
  if (!under || !sea) return;
  const o = sea.getBoundingClientRect();
  const r = under.getBoundingClientRect();
  const width = Math.min(box.offsetWidth, sea.clientWidth - 2 * GAP);
  box.style.left = `${Math.max(GAP, Math.min(sea.clientWidth - width - GAP, r.left - o.left))}px`;
  box.style.top = `${r.bottom - o.top + GAP}px`;
}
