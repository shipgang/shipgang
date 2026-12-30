// The replay's frames are the story captures in src/captures (captures/harness/run.mjs, story mode): one full Claude
// Code screen per state, never typed by hand. The model crops them, types the request a line at a time, reveals Claude's
// answer a row at a time, and times the beats of the storyboard. test/replay.spec.ts holds every frame to its capture.
import { crop, parse, toText, type Cell, type Grid } from "../terminal/ansi.ts";

export type Agent = "agy" | "muse" | "codex" | "grok";
/** Left to right in the band, which is the list's order top to bottom once all four have started. */
export const CREW: Agent[] = ["agy", "muse", "codex", "grok"];
export type Point = { row: number; col: number };
export type Hand = { post?: boolean; left?: boolean; busy?: boolean; done?: boolean };
export type Step = {
  at: number; frame?: string; typed?: number; pointer?: Point | null; press?: boolean;
  /** Which half a phone shows; a wide window shows both. */
  view?: "chat" | "pane";
  /** The step under the window that is lit, 1 to 4. */
  lit?: number;
  crew?: Partial<Record<Agent, Hand>>;
};
export type Frame = { chat: Grid; pane: Grid; bottom: Grid };
export type Replay = {
  frames: Record<string, Frame>;
  /** The request's lines, read from the typed capture. Each is typed into a row of a frame's bottom, from col, ahead of
   *  the captured cursor cell at cursor. */
  typing: { text: string; frame: string; row: number; col: number; cursor: number }[];
  steps: Step[];
  loop: number;
  /** What readers without JS or motion see: the answer, with four sessions done. */
  still: { frame: string; view: "chat"; crew: Record<Agent, Hand> };
};

const COLS = 110, ROWS = 30, DOCK = 62, PANE = 48, CHAT = 61;
const text = (row: Cell[]) => row.map(c => c.ch).join("");
function find(grid: Grid, needle: string, from = 0): Point {
  for (let row = from; row < grid.length; row++) {
    const col = text(grid[row]).indexOf(needle);
    if (col >= 0) return { row, col: [...text(grid[row]).slice(0, col)].length };
  }
  throw new Error("replay: no capture row has " + JSON.stringify(needle));
}

/** Frame names as the harness saves them, without "story-" and ".ansi". */
export const NAMES = ["empty", "typed", "sent", "new-grok", "run-grok", "new-codex", "run-codex", "new-muse", "run-muse",
  "new-agy", "run-agy", "watch-1", "watch-2", "back", "done-agy", "summary"] as const;

