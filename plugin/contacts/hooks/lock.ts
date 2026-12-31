import type { EngineInterface, On } from "claude-code";
import { ANY, SEARCH, TOOL } from "./names";
import { readable } from "./read-only";

// App sharing can hold the same turn. Its two tools refuse anything but its own open question.
const SHIPGANG = new Set(["mcp__shipgang__submit_answer", "mcp__shipgang__search_project"]);
const BLOCKED = "This turn shows a contact's message, so it can only use Read and " + SEARCH + " on this project, then " + TOOL
  + ". Everything else is available again when this turn ends.";
const PRIVATE = "This file is missing, outside the project or may hold secrets, so it can't be read for a contact's message.";

/** A message is information: the turn that shows it only reads the project. */
export type ReadLock = { locked: boolean; turn?: string };

async function set($: EngineInterface, lock: ReadLock, locked: boolean) {
  if (lock.locked === locked) return;
  lock.locked = locked;
  // The app-message lock reads this, so a turn both of them hold lets each one's reply through.
  await $.state.set({ plugin: "shipgang", key: "reading" }, locked).catch(() => undefined);
}

/** Before the turn starts: the model can already be running when turn.start is heard. */
export async function hold($: EngineInterface, lock: ReadLock) { await set($, lock, true); }

/** The message entered no turn after all. */
export async function unhold($: EngineInterface, lock: ReadLock) { if (!lock.turn) await set($, lock, false); }

/** It was queued behind another turn instead: that turn is not this message's. */
export async function release($: EngineInterface, lock: ReadLock) { await set($, lock, false); }

/** The conversation changed under this terminal: nothing it read for a message carries over. */
export async function reset($: EngineInterface, lock: ReadLock) {
  lock.turn = undefined;
  await set($, lock, false);
}

export async function startTurn($: EngineInterface, lock: ReadLock, turnId: string, ours: boolean) {
  // A batch starts one turn, but only its first text is heard. Keep a lock a later one has set.
  const held = lock.locked && !lock.turn;
  lock.turn = turnId;
  await set($, lock, ours || held);
}

export async function endTurn($: EngineInterface, lock: ReadLock, turnId: string) {
  if (turnId !== lock.turn) return false;
  lock.turn = undefined;
  await set($, lock, false);
  return true;
}

export function guardTools(on: On, lock: ReadLock) {
  on("tool.call", { tool: ANY }, async ($, e, next) => {
    if (!lock.locked || e.agentId !== undefined || next.origin.plugin !== "engine") return next(e);
    const tool: string = e.tool;
    if (tool === TOOL || tool === SEARCH || tool === "ToolSearch" || SHIPGANG.has(tool)) return next(e);
    if (e.tool !== "Read") return { deny: BLOCKED };
    return await readable($, e.file_path) ? next(e) : { deny: PRIVATE };
  }).catch((_, e, next) => next.called ? next(e) : { deny: BLOCKED });
}
