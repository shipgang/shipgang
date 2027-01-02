import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { text, UUID } from "../live/reader.ts";

export type ClaudeRow = { sessionId: string; name: string; cwd: string; state: "working" | "waiting" | "quiet" };

const ROWS_MAX = 500;
const RUN_MS = 15_000;
const OUTPUT_MAX = 8_388_608;
// Documented: busy, waiting, idle. "shell" is idle with a background command, which wakes Claude when it ends.
export const claudeState = (status: unknown): ClaudeRow["state"] =>
  status === "busy" || status === "shell" ? "working" : status === "waiting" ? "waiting" : "quiet";

const candidates = () => {
  const path = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute).map(dir => join(dir, "claude"));
  // An app started from the Dock gets a short PATH, so the usual install places come first.
  return [join(homedir(), ".local/bin/claude"), join(homedir(), ".claude/local/claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude", "/usr/bin/claude", ...path];
};

function findClaude() {
  for (const path of candidates()) {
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
    rows.push({ sessionId, name: text(name)?.replace(/\p{Cf}/gu, "") || "", cwd, state: claudeState(r.status) });
  }
  return rows;
}

/** Claude's own list of running sessions, for those no host shows. Rejects when the list could not be read, so the last one stands. */
export function claudeAgents(bin = findClaude()) {
  return new Promise<ClaudeRow[]>((resolve, reject) => {
    if (!bin) return resolve([]);
    execFile(bin, ["agents", "--json"], { timeout: RUN_MS, maxBuffer: OUTPUT_MAX }, (error, stdout) => {
      if (error) return reject(error);
      try { resolve(claudeRows(JSON.parse(stdout))); } catch (e) { reject(e); }
    });
  });
}
