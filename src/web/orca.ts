import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { type Host, type HostAgent, orcaState } from "../board/host.ts";
import { orcaCli } from "../../plugin/shared/auto-connect.ts";
import { providerIds } from "../channel/orca-identity.ts";
import { handle, isOrcaSession, orca, orcaRoster, pane } from "../channel/orca-roster.ts";
import { text } from "../live/reader.ts";
import { isRecord } from "../../sdk/src/protocol.ts";

// Coalesce file changes without skipping the board’s ten-second rescan.
const CACHE_MS = 9000;
const OPEN_MS = 5000;
// On Linux /usr/bin/orca is a screen reader, not the terminal host.
export function orcaPath(env: NodeJS.ProcessEnv, platform = process.platform) {
  if (env.SHIPGANG_ORCA) return env.SHIPGANG_ORCA;
  if (env.ORCA_TERMINAL_HANDLE && env.ORCA_CLI_COMMAND && isAbsolute(env.ORCA_CLI_COMMAND)) return env.ORCA_CLI_COMMAND;
  if (platform === "linux") return ["/usr/bin/orca-ide", join(homedir(), ".local/bin/orca-ide")].find(existsSync);
}

type Terminal = HostAgent & { conversation?: string; runtime: string; pane?: string };

async function terminals(run: typeof orca, home?: string): Promise<Terminal[]> {
  const data = await orcaRoster(run);
  if (!isRecord(data) || data.ok !== true || !isRecord(data.result) || !Array.isArray(data.result.worktrees) || data.result.truncated
    || !isRecord(data._meta) || typeof data._meta.runtimeId !== "string" || !data._meta.runtimeId) return [];
  const runtime = data._meta.runtimeId;
  const rows: Terminal[] = [];
  const counts = new Map<string, number>();
  function count(key?: string) {
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const tree of data.result.worktrees) {
    if (!isRecord(tree) || !Array.isArray(tree.agents)) continue;
    for (const row of tree.agents) {
      if (!isRecord(row) || row.hasLivePty !== true) continue;
      const id = handle(row.address) ? row.address : undefined;
      const conversation = isOrcaSession(row.orcaSessionId) ? row.orcaSessionId : undefined;
      const key = pane(tree.worktreeId, row.paneKey);
      count(id);
      count(conversation);
      count(key);
      const agent = row.agentType;
      if (tree.hostId !== "local" || row.restoredUnconfirmed || row.structuredHostOwned || typeof agent !== "string" || (!id && !key && !conversation)) continue;
      rows.push({ id: id ?? (key ? "pane:" + row.paneKey : "session:" + conversation), pane: key, conversation, runtime,
        agent: text(orcaCli(agent)) ?? null, project: text(tree.repo) ?? "", title: text(row.conversationName ?? row.displayName ?? row.taskTitle) ?? null,
        state: orcaState(row.state),
        since: typeof row.stateStartedAt === "number" ? row.stateStartedAt : 0, sessionId: null, opens: !!id });
    }
  }
  const unique = rows.filter(r => (!r.opens || counts.get(r.id) === 1) && (!r.pane || counts.get(r.pane) === 1)
    && (!r.conversation || counts.get(r.conversation) === 1));
  const ids = await providerIds(unique.flatMap(r => r.conversation ? [r.conversation] : []), home).catch(() => undefined);
  for (const r of unique) {
    const native = r.conversation && ids?.get(r.conversation);
    if (native && native.cli === r.agent) r.sessionId = native.id;
  }
  return unique;
}

export function webHost(run = orca, home?: string): Host {
  let list: Terminal[] = [];
  let until = 0;
  async function refresh() {
    const started = Date.now();
    list = await terminals(run, home).catch(() => []);
    until = started + CACHE_MS;
    return list;
  }
  return {
    agents: async () => Date.now() < until ? list : refresh(),
    async open(before: Terminal) {
      const now = (await refresh()).find(t => t.id === before.id);
      if (!before.opens || !now?.opens || now.runtime !== before.runtime || now.pane !== before.pane || now.agent !== before.agent ||
        now.conversation !== before.conversation || now.sessionId !== before.sessionId) return false;
      const data = await run(["terminal", "switch", "--terminal", now.id]);
      return isRecord(data) && data.ok === true && isRecord(data.result) && isRecord(data.result.focus) &&
        data.result.focus.handle === now.id && data.result.focus.navigated !== false;
    },
  };
}

export async function show(path: string, env = process.env, platform = process.platform, run = orca,
  launch: (bin: string, address: string) => Promise<unknown> = (bin, address) => promisify(execFile)(bin, [address], { timeout: OPEN_MS })) {
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return false;
  const url = pathToFileURL(path).href;
  try {
    if (env.ORCA_TERMINAL_HANDLE) {
      const workspace = env.ORCA_WORKTREE_ID || env.ORCA_WORKSPACE_ID;
      const scope = workspace && workspace !== "global-floating-terminal" ? ["--worktree", workspace] : [];
      const result = await run(["browser", "tab", "create", "--url", url, "--focus", ...scope]);
      return isRecord(result) && result.ok === true;
    }
    if (platform === "darwin") await launch("/usr/bin/open", url);
    else if (platform === "linux" && (env.DISPLAY || env.WAYLAND_DISPLAY)) await launch("/usr/bin/xdg-open", url);
    else return false;
    return true;
  } catch { return false; }
}
