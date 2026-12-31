import type { EngineInterface } from "claude-code";
import type { CliCheck } from "../types";
import { availability, vendors } from "../shared/vendors";
import { readWithDeadline, singleRead } from "./deadline";
import { SERVER } from "./model";

const check = singleRead();

export async function inventory($: EngineInterface) {
  const r = await readWithDeadline($, check(() => $.mcp.call(SERVER, "agent_check", {})));
  const { checks, configIssues } = JSON.parse(r.content[0]?.text ?? "") as { checks: CliCheck[]; configIssues?: unknown };
  // The server leaves out an agent that agents.json refused, and then says why in configIssues.
  const subset = Array.isArray(configIssues) && configIssues.length > 0;
  if (r.isError || !Array.isArray(checks) || (subset ? checks.length > vendors.length : checks.length !== vendors.length)
    || new Set(checks.map(c => c?.agent)).size !== checks.length
    || !checks.every(c => vendors.includes(c?.agent) && typeof c.status === "string" && Object.hasOwn(availability, c.status))) throw new Error();
  return checks.map(({ agent, status }) => ({ agent, status }));
}
