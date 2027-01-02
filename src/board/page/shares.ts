// Which of this machine's sessions the others see: one folded line that opens to the switch for later sessions, then one row a session.
import type { Board, Machine, Party } from "../view.ts";
import { SHARE_NEW, shareNewHint } from "../../../plugin/shared/share-words.ts";
import { partyLine } from "./cards.ts";
import { choice, element } from "./dom.ts";
import { inProject } from "./model.ts";
import type { Act } from "./send.ts";

type Share = NonNullable<Machine["shares"]>["rows"][number];
type Names = ReadonlyMap<string, string>;

export type SharesUi = {
  send: (act: Act) => void; now: number; waits: boolean; others: number; board: Board; names: Names;
  /** The session pointed at or focused anywhere on the page. */
  lit?: string;
  /** Switches pressed and not answered yet, by session, so each stays where the person put it. */
  wanted: Map<string, boolean>;
};

/** all: only Claude Code's sessions can be shared. seen: other machines are connected now. Alone, offline or removed, nobody sees a session yet, and the words say so. */
export const sharesWords = (on: number, all: number, seen: boolean) => `${seen ? "Shares" : "Will share"} ${on} of ${all} Claude session${all === 1 ? "" : "s"}`;
export const sharedWords = (name: string, on: boolean, seen: boolean) =>
  !on ? `${name} shows on this machine only` : seen ? `The other machines see ${name}` : `${name} is shared once this machine is connected`;

export const LOST = "Not found on this board. It may have closed.";

/** Each row's name as its card has it, and what tells it apart: project and state, and the folder where another of its name has the same project. */
export function shareLines(rows: readonly Share[], board: Board, names: Names, now: number): { name: string; line: string; party?: Party }[] {
  const parties = new Map(board.parties.map((p) => [p.key, p]));
  const found = rows.map((r) => ({ r, party: r.party ? parties.get(r.party) : undefined }));
  return found.map(({ r, party }) => {
    if (!party) return { name: r.name, line: LOST };
    const twin = found.some((o) => o.r !== r && o.r.name === r.name && o.party?.project === party.project);
    return { party, name: inProject(names.get(party.key) ?? party.name, party.project), line: [party.project, twin && party.folder, partyLine(party, board, names, now)].filter(Boolean).join(" · ") };
  });
}

const seenBy = (here: Machine, ui: SharesUi) => here.state === "online" && ui.others > 0;

export function shares(here: Machine, ui: SharesUi): HTMLElement[] {
  const s = here.shares;
  if (!s) return [];
  const box = element("details", "shares");
  const left = s.more ?? { on: 0, off: 0 };
  // One that closed is still listed for a while, but nobody can message it.
  const open = s.rows.filter((r) => r.party);
  const seen = seenBy(here, ui);
  box.append(element("summary", "", sharesWords(open.filter((r) => r.on).length + left.on, open.length + left.on + left.off, seen)));
  const share = (session: string, name: string, on: boolean) => { ui.wanted.set(session, on); ui.send({ queue: true, input: { act: "machine-share", on: "m:here", session, share: on }, names: [], anchor: "m:here",
    ...(session === "new"
      ? { doing: "Changing what new sessions do…", done: on ? "New sessions are shared automatically" : "New sessions stay on this machine" }
      : { doing: on ? `Sharing ${name}…` : `Keeping ${name} to this machine…`, done: sharedWords(name, on, seen) }) }); };
  const later = element("div", "later");
  const hint = element("p", "", shareNewHint(s.rows.length ? "below" : undefined));
  hint.id = "share-new-hint";
  later.append(choice(SHARE_NEW, ui.wanted.get("new") ?? s.fresh, (on) => share("new", "", on), true), hint);
  later.querySelector("input")!.setAttribute("aria-describedby", hint.id);
  const rows = s.rows.map((r) => {
    const row = choice("", ui.wanted.get(r.id) ?? r.on, (on) => share(r.id, r.name, on), true, r.id);
    row.classList.add("share");
    const words = element("span", "t");
    words.append(element("b"), element("small"), ...(r.as && seen ? [element("small", "", `others see ${r.as}`)] : []));
    row.append(words);
    return row;
  });
  const same = element("p", "same-for-all", "Every machine that joined sees the same sessions.");
  box.append(later, ...(rows.length ? [same] : []), ...rows, ...(s.more ? [element("p", "", `${left.on + left.off} more, too many to list: ${left.on} shared.`)] : []));
  return [box];
}

/** A line breaks after a dot, never before one or between a state and its time. */
const unbroken = (line: string) => line.replaceAll(" · ", "\u00a0· ").replace(/ (?=\d+[mhd]$)/, "\u00a0");

/** What changes by the minute or with the pointer, set without drawing the switches anew under the person's hand. */
export function markShares(el: HTMLElement, here: Machine, ui: SharesUi): void {
  for (const input of el.querySelectorAll<HTMLInputElement>(".shares input")) input.disabled = ui.waits || !here.acts.includes("machine-share");
  const lines = shareLines(here.shares?.rows ?? [], ui.board, ui.names, ui.now);
  el.querySelectorAll<HTMLElement>(".share").forEach((row, i) => {
    const { name, line, party } = lines[i]!;
    const [b, small] = [row.querySelector("b")!, row.querySelector("small")!];
    if (b.textContent !== name) b.textContent = name;
    const held = unbroken(line);
    if (small.textContent !== held) small.textContent = held;
    row.classList.toggle("lost", !party);
    row.classList.toggle("lit", Boolean(party) && party!.key === ui.lit);
    if (party) row.dataset.about = party.key;
    else delete row.dataset.about;
  });
}
