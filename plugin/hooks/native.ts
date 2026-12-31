import type { AgentInfo, EngineInterface, On } from "claude-code";
import type { MemberOffer } from "../types";
import { deliveryReceipt, readWithDeadline } from "./deadline";
import { beginReport, trackNative } from "./reports";

const WRITER = "shipgang:isolated-builder";
const READER = "shipgang:inspector";
const MAX_TURNS = 32;
const MODES = ["default", "auto", "acceptEdits", "plan", "dontAsk", "bypassPermissions"];
const NO_START = "No launch · host mode, directory or background capability changed";
let permit: (MemberOffer & { target: string }) | undefined;

export function elevated(mode?: string) {
  return mode === "auto" || mode === "acceptEdits" || mode === "bypassPermissions";
}

const OUTSIDE = "Builder edits require an absolute file inside its own worktree";

const PROTECTED = /\\|(?:^|\/)(?:\.{1,2}|\.git(?:modules|attributes)?|\.claude|\.mcp\.json)(?:\/|$)/i;
const MAX_PARENTS = 32;
export async function withinTree(cwd: string, path: string, resolve: (name: string) => Promise<{ realPath?: string }>) {
  if (!path.startsWith(cwd + "/") || PROTECTED.test(path.slice(cwd.length))) return false;
  const root = (await resolve(cwd)).realPath;
  if (!root) return false;
  let current = path;
  for (let depth = 0; depth < MAX_PARENTS; depth++) {
    const found = await resolve(current).catch(error => {
      if (!error.message.endsWith(" failed: ENOENT")) throw error;
      return undefined;
    });
    if (found) {
      const real = found.realPath;
      return !!real && (real.startsWith(root + "/") || (depth > 0 && real === root)) && !PROTECTED.test(real.slice(root.length));
    }
    if (current === cwd) return false;
    current = current.slice(0, current.lastIndexOf("/"));
  }
  return false;
}

export function nativeGuards(on: On) {
  on("tool.call", { tool: ["Edit", "Write"] }, async ($, e, next) => {
    if (!e.agentId || next.origin.plugin !== "shipgang") return next(e);
    const rows = await readWithDeadline($, $.agent.list());
    const agent = rows.find(a => a.id === e.agentId);
    if (agent?.type !== WRITER || !/\/\.claude\/worktrees\/shipgang-[a-f0-9-]{36}$/.test(agent.cwd)
      || !await readWithDeadline($, withinTree(agent.cwd, e.file_path, path => $.fs.stat(path, { resolve: true })))) return { deny: OUTSIDE };
    return next(e);
  }).catch((_, e, next) => next.called ? next(e) : { deny: OUTSIDE });
  on("agent.offer", { agent: /^shipgang:(isolated-builder|inspector)$/ }, () => ({ isOffered: false }))
    .catch(() => ({ isOffered: false }));
  on("agent.spawn", { subagentType: /^shipgang:(isolated-builder|inspector)$/ }, async ($, e, next) => {
    const expected = permit;
    if (!expected || next.origin.plugin !== "shipgang" || e.provider.plugin !== "shipgang" || e.parentAgentId || !e.background || e.cwd !== expected.target
      || e.model !== selectedModel(expected) || (expected.model === "inherit" && e.parentModel !== expected.parentModel)
      || e.permissionMode !== expected.mode || e.prompt !== expected.brief
      || e.subagentType !== (expected.role === "Builder" ? WRITER : READER)) return { deny: NO_START };
    const cwd = await readWithDeadline($, $.session.cwd());
    if (permit !== expected || cwd !== expected.cwd) return { deny: NO_START };
    permit = undefined;
    return next(e);
  }).catch((_, e, next) => next.called ? next(e) : { deny: NO_START });
}

export async function permissionMode($: EngineInterface) {
  const { value } = await $.state.get({ plugin: "engine", key: "mode" });
  return value && MODES.includes(value) ? value : undefined;
}

