import "./mcp/node-version.ts";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { builtin, loadAgents } from "./config.ts";
import { Fleet } from "./mcp/fleet.ts";
import { log } from "./session.ts";
import { render, tool } from "./mcp/results.ts";
import { inventory } from "./mcp/discovery.ts";
import { registerTeam } from "./mcp/team.ts";
import { registerPanel } from "./mcp/panel.ts";
import { gatePaneTools } from "./mcp/host-gate.ts";
import { startLive } from "./mcp/live.ts";

// Grok loads Claude plugin MCP servers; standing down prevents recursive agent launches.
if ((process.env.SHIPGANG_CHILD || process.env.GROK_SESSION_ID) && !process.env.SHIPGANG_ALLOW_NESTED) {
  log("launched inside an agent session; not serving (set SHIPGANG_ALLOW_NESTED=1 to override)");
  process.exit(0);
}

const configIssues: string[] = [];
const agents = loadAgents(configIssues);
for (const issue of configIssues) log(issue);
const checkAgents = async () => ({ ...await inventory(agents), ...(configIssues.length && { configIssues }) });
if (process.argv.includes("--check-agents")) {
  const report = JSON.stringify(await checkAgents(), null, 2);
  await new Promise<void>(resolve => process.stdout.write(report + "\n", () => resolve()));
  process.exit(0);
}
const fleet = new Fleet(agents, configIssues);
// A plugin install adds no executable to PATH.
const WATCH_PATH = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./watch.ts" : "./watch.mjs", import.meta.url));
const WATCH = /^[A-Za-z0-9_./-]+$/.test(WATCH_PATH) ? WATCH_PATH : "'" + WATCH_PATH.replaceAll("'", "'\\''") + "'";
const SHUTDOWN_TIMEOUT_MS = 8000;
const CANCEL_WAIT = 15_000;
const DEFAULT_WAIT = 120_000;
const MAX_WAIT = 600_000;

const waitMs = (v?: number) => Math.min(Math.max(v ?? DEFAULT_WAIT, 0), MAX_WAIT);

const server = new McpServer({ name: "shipgang", version: "0.8.0", title: "ShipGang" });
const agentNames = Object.keys(agents);
const waitArg = z.number().optional().describe(`How long to block, ms (default ${DEFAULT_WAIT}, max ${MAX_WAIT}). On timeout status is "running" and the agent keeps working.`);
const sessionArg = z.string().describe("Session id or unique prefix/suffix. For a pane handoff use its exact shipgang: handle as session, once for send and unchanged for wait/reply. Never substitute a different id.");

server.registerTool("agent_check", {
  description: "Check built-in CLI availability before suggesting a team. Only found profiles are candidates. No spawn, network or authentication check.",
  annotations: { readOnlyHint: true }, inputSchema: {},
}, tool(async () => JSON.stringify(await checkAgents())));

server.registerTool("agent_new", {
  description:
    "Start a session with another coding agent over ACP. The agent knows nothing about this conversation: brief it fully in agent_send. " +
    "Every session writes a live human-readable transcript (text, tool calls, diffs, commands); tell the user its path. " +
    `Agents: ${agentNames.map((n) => `${n}${agents[n].description ? ` — ${agents[n].description}` : ""}`).join("; ") || "none"}` +
    (configIssues.length ? ". Tell the user their agent config has problems: " + configIssues.join(" ") : ""),
  inputSchema: {
    agent: z.string().default("grok").describe(`One of: ${agentNames.join(", ")}`),
    cwd: z.string().describe("Absolute project directory for the agent (not / or your home directory)"),
    sandbox: z.string().optional().describe("Sandbox profile. Built-in defaults: grok workspace unless saved otherwise (read-only for review; strict also available), agy/muse/codex/pi/opencode have no ShipGang sandbox. Custom profiles depend on agent configuration."),
  },
}, tool(async ({ agent, cwd, sandbox }) => {
  const s = await fleet.create({ agent, cwd, sandbox }, "claude");
  return `session: ${s.id}\nagent: ${agent} · cwd: ${cwd} · sandbox: ${s.sandboxLabel()}${builtin(agent, agents[agent]) && s.spec.permissionsLabel ? " · " + s.spec.permissionsLabel : ""}\ntranscript: ${s.transcript.path}\n(user can watch live in another terminal: node ${WATCH} ${s.shortId})`;
}));

