import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import manifest from "../../plugin/.claude-plugin/plugin.json" with { type: "json" };

// The pane's hooks hide these from the model, but a Claude Code older than the engines range can start this
// server without loading the hooks.
export const PANE_ONLY = new Set(["agent_panel", "agent_manage", "team_control", "team_view", "team_status"]);

type Version = [number, number, number];
const parse = (text: unknown): Version | undefined => {
  const m = typeof text === "string" ? /^(\d+)\.(\d+)\.(\d+)(?:$|[-+])/.exec(text) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
};
const atLeast = (have: Version, need: Version) => {
  for (let i = 0; i < 3; i++) if (have[i] !== need[i]) return have[i]! > need[i]!;
  return true;
};

// plugin.json is the only source; a range other than ">=x.y.z" leaves no minimum and every client is refused.
const range = (manifest as { engines?: Record<string, string> }).engines?.["claude-code"];
export const MIN_CLAUDE_CODE = /^>=\s*\d+\.\d+\.\d+$/.test(range ?? "") ? range!.replace(/^>=\s*/, "") : undefined;

// Only a Claude Code that reports a version within the range gets pane tools. Other or unreadable clients
// have no ShipGang pane, so hiding the tools costs them nothing.
export function paneAllowed(client: unknown) {
  const info = client as { name?: unknown; version?: unknown } | undefined;
  const need = parse(MIN_CLAUDE_CODE), have = parse(info?.version);
  return info?.name === "claude-code" && !!need && !!have && atLeast(have, need);
}

// Call before registering tools. Pane tools stay disabled until initialized names a supported Claude Code;
// the list_changed then also reaches a client that listed tools before sending initialized.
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