export function stoppable(a: AgentInfo) {
  return a.spawnedBy === "shipgang" && a.kind === "local_agent" && (a.type === WRITER || a.type === READER)
    && a.taskStatus !== "paused" && ["pending", "running", "waiting"].includes(a.status) && !!a.id;
}

// agent- is Claude's own worktree name, shipgang- the Builder's.
export const builderTree = (cwd: string) => cwd.match(/\.claude\/worktrees\/(?:agent|shipgang)-[a-zA-Z0-9_-]{1,80}$/)?.[0];

export function stopStamp(a: AgentInfo) {
  return JSON.stringify([a.id, a.startTime, a.type, builderTree(a.cwd)]);
}

export async function stopNative($: EngineInterface, id: string, start: number, stamp: string) {
  const rows = await readWithDeadline($, $.agent.list());
  const found = rows.filter(a => a.id === id);
  if (found.length !== 1 || !stoppable(found[0]!) || found[0]!.startTime !== start || stopStamp(found[0]!) !== stamp || rows.some(a => a.name === id)) {
    return "Not stopped · member changed";
  }
  const receipt = await deliveryReceipt($, $.tool.call({ tool: "TaskStop", task_id: id }));
  return receipt.deny !== undefined || receipt.isError || receipt.result?.task_id !== id
    ? "Stop not confirmed · check /tasks" : "Stop requested · check /tasks";
}

async function stopAfterChange($: EngineInterface, id: string) {
  const rows = await readWithDeadline($, $.agent.list());
  const row = rows.find(a => a.id === id);
  if (row) return stopNative($, id, row.startTime, stopStamp(row));
}

function selectedModel(offer: MemberOffer) {
  return offer.model === "inherit" ? offer.parentModel : offer.model;
}

export async function projectBase($: EngineInterface, path: string) {
  const copy = await readWithDeadline($, $.vcs.detect({ path }));
  return copy?.vcs === "git" && copy.revision && /^[0-9a-f]{7,64}$/i.test(copy.revision) ? copy.revision : undefined;
}

async function matchesLaunch($: EngineInterface, offer: MemberOffer) {
  const [limits, mode, cwd, model] = await readWithDeadline($, Promise.all([
    $.agent.limits(), permissionMode($), $.session.cwd(), $.session.model(),
  ]));
  return limits.isBackgroundEnabled && limits.depth > 0 && limits.concurrent > 0 && mode && mode === offer.mode && cwd === offer.cwd
    && (offer.model !== "inherit" || (!!model && model === offer.parentModel)) && (offer.role !== "Builder" || mode !== "plan")
    && (offer.role !== "Builder" && !elevated(mode) || offer.approved);
}

export async function builderPath($: EngineInterface, cwd: string, name: string) {
  if (!/^shipgang-[0-9a-f-]{36}$/.test(name)) return;
  const copies = await readWithDeadline($, $.vcs.list({ path: cwd }));
  return copies.find(c => c.vcs === "git" && c.path.endsWith("/.claude/worktrees/" + name) && c.path !== cwd)?.path;
}

type Start = { state: "refused" | "started" | "unknown"; notice: string; builder?: string };
const refused = (notice: string): Start => ({ state: "refused", notice });

