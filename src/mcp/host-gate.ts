import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import manifest from "../../plugin/.claude-plugin/plugin.json" with { type: "json" };

// Older hosts can start the server without loading the hooks that hide these tools.
export const PANE_ONLY = new Set(["agent_panel", "agent_manage", "team_control", "team_view", "team_status", "live_report", "live_take"]);

type Version = [number, number, number];
const parse = (text: unknown): Version | undefined => {
  const m = typeof text === "string" ? /^(\d+)\.(\d+)\.(\d+)(?:$|[-+])/.exec(text) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
};
const atLeast = (have: Version, need: Version) => {
  for (let i = 0; i < 3; i++) if (have[i] !== need[i]) return have[i]! > need[i]!;
  return true;
};

const range = (manifest as { engines?: Record<string, string> }).engines?.["claude-code"];
export const MIN_CLAUDE_CODE = /^>=\s*\d+\.\d+\.\d+$/.test(range ?? "") ? range!.replace(/^>=\s*/, "") : undefined;

export function paneAllowed(client: unknown) {
  const info = client as { name?: unknown; version?: unknown } | undefined;
  const need = parse(MIN_CLAUDE_CODE), have = parse(info?.version);
  return info?.name === "claude-code" && !!need && !!have && atLeast(have, need);
}

// Clients can list tools before initialized and need the later list_changed.
export function gatePaneTools(server: McpServer) {
  const gated: RegisteredTool[] = [];
  const register = server.registerTool.bind(server) as (...args: unknown[]) => RegisteredTool;
  server.registerTool = ((name: string, ...rest: unknown[]) => {
    const tool = register(name, ...rest);
    if (PANE_ONLY.has(name)) { tool.enabled = false; gated.push(tool); }
    return tool;
  }) as typeof server.registerTool;
  server.server.oninitialized = () => {
    if (!paneAllowed(server.server.getClientVersion())) return;
    for (const tool of gated) tool.enabled = true;
    server.sendToolListChanged();
  };
}
