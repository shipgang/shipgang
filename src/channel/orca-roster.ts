import { UUID } from "../../plugin/shared/channel.ts";
import { isRecord } from "../../sdk/src/protocol.ts";
import { localCommand } from "./targets.ts";

export const orca = (args: string[], env?: NodeJS.ProcessEnv) => localCommand("orca", [...args, "--environment", "local", "--json"], "", env);
// Orca's isOrcaSessionId accepts opaque ids too. Handles are a separate namespace.
export const isOrcaSession = (v: unknown): v is string => typeof v === "string" && /^(?!term_|structworker_)[A-Za-z0-9_-]{8,128}$/.test(v);
export const handle = (v: unknown): v is string => typeof v === "string" && v.startsWith("term_") && UUID.test(v.slice("term_".length));
export const pane = (worktree: unknown, key: unknown) => typeof worktree === "string" && worktree && typeof key === "string" && key
  ? JSON.stringify([worktree, key]) : undefined;

// worktree ps can know the pane before it has a handle. terminal list issues one for each live PTY.
async function handles(run: typeof orca, runtime: string) {
  const data = await run(["terminal", "list", "--limit", "1000"]);
  const byPane = new Map<string, string | undefined>();
  if (!isRecord(data) || data.ok !== true || !isRecord(data._meta) || data._meta.runtimeId !== runtime ||
    !isRecord(data.result) || data.result.truncated || !Array.isArray(data.result.terminals)) return byPane;
  for (const t of data.result.terminals) {
    if (!isRecord(t) || t.executionHostId !== "local" || t.connected !== true || t.orphaned || (t.verdict !== undefined && t.verdict !== "live") ||
      typeof t.tabId !== "string" || !t.tabId || t.tabId.includes(":") || typeof t.leafId !== "string" || !UUID.test(t.leafId) || !handle(t.handle)) continue;
    const key = pane(t.worktreeId, t.tabId + ":" + t.leafId);
    if (key) byPane.set(key, byPane.has(key) ? undefined : t.handle);
  }
  return byPane;
}

// The board and the fresh scan before an invitation need the same address for an unaddressed pane.
export async function orcaRoster(run = orca) {
  const data = await run(["worktree", "ps", "--limit", "1000"]);
  if (!isRecord(data) || data.ok !== true || !isRecord(data.result) || !Array.isArray(data.result.worktrees) || data.result.truncated ||
    !isRecord(data._meta) || typeof data._meta.runtimeId !== "string" || !data._meta.runtimeId) return data;
  const missing = (r: unknown): r is Record<string, unknown> => isRecord(r) && r.hasLivePty === true && !r.address && !!r.paneKey;
  const trees = data.result.worktrees;
  if (!trees.some(t => t?.hostId === "local" && Array.isArray(t.agents) && t.agents.some(missing))) return data;
  const byPane = await handles(run, data._meta.runtimeId).catch(() => undefined);
  if (!byPane?.size) return data;
  const worktrees = trees.map(t => {
    if (t?.hostId !== "local" || !Array.isArray(t.agents)) return t;
    const agents = t.agents.map((r: unknown) => {
      if (!missing(r)) return r;
      const key = pane(t.worktreeId, r.paneKey);
      const address = key && byPane.get(key);
      return address ? { ...r, address } : r;
    });
    return { ...t, agents };
  });
  return { ...data, result: { ...data.result, worktrees } };
}
