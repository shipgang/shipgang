import type { EngineInterface, On, PromptSubmitInput, TurnCompleteInput } from "claude-code";
import { MAX_SEARCH_LINES } from "../shared/channel";
import { SEARCH as CONTACTS_SEARCH, TOOL as CONTACTS } from "../contacts/hooks/names";
import { readable } from "../contacts/hooks/read-only";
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

async function searchPage($: EngineInterface, root: string, query: string, after: string, timeoutMs: number) {
  const cwd = $.plugin.root;
  const found = await $.process.run(["node", cwd + "/dist/channel.mjs", "find"], {
    cwd, stdin: JSON.stringify({ root, query, after }), timeoutMs,
  });
  if (found.exitCode !== 0 || found.isStdoutTruncated) return;
  const { matches, partial }: { matches: { path: string; text?: string }[]; partial: boolean } = JSON.parse(found.stdout);
  const allowed = new Set<string>();
  await readWithDeadline($, Promise.all([...new Set(matches.map(m => m.path))].map(async path => {
    if ((await $.tool.check({ tool: "Read", input: { file_path: root + "/" + path } })).decision === "allow") allowed.add(path);
  })));
  return { matches, partial, allowed };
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
    // A contacts message in the same turn holds its own lock, under which its tool only answers that message.
    if (tool === CONTACTS || tool === CONTACTS_SEARCH) {
      return (await $.state.get({ plugin: "shipgang-contacts", key: "reading" })).value === true ? next(e) : { deny: BLOCKED };
    }
    if (e.tool !== "Read") return { deny: BLOCKED };
    return await readable($, e.file_path) ? next(e) : { deny: PRIVATE };
  }).catch((_, e, next) => next.called ? next(e) : { deny: BLOCKED });
  // Claude has no search tool of its own by default: it searches with Bash, which can also change files.
  on("tool.run", { tool: SEARCH }, async ($, e) => {
    if (!locked || e.agentId !== undefined || !validQuery(e.query)) return { deny: "Only for answering an app message." };
    const root = await $.session.cwd();
    const until = await $.clock.now() + SEARCH_MS;
    const lines: string[] = [];
    let after = "", partial = false, keep = 0;
    while (lines.length < MAX_SEARCH_LINES) {
      const timeoutMs = until - await $.clock.now();
      if (timeoutMs <= 0) { partial = true; break; }
      const page = await searchPage($, root, e.query, after, timeoutMs).catch(() => undefined);
      if (!page) {
        if (!after) return NO_SEARCH;
        partial = true;
        break;
      }
      partial ||= page.partial;
      // A page can end in the middle of a readable file. Replace the hits after the last refusal
      // only once their replacement has passed the Read checks.
      lines.length = keep;
      after = "";
      for (const m of page.matches) {
        if (!page.allowed.has(m.path)) {
          after = m.path;
          keep = lines.length;
        } else {
          lines.push(m.path + (m.text ? ":" + m.text : ""));
          if (lines.length === MAX_SEARCH_LINES) break;
        }
      }
      if (!after || !page.partial || page.matches.length < MAX_SEARCH_LINES) break;
    }
    return { result: (lines.join("\n") || "No match.") + (partial ? "\n(Not everything was searched or shown. Use a narrower text.)" : "") };
  }).catch(() => NO_SEARCH);
}
