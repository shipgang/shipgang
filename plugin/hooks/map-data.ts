import type { AgentInfo, EngineInterface } from "claude-code";
import type { AgentRow, MapNode, SessionMap } from "../types";
import { readWithDeadline, singleRead } from "./deadline";
import { teamAlert } from "./team-state";
import { view } from "./team-wire";
import { builderTree, stoppable } from "./native";

const MAX_NATIVE = 20;
const SUFFIX = 8;
export const MAP_MS = 900;
const ROSTER_MS = 150;
const list = singleRead();
const limits = singleRead();
const workers = singleRead();

// Never copy progress labels, descriptions, tool output or prompts to the graph.
export function summary(value?: string) {
  if (!value) return "";
  return /^[a-z0-9][a-z0-9._:@/-]{0,63}$/i.test(value) && !/:\/\/|secret|password|token|api[-_]?key|authorization|(?:sk[-_]|xai-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|AIza|eyJ)[\w-]{8,}/i.test(value) ? value : "[hidden]";
}

export function mapRow(r: AgentRow): AgentRow {
  const stop = r.stop && (["end_turn", "cancelled", "error", "refusal", "max_tokens", "max_turn_requests"].includes(r.stop) ? r.stop : "unknown");
  return { id: r.id, instance: r.instance, status: r.status, origin: r.origin, agent: summary(r.agent), alias: summary(r.alias),
    requestKind: r.requestKind === "permission" || r.requestKind === "question" ? r.requestKind : undefined,
    specialist: r.specialist === true ? true : undefined, report: r.report, reportFailed: r.reportFailed,
    transcript: r.transcript, cwd: "", sandbox: "", recent: [], current: "", seconds: r.seconds, stop,
    accessWarning: r.accessWarning || r.configNotice ? "Access changed" : undefined, telemetry: { model: summary(r.telemetry?.model) } };
}

function node(agent: AgentInfo): MapNode {
  const ours = agent.spawnedBy === "shipgang";
  const builder = ours && agent.type === "shipgang:isolated-builder";
  const inspector = ours && agent.type === "shipgang:inspector";
  const role = inspector && /^Team · (Reviewer|Researcher|Analyst)(?:-[a-f0-9]{8})?$/.exec(agent.description)?.[1] || "Inspector";
  const title = builder ? "Builder" : inspector ? role : summary(agent.name || agent.type) || "Claude";
  const tag = summary(agent.id.slice(-SUFFIX));
  const state = agent.taskStatus === "paused" ? "paused" : agent.status;
  const worktree = builder ? builderTree(agent.cwd) : undefined;
  return { key: "native:" + agent.startTime + ":" + agent.id, name: title + " · " + tag, state, worktree,
    reported: agent.kind === "in_process_teammate", detail: summary(agent.model) };
}

function rank(a: AgentInfo) {
  return stoppable(a) ? 0 : ["pending", "running", "waiting"].includes(a.status) ? 1 : 2;
}

export function nativeTree(source: AgentInfo[]) {
  const rows: AgentInfo[] = [];
  const compare = (a: AgentInfo, b: AgentInfo) => rank(a) - rank(b) || a.startTime - b.startTime || a.id.localeCompare(b.id);
  for (const a of source) {
    if (rows.length === MAX_NATIVE && compare(a, rows[rows.length - 1]!) >= 0) continue;
    const at = rows.findIndex(b => compare(a, b) < 0);
    rows.splice(at < 0 ? rows.length : at, 0, a);
    if (rows.length > MAX_NATIVE) rows.pop();
  }
  const native = rows.map(node);
  return { native, more: source.length - native.length };
}

async function boardGroup($: EngineInterface): Promise<SessionMap> {
  const { pool, current } = await view($, { tab: "workers" }, false);
  if (!current) return {};
  if (!pool) return { board: summary(current.board), workerIssue: "Only visible in the owner session" };
  return { board: summary(current.board), workers: pool.rows.map(w => ({
    key: "worker:" + current.board + ":" + current.epoch + ":" + w.instance, name: summary(w.agent) + " · " + w.instance.slice(-SUFFIX), state: w.state,
    ...(w.task && { task: w.task }),
    detail: [w.task && "Task #" + w.task, summary(w.model)].filter(Boolean).join(" · "),
  })) };
}

export async function readMap($: EngineInterface, page: "plan" | "agents" = "plan"): Promise<SessionMap> {
  // Supplemental roster reads must not hold up ACP requests or reuse a previous board.
  const budget = page === "agents" ? ROSTER_MS : MAP_MS;
  const [agents, background, board] = await Promise.all([
    readWithDeadline($, list(() => $.agent.list()), budget).then(nativeTree).catch(() => ({})),
    page === "plan" ? readWithDeadline($, limits(() => $.agent.limits()), MAP_MS).then(l => l.isBackgroundEnabled).catch(() => undefined) : undefined,
    readWithDeadline($, workers(async () => (await teamAlert($)).enabled ? boardGroup($) : {}), budget)
      .catch(() => ({ workerIssue: "Workers unavailable" })),
  ]);
  return { ...agents, ...board, background };
}