server.registerTool("agent_send", {
  description:
    "Send a prompt to the agent session and wait for the turn. status: done (turn finished) | failed (agent error) | running (call agent_wait) | " +
    "needs_input (the agent asked something mid-turn: answer with agent_reply) | lost (agent connection dropped mid-turn). " +
    "Returns a summary of finished tool calls and the agent's text. Fails if a turn is already running, so a retry never starts a second turn.",
  inputSchema: {
    session: sessionArg, text: z.string().describe("Self-contained instructions"), wait_ms: waitArg,
    label: z.string().optional().describe("Short non-sensitive task title for /shipgang, e.g. 'Review retry logic'. Not sent to the agent."),
  },
}, tool(async ({ session, text, label, wait_ms }, signal) => {
  const s = await fleet.send(session, text, label);
  live?.handoff(s, label);
  return render(await s.wait(waitMs(wait_ms), signal), s.agent);
}));

server.registerTool("agent_wait", {
  description: "Keep waiting on a running turn. Returns text and activity produced since the previous call.",
  inputSchema: { session: sessionArg, wait_ms: waitArg },
}, tool(async ({ session, wait_ms }, signal) => {
  const s = fleet.need(session, true);
  return render(await s.wait(waitMs(wait_ms), signal), s.agent);
}));

server.registerTool("agent_reply", {
  description: "Answer a pending question or permission request on a Claude turn, then keep waiting. Only the user can answer pane turns.",
  inputSchema: { session: sessionArg, answer: z.string().describe("Answer text; the question says which formats are accepted"), wait_ms: waitArg },
}, tool(async ({ session, answer, wait_ms }, signal) => {
  const s = fleet.need(session, true);
  s.reply(answer);
  return render(await s.wait(waitMs(wait_ms), signal), s.agent);
}));

server.registerTool("agent_cancel", {
  description: "Cancel the running turn and decline pending requests. An agent can ignore the cancel: the result then says the turn is still running, and agent_close ends it. A stalled cancel resets the connection; if the vendor cannot resume, start a new session.",
  inputSchema: { session: sessionArg },
}, tool(async ({ session }, signal) => {
  const s = fleet.need(session, true);
  await s.cancel();
  return render(await s.wait(CANCEL_WAIT, signal), s.agent, s.spec.url ? "server" : "process");
}));

server.registerTool("agent_close", {
  description: "End the session and stop its agent process. Close sessions you no longer need.",
  inputSchema: { session: sessionArg },
}, tool(async ({ session }) => {
  const s = fleet.need(session);
  await fleet.close(s, "claude");
  return `closed ${s.id}\ntranscript kept at ${s.transcript.where}`;
}));

const panel = process.argv[2] === "--panel";
if (panel) gatePaneTools(server);
registerPanel(server, fleet, panel);
const team = panel ? registerTeam(server, fleet) : undefined;
// Only the server the hooks talk to writes: it alone hears this session's messages.
const live = panel ? startLive(server, fleet) : undefined;

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  // Even a wedged transport must reach the process-group cleanup in the exit hook.
  setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS).unref();
  await Promise.allSettled([fleet.shutdown(), team?.close()]);
  process.exit(0);
};
process.stdin.on("end", shutdown);
// Without a handler a signal ends Node before the exit hook that stops the agents' process groups can run.
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, shutdown);

await server.connect(new StdioServerTransport());
log(`ready; agents: ${agentNames.join(", ")}`);
