import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { hiddenCharacters } from "../../shared/characters.ts";
import { NOT_STARTED } from "../../shared/launch.ts";
import type { Management, Manager } from "../../types/index.d.ts";
import { launchPolicy, resolveSandbox } from "../config.ts";
import { display, redact } from "../transcript.ts";
import { reportDigest } from "../report-acp.ts";
import { WorkspaceIssue, type Fleet } from "./fleet.ts";
import { StartupIssue } from "../acp/startup.ts";
import { access } from "./defaults.ts";
import { inventory } from "./discovery.ts";
import { consumeIntent } from "./intent.ts";
import { tool } from "./results.ts";

const ALIAS_LIMIT = 48;
const PATH_LIMIT = 4096;
const PAYLOAD_LIMIT = 32_768;
const visible = (s: string) => !hiddenCharacters(s) && !/\p{Cc}/u.test(s) && redact(s) === s;
const name = (s: string) => typeof s === "string" && /^[a-zA-Z0-9_.-]{1,80}$/.test(s) && visible(s);
const alias = z.string().max(ALIAS_LIMIT).refine(visible);
const target = { session: z.string().min(1), revision: z.string().min(1) };
const schema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("create"), server: z.string().uuid(), agent: z.string(), alias,
    cwd: z.string().min(1).max(PATH_LIMIT).refine(visible), sandbox: z.string().optional(), permission: z.string().optional(),
    specialist: z.literal(true).optional(), report: z.string().refine(reportDigest).optional() }).refine(action => !action.report || action.specialist),
  z.strictObject({ op: z.literal("defaults"), server: z.uuid(), agent: z.string(), permission: z.string(), sandbox: z.string().optional() }),
  z.strictObject({ op: z.literal("rename"), ...target, alias }),
  z.strictObject({ op: z.literal("configure"), ...target, id: z.string(), value: z.string() }),
  z.strictObject({ op: z.literal("stop"), ...target }),
  z.strictObject({ op: z.literal("close"), ...target }),
  z.strictObject({ op: z.literal("reserve"), ...target }),
  z.strictObject({ op: z.literal("revoke"), ...target, handle: z.string().min(1).optional() }),
]) satisfies z.ZodType<Management>;

export const managerSchema = z.object({
  protocol: z.literal("manager-v1"), server: z.string(), accessIssue: z.literal(true).optional(), configIssue: z.string().optional(),
  catalog: z.array(z.object({ agent: z.string(), permission: z.string().optional(), sandbox: z.string().optional(), sandboxes: z.array(z.string()), policy: z.string() })),
  history: z.array(z.object({ agent: z.string(), alias: z.string().optional(), instance: z.string(), transcript: z.string(), transcriptIncomplete: z.string().optional(), by: z.string() })),
}) satisfies z.ZodType<Manager>;

export function launchCatalog(fleet: Fleet) {
  const catalog: Manager["catalog"] = [];
  for (const [agent, spec] of Object.entries(fleet.agents)) {
    if (!name(agent) || (spec.defaultSandbox && !name(spec.defaultSandbox))) continue;
    let sandbox: string | undefined;
    let permission: string | undefined;
    let policy = launchPolicy(agent, spec);
    try {
      const effective = access(agent, spec, fleet.defaults.snapshot);
      permission = effective.permission;
      if (permission) policy = effective.spec.permissionsLabel!;
      sandbox = resolveSandbox(agent, effective.spec);
    }
    catch { continue; }
    const profiles = spec.sandboxes ?? Object.keys(spec.sandboxArgs ?? {});
    const sandboxes = spec.url ? [] : profiles.filter(value => {
      if (!name(value)) return false;
      try { return resolveSandbox(agent, spec, value) === value; }
      catch { return false; }
    });
    if (sandbox && !sandboxes.includes(sandbox)) sandboxes.unshift(sandbox);
    catalog.push({ agent, sandbox, sandboxes, policy, permission });
  }
  return catalog;
}

