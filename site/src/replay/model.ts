// The replay's frames, built from the captures in src/captures, never typed by hand. A state no capture shows is
// put together from captured cells: a session's badge and action come from another captured session in that state.
// test/replay.spec.ts holds the built frames to the captures, and the few derived words to the plugin's own code.
import { crop, parse, toText, type Cell, type Grid } from "../terminal/ansi.ts";

export type Status = "idle" | "run" | "done" | "question" | "permission";
export type Agent = "opencode" | "grok" | "codex" | "agy";
export type View = "sessions" | "permission";
export type PaneMeta = { asks: number; waiting: Agent[]; statuses: Partial<Record<Agent, Status>>; view: View };
export type Point = { row: number; col: number };
export type Step = { at: number; pane?: string; chat?: string; pointer?: Point | null; press?: boolean };
export type Replay = {
  /** Pane states, 48 columns: the grid and what the page is told when it shows. */
  panes: Record<string, { grid: Grid; meta: PaneMeta }>;
  /** Chat column states, 61 columns, as the conversation grows. */
  chats: Record<string, Grid>;
  /** Rule, prompt, rule and mode line under chat and pane, 110 columns. */
  bottom: Grid;
  steps: Step[];
  /** One round in ms; a round starts when the work is handed out. */
  loop: number;
  /** Where the first round opens: the list with both asks waiting. */
  first: number;
  /** The frame reduced motion and no-JS readers see. */
  still: { pane: string; chat: string };
};
type Captures = { sessions: string; permission: string };

const COLS = 110, ROWS = 30, DOCK = 62, PANE = 48, CHAT = 61, TOP = 26;
const BADGE: Record<Status, string> = { idle: "○ Idle", run: "● Running", done: "✓ Done", question: "? Question", permission: "! Permission" };
const ACTION: Record<Status, string> = { idle: "Open chat", run: "Open chat", done: "Open chat", question: "Answer", permission: "Review" };
const isAsk = (s: Status) => s === "question" || s === "permission";

const text = (row: Cell[]) => row.map(c => c.ch).join("");
const blankCell = (row: Cell[]): Cell => ({ ch: " ", style: row[row.length - 1].style.bg ? { bg: row[row.length - 1].style.bg } : {} });
function find(grid: Grid, needle: string): Point {
  for (const [row, cells] of grid.entries()) {
    const col = [...text(cells)].join("").indexOf(needle);
    if (col >= 0) return { row, col: [...text(cells).slice(0, col)].length };
  }
  throw new Error("replay: no capture row has " + JSON.stringify(needle));
}
/** Index in cells, not UTF-16 units. */
function at(row: Cell[], needle: string): number {
  const chars = row.map(c => c.ch);
  outer: for (let i = 0; i + [...needle].length <= chars.length; i++) {
    for (const [j, ch] of [...needle].entries()) if (chars[i + j] !== ch) continue outer;
    return i;
  }
  return -1;
}
function replaceText(row: Cell[], from: string, to: string): Cell[] {
  const i = at(row, from);
  if (i < 0) throw new Error("replay: " + JSON.stringify(from) + " not in " + JSON.stringify(text(row)));
  const style = row[i].style;
  const out = [...row.slice(0, i), ...[...to].map(ch => ({ ch, style })), ...row.slice(i + [...from].length)];
  while (out.length < row.length) out.push(blankCell(row));
  return out.slice(0, row.length);
}

