import type { EngineInterface, On, PromptSubmitInput, TurnCompleteInput } from "claude-code";
import { SEARCH as CONTACTS_SEARCH, TOOL as CONTACTS } from "../contacts/hooks/names";
import { readable } from "../contacts/hooks/read-only";
import { searchProject } from "../contacts/hooks/search";
import { SEARCH, TOOL, validQuery, type Question } from "./channel-tools";

const QUEUE_MS = 2000;
const BLOCKED = "This turn answers an app message, so it can only use Read and " + SEARCH + " on this project, then " + TOOL
  + ". Everything else is available again when this turn ends.";
const PRIVATE = "This file is missing, outside the project or may hold secrets, so it can't be read for an app message.";
const NO_SEARCH = { deny: "Search is unavailable. Use Read." };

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

// A read-only lock for a new answer must not affect work already running.
export const busyFor = () => locked ? "all" : turn ? "answer" : undefined;

const byPerson = (e: PromptSubmitInput) => e.origin.kind === "composer" || e.origin.kind === "bridge";

export const typedInto = (e: PromptSubmitInput) => locked && byPerson(e) && !e.wait && e.turnId === turn ? turn : undefined;

/** Words typed during a turn can still be waiting when it ends. Claude Code would put them into the next turn, under its lock. */
export function noteTyped(e: PromptSubmitInput) {
  if (!byPerson(e)) return;
  if (e.turnId) typed = {};
  else leave();
}
export const typedWaiting = () => typed !== undefined;

// The model can already be running when turn.start arrives.
export function enter(text: string) {
  if (tickets(text).some(t => answers.has(t))) locked = true;
}

export function leave() { if (!turn) locked = false; }

export function endTurn($: EngineInterface, e: TurnCompleteInput) {
  if (e.agentId !== undefined || e.turnId !== turn) return false;
  turn = undefined;
  locked = false;
  if (typed) {
    const mark = typed = {};
    $.clock.after(QUEUE_MS, () => { if (!turn && typed === mark) typed = undefined; });
  }
  return true;
}

export function answerLock(on: On) {
  on("turn.start", (_, e, next) => {
    if (e.agentId === undefined) {
      // A batch reports only its first text; a later message may already hold the lock.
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
    if (tool === CONTACTS || tool === CONTACTS_SEARCH) {
      return (await $.state.get({ plugin: "shipgang", key: "reading" })).value === true ? next(e) : { deny: BLOCKED };
    }
    if (e.tool !== "Read") return { deny: BLOCKED };
    return await readable($, e.file_path) ? next(e) : { deny: PRIVATE };
  }).catch((_, e, next) => next.called ? next(e) : { deny: BLOCKED });
  // Do not route a read-only search through Bash, which can write files.
  on("tool.run", { tool: SEARCH }, async ($, e) => {
    if (!locked || e.agentId !== undefined || !validQuery(e.query)) return { deny: "Only for answering an app message." };
    return { result: await searchProject($, e.query) };
  }).catch(() => NO_SEARCH);
}