export function registerManager(server: McpServer, fleet: Fleet) {
  let key = "";
  const manager: Manager = { protocol: "manager-v1", server: randomUUID(), catalog: [], history: fleet.history,
    ...(fleet.configIssues.length && { configIssue: fleet.configIssues.join(" · ") }) };
  function snapshot() {
    const current = fleet.defaults.refresh();
    if (current.key !== key) {
      key = current.key;
      manager.server = randomUUID();
      manager.catalog = launchCatalog(fleet);
      manager.accessIssue = current.invalid;
    }
    return manager;
  }
  let starting = false;

  async function perform(action: Management) {
    if (action.op === "create" || action.op === "defaults") {
      const item = snapshot().catalog.find(c => c.agent === action.agent);
      const refuse = (text: string) => new Error(action.op === "create" && action.specialist ? NOT_STARTED + text : text);
      if (manager.server !== action.server || starting) throw refuse("Launch changed or pending. Refresh Agents first.");
      if (!item || (action.sandbox !== undefined && !item.sandboxes.includes(action.sandbox))) throw refuse("Invalid launch profile.");
      starting = true;
      // Rotate even on failure: independently minted proofs for the same form must not start two agents.
      manager.server = randomUUID();
      try {
        if (action.op === "defaults") {
          await fleet.defaults.save(key, action.agent, fleet.agents[action.agent], { permission: action.permission, sandbox: action.sandbox });
          return { server: snapshot().server };
        }
        if (action.specialist && !(await inventory(fleet.agents, process.env.PATH, process.versions.node)).checks.some(c => c.agent === action.agent && c.status === "found")) {
          throw new Error("Specialist unavailable");
        }
        const s = await fleet.create(action, "user", action.alias.trim() || undefined);
        return { session: s.id, ...fleet.binding(s) };
      } catch (e) {
        if (action.op === "defaults") throw new Error("Cannot save access defaults. Refresh and check your ShipGang home.");
        if (e instanceof WorkspaceIssue || e instanceof StartupIssue) throw refuse(e.message);
        if (action.specialist) throw refuse("Specialist start failed. Check CLI, login and restricted mode. No fallback.");
        throw new Error("Start failed. Check vendor login, launch profile and workspace.");
      } finally { starting = false; }
    }
    if (action.op === "revoke" && action.handle) {
      const s = fleet.sessions.get(action.session);
      if (!s) throw new Error("Session closed.");
      fleet.revoke(s, action.handle);
      return {};
    }
    const s = fleet.exact(action.session, action.revision);
    const state = fleet.state(s);
    switch (action.op) {
      case "reserve": return { handle: fleet.reserve(s) };
      case "revoke": fleet.revoke(s); break;
      case "rename":
        fleet.available(s);
        state.alias = action.alias.trim() || undefined;
        state.version++;
        break;
      case "configure":
        fleet.available(s);
        await s.configure(action.id, action.value);
        break;
      case "stop":
        if (s.status() !== "running" && !s.pending) throw new Error("No active turn.");
        await s.cancel("user");
        return { reset: !s.link };
      case "close": await fleet.close(s, "user"); break;
    }
    return {};
  }

  server.registerTool("agent_manage", {
    description: "Internal terminal actions. Not for agent use.",
    inputSchema: { payload: z.string().max(PAYLOAD_LIMIT), intent: z.string().uuid() },
  }, tool(async ({ payload, intent }) => {
    if (!consumeIntent({ payload }, intent)) throw new Error("No matching manager action.");
    let input: unknown;
    try { input = JSON.parse(payload); } catch { throw new Error("Malformed manager action."); }
    const parsed = schema.safeParse(input);
    if (!parsed.success) throw new Error("Invalid action. Check name (48 characters max), project and options.");
    try { return JSON.stringify({ ok: true, ...await perform(parsed.data) }); }
    catch (e) { throw new Error(display(e instanceof Error ? e.message : "Action failed")); }
  }));
  return snapshot;
}
