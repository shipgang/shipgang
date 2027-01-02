import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { text, UUID } from "../live/reader.ts";
import type { Party } from "./view.ts";

export type ClaudeRow = { sessionId: string; name: string; cwd: string; state: "working" | "waiting" | "quiet"; waits?: Party["waits"] };

const WAITS: ReadonlyMap<unknown, Party["waits"]> = new Map([["permission prompt", "permission"], ["sandbox request", "request"], ["worker request", "request"], ["input needed", "question"], ["dialog open", "dialog"], ["goal proposal", "dialog"]]);
/** By Claude Code's own words; for one this does not know yet it only waits. */
export const waitsOf = (words: unknown) => WAITS.get(words);

const ROWS_MAX = 500;
const RUN_MS = 15_000;
const OUTPUT_MAX = 8_388_608;
// Documented: busy, waiting, idle. "shell" is idle with a background command, which wakes Claude when it ends.
export const claudeState = (status: unknown): ClaudeRow["state"] =>
  status === "busy" || status === "shell" ? "working" : status === "waiting" ? "waiting" : "quiet";

const candidates = (env: NodeJS.ProcessEnv) => {
  const path = (env.PATH ?? "").split(delimiter).filter(isAbsolute).map(dir => join(dir, "claude"));
  // An app started from the Dock gets a short PATH, so the usual install places come first.
  return [join(homedir(), ".local/bin/claude"), join(homedir(), ".claude/local/claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude", "/usr/bin/claude", ...path];
};

function findClaude(env: NodeJS.ProcessEnv) {
  for (const path of candidates(env)) {
    try {
      accessSync(path, constants.X_OK);
      if (statSync(path).isFile()) return path;
    } catch {}
  }
}

export function claudeRows(json: unknown): ClaudeRow[] {
  if (!Array.isArray(json)) return [];
  const rows: ClaudeRow[] = [];
  for (const r of json.slice(0, ROWS_MAX) as Record<string, unknown>[]) {
    if (typeof r !== "object" || r === null) continue;
    const { sessionId, name, cwd, pid } = r;
    // Without a process it is an old background job whose "blocked" would say "waiting for you" forever.
    if (!Number.isSafeInteger(pid) || typeof sessionId !== "string" || !UUID.test(sessionId) || typeof cwd !== "string") continue;
    const state = claudeState(r.status);
    const waits = state === "waiting" ? waitsOf(r.waitingFor) : undefined;
    // The list may be newer than the calls its session told, so a permission is not tied to one of them.
    rows.push({ sessionId, name: text(name)?.replace(/\p{Cf}/gu, "") || "", cwd, state, ...(waits && { waits: waits === "permission" ? "request" : waits }) });
  }
  return rows;
}

/** Claude's own list of running sessions, for those no host shows. Rejects when the list could not be read, so the last one stands. */
export function claudeAgents(env = process.env, bin = findClaude(env)) {
  return new Promise<ClaudeRow[]>((resolve, reject) => {
    if (!bin) return resolve([]);
    execFile(bin, ["agents", "--json"], { env, timeout: RUN_MS, maxBuffer: OUTPUT_MAX }, (error, stdout) => {
      if (error) return reject(error);
      try { resolve(claudeRows(JSON.parse(stdout))); } catch (e) { reject(e); }
    });
  });
}