export function build(captures: Record<(typeof NAMES)[number], string>): Replay {
  const screens = Object.fromEntries(NAMES.map(name => [name, parse(captures[name], COLS, ROWS)])) as Record<(typeof NAMES)[number], Grid>;
  // Each frame's chat starts on its own first line: a long answer scrolls the capture up, and anchoring the top keeps
  // the lines above it from jumping when the answer arrives.
  // The rule over the prompt ends the chat and the pane. A second prompt line moves it up a row, as in the terminal.
  const frame = (screen: Grid): Frame => {
    const top = screen.findIndex(row => /^─+$/.test(text(row)));
    const first = screen.slice(0, top).findIndex(row => text(row).slice(0, CHAT).trim());
    if (first < 0) throw new Error("replay: a capture has no chat");
    const chat = crop(screen, { y: first, width: CHAT, height: top - first });
    while (chat.length < top) chat.push(chat.at(-1)!.map(() => ({ ch: " ", style: {} })));
    return { chat, pane: crop(screen, { x: DOCK, width: PANE, height: top }), bottom: screen.slice(top, ROWS) };
  };
  const frames: Record<string, Frame> = Object.fromEntries(NAMES.map(name => [name, frame(screens[name])]));

  // The typed capture holds the words, between its two rules. The first line goes into the empty capture's prompt,
  // before its cursor; the second into the typed capture, which already shows the first and has its cursor at the end.
  const prompt = frames.empty.bottom.findIndex(row => text(row).startsWith("❯"));
  if (prompt < 0 || text(frames.empty.bottom[prompt]).trim() !== "❯") throw new Error("replay: no empty prompt");
  const lines = frames.typed.bottom.slice(1, -2).map(row => text(row).slice(2).trimEnd());
  if (lines.length < 1 || lines.length > 2 || lines.some(line => !/^[\x20-\x7e]+$/.test(line) || 2 + line.length >= PANE)) {
    throw new Error("replay: the request must be one or two ASCII lines that fit the pane");
  }
  const typing = lines.map((line, i) => (i ? { text: line, frame: "typed", row: 1 + i, col: 2, cursor: 2 + line.length } : { text: line, frame: "empty", row: prompt, col: 2, cursor: 2 }));

  // Claude's answer arrives a row at a time: the tool line, each line of the reply, then the dim time line.
  const answer = frames.summary.chat;
  const called = find(answer, "Called plugin").row;
  // The time line is a spinner glyph, a verb and "for": "✻ Cooked for 30s".
  const cooked = answer.findIndex((row, i) => i > called && /^\S \p{L}+ for \d/u.test(text(row)));
  if (cooked < 0) throw new Error("replay: no time line under the answer");
  const rows = [called, ...answer.map((_, i) => i).filter(i => i > called && i < cooked && text(answer[i]).trim()), cooked];
  rows.forEach((last, i) => {
    frames["summary-" + i] = { ...frames.summary, chat: answer.map((row, r) => (r <= last ? row : row.map(() => ({ ch: " ", style: {} })))) };
  });

  const point = (name: string, needle: string): Point => {
    const p = find(frames[name].pane, needle);
    return { row: p.row, col: p.col + 2 };
  };
  // An uneven rhythm reads as a person typing; fixed per letter, so every round is the same.
  const steps: Step[] = [{ at: 0, frame: "empty", typed: 0, view: "chat", lit: 1, pointer: null, press: false,
    crew: Object.fromEntries(CREW.map(a => [a, { post: false, left: false, busy: false, done: false }])) }];
  let clock = 300, typed = 0;
  for (const [n, line] of typing.entries()) {
    // A new line takes a beat: the prompt grows a row.
    if (n) steps.push({ at: (clock += 250), frame: line.frame, typed });
    for (const [i, ch] of [...line.text].entries()) {
      clock += 30 + (ch.charCodeAt(0) * 7) % 30 + (line.text[i - 1] === " " ? 40 : 0);
      steps.push({ at: clock, typed: ++typed });
    }
  }
  // The rest of the round is timed from the moment the request is sent.
  const sent = Math.max(clock + 300, 3500), after = (ms: number) => sent - 3500 + ms;
  // agy's session shows its four-line finding a beat longer; the answer comes a row every 300 ms and holds long
  // enough to read before the round starts again.
  const READ = 1500, HOLD = 9000;
  const answerAt = (i: number) => after(14300 + READ + 300 * (i + 1));
  const end = answerAt(rows.length - 1) + HOLD;
  steps.push({ at: sent, frame: "sent", typed: 0 },
    { at: after(3600), lit: 2 }, { at: after(4700), view: "pane" });
  // Claude opens Grok first and agy last; each gets to work once its row is running.
  (["grok", "codex", "muse", "agy"] as const).forEach((agent, i) => {
    const at = after(5000 + 700 * i);
    steps.push({ at, frame: "new-" + agent, crew: { [agent]: { post: true } } }, { at: at + 350, frame: "run-" + agent },
      { at: at + 600, crew: { [agent]: { busy: true } } });
  });
  steps.push(
    { at: after(8500), lit: 3, pointer: point("run-agy", "YouTube reviews") },
    { at: after(9300), press: true },
    { at: after(9450), press: false, frame: "watch-1", pointer: null },
    // The others finish while agy's session is open, so the list holds its order when it comes back.
    { at: after(10100), crew: { grok: { busy: false, done: true } } },
    { at: after(10700), frame: "watch-2" },
    { at: after(10900), crew: { codex: { busy: false, done: true } } },
    { at: after(11700), crew: { muse: { busy: false, done: true } } },
    { at: after(12200 + READ), pointer: point("watch-2", "‹ Sessions") },
    { at: after(12600 + READ), press: true },
    { at: after(12750 + READ), press: false, frame: "back", pointer: null },
    { at: after(13700 + READ), frame: "done-agy", crew: { agy: { busy: false, done: true } } },
    { at: after(14300 + READ), view: "chat", lit: 4 },
    ...rows.map((_, i) => ({ at: answerAt(i), frame: "summary-" + i })),
    { at: end, crew: Object.fromEntries(CREW.map(a => [a, { post: false, left: true, done: false }])) },
  );
  const done = Object.fromEntries(CREW.map(a => [a, { done: true }])) as Record<Agent, Hand>;
  return { frames, typing, steps, loop: end + 800, still: { frame: "summary-" + (rows.length - 1), view: "chat", crew: done } };
}

/** The permission review as captured, from its back link to the buttons, and the rows the notes point at. */
export type Geometry = { cols: number; rows: number; dock: { x: number; width: number; rows: number } };

export function permissionCard(ansi: string, frame: Geometry) {
  const pane = crop(parse(ansi, frame.cols, frame.rows), { x: frame.dock.x, width: frame.dock.width, height: frame.dock.rows });
  const top = find(pane, "‹ Sessions").row, bottom = find(pane, "Allow once").row;
  const grid = pane.slice(top, bottom + 1);
  const row = (needle: string) => find(grid, needle).row;
  return { grid, rows: { who: row("opencode"), where: row("sandbox"), input: row("npm test"), allow: row("Allow once") } };
}

export { toText };