export function build(c: Captures): Replay {
  const sessionsGrid = parse(c.sessions, COLS, ROWS);
  const list = crop(sessionsGrid, { x: DOCK, width: PANE, height: TOP });
  const permission = crop(parse(c.permission, COLS, ROWS), { x: DOCK, width: PANE, height: TOP });
  const blank = list[2];

  // Each captured session is two rows; its agent is the first word of the second row.
  type Block = { agent: Agent; status: Status; rows: [Cell[], Cell[]] };
  const blocks: Block[] = [];
  for (const [i, row] of list.entries()) {
    const m = text(row).match(/^ [ ▌] (\w+) · Agent · [0-9a-f]{8}/);
    if (!m) continue;
    const top = text(list[i - 1]);
    const status = (Object.keys(BADGE) as Status[]).find(s => top.includes(BADGE[s]));
    if (!status) throw new Error("replay: no badge on " + top);
    blocks.push({ agent: m[1] as Agent, status, rows: [list[i - 1], row] });
  }
  // No capture holds an idle session, so its badge is the plugin's text in the inactive colour of a captured id line.
  const inactive = blocks[0].rows[1][at(blocks[0].rows[1], blocks[0].agent)].style;
  const donor = (s: Status): Block => {
    const b = blocks.find(b => b.status === s);
    if (b) return b;
    if (s !== "idle") throw new Error("replay: no captured session is " + s);
    const run = donor("run");
    const top = run.rows[0], i = at(top, BADGE.run), shift = [...BADGE.run].length - [...BADGE.idle].length;
    const badge = [...BADGE.idle].map(ch => ({ ch, style: inactive }));
    const idleTop = [...top.slice(0, i), ...Array.from({ length: shift }, () => blankCell(top)), ...badge, ...top.slice(i + [...BADGE.run].length)];
    return { agent: run.agent, status: "idle", rows: [idleTop, run.rows[1]] };
  };
  // A session in another state: its own title and id, the marker column, badge and action of a captured donor.
  function restyle(b: Block, s: Status): [Cell[], Cell[]] {
    const d = donor(s);
    return b.rows.map((row, r) => {
      const own = at(row, r === 0 ? BADGE[b.status] : ACTION[b.status]);
      const theirs = at(d.rows[r], r === 0 ? BADGE[s] : ACTION[s]);
      const end = Math.min(own, theirs);
      if (text(row.slice(3, end)).trimEnd().length > end - 4) throw new Error("replay: badge would cover " + text(row));
      return [...d.rows[r].slice(0, 3), ...row.slice(3, end), ...Array.from({ length: theirs - end }, () => blankCell(row)), ...d.rows[r].slice(theirs)];
    }) as [Cell[], Cell[]];
  }
  const tabRow = (asks: number) => asks === 2 ? list[1] : asks === 1 ? replaceText(list[1], "2 asks", "1 ask") : replaceText(list[1], "2 asks  ", "");

  const panes: Replay["panes"] = {};
  function listPane(key: string, order: [Agent, Status][]) {
    const waiting = order.filter(([, s]) => isAsk(s)).map(([a]) => a);
    const rows: Grid = [list[0], tabRow(waiting.length), ...list.slice(2, 5)];
    for (let i = 0; i < 4; i++) {
      const item = order[i];
      if (!item) { rows.push(blank, blank, blank); continue; }
      const b = blocks.find(b => b.agent === item[0])!;
      rows.push(...(b.status === item[1] ? b.rows : restyle(b, item[1])), blank);
    }
    rows.push(...list.slice(17));
    panes[key] = { grid: rows.slice(0, TOP), meta: { asks: waiting.length, waiting, statuses: Object.fromEntries(order), view: "sessions" } };
  }
  // The folded review: Reject, the pane's REVIEW_GAP of six columns, then Review in the list's link colour.
  const reject = find(permission, "Reject"), review = find(list, "Review");
  // The row's own gap after Reject, not the button's shade.
  const gap = () => ({ ...permission[reject.row][reject.col + 6] });
  const foldedRow = [...permission[reject.row].slice(0, 6), ...Array.from({ length: 6 }, gap),
    ...list[review.row].slice(review.col, review.col + 6)];
  while (foldedRow.length < PANE) foldedRow.push(gap());
  const twoWaiting = { asks: 2, waiting: ["grok", "opencode"] as Agent[], statuses: { grok: "question", opencode: "permission", agy: "done", codex: "run" } as PaneMeta["statuses"], view: "permission" as View };
  panes.folded = { grid: permission.map((row, i) => (i === reject.row ? foldedRow : row)), meta: twoWaiting };
  panes.full = { grid: permission, meta: twoWaiting };

  // agent_new starts each session idle; it runs once agent_send briefs it.
  const AGENTS: Agent[] = ["agy", "codex", "grok", "opencode"];
  for (let n = 1; n <= 4; n++) listPane("idle" + n, AGENTS.slice(4 - n).map(a => [a, "idle"]));
  for (let n = 1; n <= 4; n++) listPane("run" + n, AGENTS.map((a, i) => [a, i >= 4 - n ? "run" : "idle"]));
  listPane("agyDone", [["agy", "done"], ["codex", "run"], ["grok", "run"], ["opencode", "run"]]);
  // Asks go first in the order they arrived; the rest by latest activity.
  listPane("oneAsk", [["grok", "question"], ["agy", "done"], ["codex", "run"], ["opencode", "run"]]);
  listPane("twoAsks", blocks.map(b => [b.agent, b.status]));
  // A session opened from the pane stays on top of the list.
  listPane("allowed", [["opencode", "run"], ["grok", "question"], ["agy", "done"], ["codex", "run"]]);
  listPane("opencodeDone", [["opencode", "done"], ["grok", "question"], ["agy", "done"], ["codex", "run"]]);

  // Chat: the captured conversation, with the /shipgang lines that opened the pane moved to the top.
  const chat = crop(sessionsGrid, { width: CHAT, height: TOP });
  const opened = [find(chat, "❯ /shipgang").row, find(chat, "ShipGang opened").row];
  const blankChat = chat[0];
  // A stage shows the conversation down to the given captured row and the blank row under it.
  const stage = (lastRow: number) => {
    const rows = [chat[opened[0]], chat[opened[1]], blankChat, ...chat.slice(1, lastRow + 2)];
    while (rows.length < TOP) rows.push(blankChat);
    return rows.slice(0, TOP);
  };
  const up = find(chat, "Sessions are up").row;
  const chats: Replay["chats"] = {
    called1: stage(find(chat, "Called plugin").row),
    up: stage(up),
    called2: stage(up + 2),
    sum: stage(find(chat, "Answer the two waiting").row),
    cooked: stage(find(chat, "✻ ").row),
  };
  if (text(chat[up + 2]).trim() !== text(chat[find(chat, "Called plugin").row]).trim()) throw new Error("replay: second Called line moved");

  const bottom = sessionsGrid.slice(TOP, ROWS);
  const point = (key: string, needle: string): Point => {
    const p = find(panes[key].grid, needle);
    return { row: p.row, col: p.col + 2 };
  };
  // A round starts as agent_new opens the four sessions, so the pane is never empty.
  const steps: Step[] = [
    { at: 0, chat: "called1", pane: "idle1", pointer: null },
    { at: 150, pane: "idle2" },
    { at: 300, pane: "idle3" },
    { at: 450, pane: "idle4" },
    { at: 1300, chat: "up" },
    { at: 1600, chat: "called2", pane: "run1" },
    { at: 1750, pane: "run2" },
    { at: 1900, pane: "run3" },
    { at: 2050, pane: "run4" },
    { at: 2700, pane: "agyDone" },
    { at: 3400, pane: "oneAsk" },
    { at: 4100, pane: "twoAsks" },
    { at: 4400, chat: "sum" },
    { at: 4700, chat: "cooked" },
    { at: 7700, pointer: point("twoAsks", "Review ›") },
    { at: 8400, press: true },
    { at: 8550, press: false, pane: "folded" },
    { at: 8650, pointer: point("folded", "Review") },
    { at: 9100, press: true },
    { at: 9200, press: false, pane: "full" },
    { at: 9300, pointer: point("full", "Allow once") },
    { at: 9800, press: true },
    { at: 10000, press: false, pane: "allowed", pointer: null },
    { at: 11500, pane: "opencodeDone" },
  ];
  return { panes, chats, bottom, steps, loop: 14000, first: 4700, still: { pane: "twoAsks", chat: "cooked" } };
}

/** The permission review as captured, from "‹ Back" to the buttons, and the rows the notes point at. */
export type Geometry = { cols: number; rows: number; dock: { x: number; width: number; rows: number } };

export function permissionCard(ansi: string, frame: Geometry) {
  const pane = crop(parse(ansi, frame.cols, frame.rows), { x: frame.dock.x, width: frame.dock.width, height: frame.dock.rows });
  const top = find(pane, "‹ Back").row, bottom = find(pane, "Allow once").row;
  const grid = pane.slice(top, bottom + 1);
  const row = (needle: string) => find(grid, needle).row;
  return { grid, rows: { who: row("opencode"), input: row('{"command"'), once: row("One call only"), allow: row("Allow once") } };
}

export { toText };
