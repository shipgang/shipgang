import type { EngineInterface, On, PromptSubmitInput, TurnCompleteInput } from "claude-code";
import { SECRET_PATH } from "../shared/secret-files";
import { SEARCH, TOOL, validQuery, type Question } from "./channel-tools";
import { readWithDeadline } from "./deadline";

const SEARCH_MS = 5000;
const QUEUE_MS = 2000;
const BLOCKED = "This turn answers an app message, so it can only use Read and " + SEARCH + " on this project, then " + TOOL
  + ". Everything else is available again when this turn ends.";
const PRIVATE = "This file is missing, outside the project or may hold secrets, so it can't be read for an app message.";
const NO_SEARCH = { deny: "Search didn't finish. Try other words, or use Read." };

// Only a delivered message starts with this frame: the app's own text is escaped.
const FRAME = /(?:^|<cross-session-message [^>\n]+>\n)<shipgang app="[^"\n]*" thread="[^"\n]*" mode="\w+" ticket="([0-9a-f-]{36})">/g;
export const tickets = (text: string) => Array.from(text.matchAll(FRAME), m => m[1]!);

const answers = new Set<string>();
let turn: string | undefined;
let locked = false;
let typed: object | undefined;

/** Claude Code can hold a message for long. Its lock must not depend on the question still being open, or shared. */
export function received(q: Question) {
  if (!q.work) answers.add(q.ticket);
}

/** Which app messages can't be taken now. An answer needs a turn of its own, or its lock would hit the running work. */
export const busyFor = () => locked ? "all" : turn ? "answer" : undefined;

/** At this terminal, or through Remote Control. */
const byPerson = (e: PromptSubmitInput) => e.origin.kind === "composer" || e.origin.kind === "bridge";

/** The running answer turn, when this prompt is the person typing into it. */
export const typedInto = (e: PromptSubmitInput) => locked && byPerson(e) && !e.wait && e.turnId === turn ? turn : undefined;

/** Words typed during a turn can still be waiting when it ends. Claude Code would put them into the next turn, under its lock. */
export function noteTyped(e: PromptSubmitInput) {
  if (!byPerson(e)) return;
  if (e.turnId) typed = {};
  else leave();
}
export const typedWaiting = () => typed !== undefined;

/** Locks before the turn starts: the model can already be running when turn.start is heard. */
export function enter(text: string) {
  if (tickets(text).some(t => answers.has(t))) locked = true;
}

/** The message entered no turn after all. */
export function leave() { if (!turn) locked = false; }

/** Lifts the lock. False for a subagent's turn. */
export function endTurn($: EngineInterface, e: TurnCompleteInput) {
  if (e.agentId !== undefined || e.turnId !== turn) return false;
  turn = undefined;
  locked = false;
  // By then the typed words were read in this turn, or have started the next one.
  if (typed) {
    const mark = typed = {};
    $.clock.after(QUEUE_MS, () => { if (!turn && typed === mark) typed = undefined; });
  }
  return true;
}

export function answerLock(on: On) {
  on("turn.start", (_, e, next) => {
    if (e.agentId === undefined) {
      // A batch of messages starts one turn, but only its first text is here. Keep a lock that a later one has set.
      if (turn) locked = false;
      turn = e.turnId;
      enter(e.text);
    }
    return next(e);
  });
  // Under Code Mode, each call a script makes arrives here under its own tool name.
  on("tool.call", async ($, e, next) => {
    if (!locked || e.agentId !== undefined || next.origin.plugin !== "engine") return next(e);
    const tool: string = e.tool;
    if (tool === TOOL || tool === SEARCH || tool === "ToolSearch") return next(e);
    if (e.tool !== "Read") return { deny: BLOCKED };
    // Read expands ~ and trims spaces, so it would open another file than the one checked here.
    if (e.file_path !== e.file_path.trim() || e.file_path.startsWith("~")) return { deny: PRIVATE };
    const find = (name: string) => readWithDeadline($, $.fs.stat(name, { resolve: true })).catch(() => undefined);
    const [root, file] = await Promise.all([$.session.cwd().then(find), find(e.file_path)]);
    const real = file?.realPath;
    if (!root?.realPath || !real?.startsWith(root.realPath + "/")
      || SECRET_PATH.test(real.slice(root.realPath.length)) || SECRET_PATH.test(e.file_path)) return { deny: PRIVATE };
    return next(e);
  }).catch((_, e, next) => next.called ? next(e) : { deny: BLOCKED });
  // Claude has no search tool of its own by default: it searches with Bash, which can also change files.
  on("tool.run", { tool: SEARCH }, async ($, e) => {
    if (!locked || e.agentId !== undefined || !validQuery(e.query)) return { deny: "Only for answering an app message." };
    const cwd = $.plugin.root, root = await $.session.cwd();
    const found = await $.process.run(["node", cwd + "/dist/channel.mjs", "find"], {
      cwd, stdin: JSON.stringify({ root, query: e.query }), timeoutMs: SEARCH_MS,
    });
    if (found.exitCode !== 0 || found.isStdoutTruncated) return NO_SEARCH;
    const { matches, partial }: { matches: { path: string; text?: string }[]; partial: boolean } = JSON.parse(found.stdout);
    // The search runs outside the person's Read rules, so ask them about each file.
    const readable = new Set<string>();
    await readWithDeadline($, Promise.all([...new Set(matches.map(m => m.path))].map(async path => {
      if ((await $.tool.check({ tool: "Read", input: { file_path: root + "/" + path } })).decision === "allow") readable.add(path);
    })));
    const lines = matches.filter(m => readable.has(m.path)).map(m => m.path + (m.text ? ":" + m.text : ""));
    return { result: (lines.join("\n") || "No match.") + (partial ? "\n(Not everything was searched or shown. Use a narrower text.)" : "") };
  }).catch(() => NO_SEARCH);
}