export async function launchNative($: EngineInterface, offer: MemberOffer): Promise<Start> {
  const writing = offer.role === "Builder";
  const type = writing ? WRITER : READER;
  if (!(await matchesLaunch($, offer))) return refused(NO_START);
  const profile = await readWithDeadline($, writing ? $.agent.register({
    name: "isolated-builder", permissionMode: offer.mode, description: "Implement in a separate Git worktree",
    prompt: "Use absolute paths under your assigned worktree. Implement only the reviewed task. Report changes and tests to run. No shell, publishing or delegation.",
    background: true, maxTurns: MAX_TURNS, tools: ["Read", "Grep", "Glob", "Edit", "Write"],
  }) : $.agent.register({
    name: "inspector", permissionMode: offer.mode, description: "Examine project sources without writing",
    prompt: "Inspect sources for the requested task. Return findings with file and line evidence. Never edit or delegate.",
    background: true, maxTurns: MAX_TURNS, tools: ["Read", "Grep", "Glob"],
  }));
  const name = "shipgang-" + offer.id;
  let path: string | undefined;
  let dispatched = false;
  let finish: (() => void) | undefined;
  try {
    if (profile.agent !== type) return refused(NO_START);
    if (writing) {
      if (!offer.base || await projectBase($, offer.cwd) !== offer.base) return refused("HEAD changed · review again");
      const isolation = $.vcs.isolate({ from: offer.cwd, for: "agent", base: "head", name });
      const copy = await deliveryReceipt($, isolation).catch(error => {
        void isolation.then(async late => {
          if (late.path && late.vcs === "git" && late.path.endsWith("/" + name) && late.path !== offer.cwd) {
            await $.vcs.release({ path: late.path, name, vcs: "git", isDiscard: false, reason: "Builder checkout timed out" });
          }
        }).catch(() => {});
        throw error;
      });
      if (copy.deny !== undefined || copy.vcs !== "git" || copy.path === offer.cwd || !copy.path.endsWith("/" + name)) {
        return refused("No isolated Git worktree · not started");
      }
      path = copy.path;
      const [root, target, copies] = await readWithDeadline($, Promise.all([
        $.vcs.detect({ path: offer.cwd }), $.vcs.detect({ path }), $.vcs.list({ path: offer.cwd }),
      ]));
      if (root?.revision !== offer.base || target?.revision !== offer.base || target.root !== path || root.root === path
        || !copies.some(c => c.path === path && c.vcs === "git")) return refused("Worktree not verified · not started");
    }
    // Same-plugin spawn hooks may be skipped. Bind the model and directory at the call site.
    if (!await matchesLaunch($, offer)) return refused(NO_START);
    const target = path ?? offer.workspace ?? offer.cwd;
    const since = await $.clock.now();
    const description = "Team · " + offer.alias;
    permit = { ...offer, target };
    if (!writing && offer.report) finish = beginReport();
    dispatched = true;
    const result = await deliveryReceipt($, $.agent.spawn({ subagentType: type, description,
      prompt: offer.brief, model: selectedModel(offer), cwd: target }));
    if (result.deny !== undefined) {
      dispatched = false;
      return refused("Launch refused · check mode, worktree and host limits");
    }
    const builder = path ? name : undefined;
    const mode = await readWithDeadline($, permissionMode($)).catch(() => undefined);
    if (mode !== offer.mode) {
      const stop = result.agentId ? await stopAfterChange($, result.agentId).catch(() => undefined) : undefined;
      return { state: "unknown", notice: "Permissions changed · " + (stop || "check /tasks immediately"), builder };
    }
    if (!result.agentId) return { state: "unknown", notice: "Launch uncertain · check /tasks before retrying", builder };
    await trackNative($, result.agentId, { slot: offer.slot, launch: offer.id, type, cwd: target, description,
      since, until: await $.clock.now(), report: !!finish }).catch(() => $.ui.toast("Check /tasks · tracking unavailable"));
    return { state: "started", notice: offer.role + " started · check Sessions or /tasks", builder };
  } catch {
    return dispatched ? { state: "unknown", notice: "Outcome unknown · check Sessions and /tasks", builder: path ? name : undefined }
      : refused("Not started · check host access and Git worktrees");
  } finally {
    finish?.();
    permit = undefined;
    await readWithDeadline($, profile.dispose()).catch(() => {});
    if (path && !dispatched) await readWithDeadline($, $.vcs.release({ path, name, vcs: "git", isDiscard: false,
      reason: "Builder did not start" })).catch(() => {});
  }
}
