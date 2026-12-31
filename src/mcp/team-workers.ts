import { createHash, randomUUID } from "node:crypto";
import { teamPrompt } from "../../plugin/shared/team-prompt.ts";
import { hiddenCharacters } from "../../plugin/shared/characters.ts";
import type { TeamBatchItem, TeamBatchOffer, TeamDispatch, TeamPool, TeamRun, TeamSummary, TeamTask, TeamWorker, TeamWorkerControl } from "../../plugin/types/index.d.ts";
import type { Board } from "../team/board.ts";
import { redact } from "../redaction.ts";
import { openChannel, type WorkerChannel } from "./worker-channel.ts";
import { TeamBatches } from "./team-batch.ts";
import { ActiveRun } from "./team-run.ts";
import { StartupIssue } from "../acp/startup.ts";
import { ModePinError } from "../acp/link.ts";
import { SessionIdentityError } from "../session.ts";
import type { Fleet } from "./fleet.ts";
import { launchCatalog } from "./manager.ts";

const RUN_MS = 1_800_000;
const MAX_WORKERS = 12;
const MAX_OFFERS = 32;
type Entry = ReturnType<Fleet["startWorker"]> & {
  policy: string;
  active?: ActiveRun; channel?: WorkerChannel; board?: Board;
  offer?: { token: string; binding: string };
  instance: string; phase: "starting" | "connected" | "failed"; reason?: string; closing?: Promise<void>;
};

function lifecycle(entry: Entry, kind: Parameters<Board["lifecycle"]>[1]) {
  // Loss of optional telemetry must never block emergency controls or consume recovery capacity.
  try { entry.board?.lifecycle(entry.instance, kind, entry.active?.run); }
  catch { entry.reason = "Some worker events could not be saved · check storage and feed capacity"; }
}

function describe(entry: Entry): TeamWorker {
  const { session, instance } = entry;
  const mcp = entry.channel && (entry.active ? entry.active.online ? "available" : entry.active.probing ? "pending" : "unsupported" : entry.channel.status());
  const base = { instance, ...(entry.reason && { reason: entry.reason }), agent: session.agent, sandbox: session.sandbox, ...(mcp && { mcp }) };
  if (entry.closing) return { ...base, state: "closing" };
  if (entry.active) return { ...base, ...entry.active.describe() };
  if (entry.phase === "failed") return { ...base, state: "failed", reason: entry.reason };
  if (entry.phase === "starting") return { ...base, state: "starting" };
  if (session.closed || !session.link) return { ...base, state: "offline", reason: "Connection lost · close and start a new worker" };
  if (session.pending) return { ...base, state: "unavailable", reason: "Agent requested input · close this worker; replies are not supported" };
  const row = session.overview();
  const model = session.summary().model;
  if (!row.canSend) return { ...base, model, state: "unavailable", reason: row.accessWarning || session.configNotice || "Session not ready" };
  return { ...base, model, state: "idle" };
}

function binding(entry: Entry, task: TeamTask, current: TeamSummary) {
  const { session } = entry;
  return JSON.stringify([current.board, current.epoch, current.revision, current.cwd, task.id, task.revision,
    task.generation, teamPrompt(task, current.cwd), session.epoch, session.configEpoch, session.summary(), entry.channel?.status()]);
}

// Instances are local to one owner selection. Takeover never reconnects an old worker.
export class TeamWorkers {
  private readonly fleet: Fleet;
  private catalog: NonNullable<TeamPool["catalog"]> = [];
  private defaultsKey = "";
  private readonly entries = new Map<string, Entry>();
  private launch = randomUUID();
  private previous = "[[],[]]";
  private version = 0;
  private stopping = false;
  private opening = false;
  readonly batches = new TeamBatches({
    profile: instance => {
      this.checkAssignment(instance);
      const entry = this.entries.get(instance)!;
      const { session } = entry;
      const { agent, sandbox } = session;
      const { policy } = entry;
      const mcp = entry.channel?.status();
      if (mcp === "pending") throw new Error("Wait for Team tools to finish probing");
      const profile = createHash("sha256").update(JSON.stringify([session.configEpoch, mcp, session.cwd])).digest("hex");
      return { agent, sandbox, policy, instance, ...session.summary(), profile, tools: mcp === "available" };
    },
    start: (...args) => this.startBatch(...args),
    cancel: (batch, reason) => {
      for (const { active } of this.entries.values()) if (active?.run.batch?.id === batch) active.stop(reason);
    },
  });

  constructor(fleet: Fleet) {
    this.fleet = fleet;
  }

  private refreshLaunch() {
    const fleet = this.fleet;
    const { key } = fleet.defaults.refresh();
    if (this.defaultsKey === key) return;
    this.defaultsKey = key;
    this.launch = randomUUID();
    this.catalog = launchCatalog(fleet).filter(({ agent }) => fleet.agents[agent].command && !fleet.agents[agent].url)
      .slice(0, MAX_OFFERS).map(({ agent, sandbox, policy, permission, sandboxes }) => ({
        agent, sandbox, policy, ...(permission && { permission, sandboxes }), ...(fleet.agents[agent].teamTools === false && { teamTools: false as const }),
      }));
  }

  get size() { return this.entries.size + Number(this.opening); }

  canMessage(id: number, promptId: string) {
    return !this.stopping && [...this.entries.values()].some(({ active }) => active && active.run.id === id
      && active.run.promptId === promptId && active.online);
  }

  snapshot(current: TeamSummary, pane: boolean, task?: TeamTask): TeamPool {
    const entries = [...this.entries.values()];
    const rows = entries.map(describe);
    this.batches.describe(current);
    const signature = JSON.stringify([current.batch, rows, entries.map(e => [e.session.pending?.id, e.session.configEpoch, e.active?.acknowledgments])]);
    const attention = rows.filter(row => row.state === "needs_input" || row.state === "quarantined").length;
    if (attention) current.attention = attention;
    if (pane && task && !this.stopping) {
      for (const row of rows) {
        const entry = this.entries.get(row.instance)!;
        if (row.state === "needs_input" && row.task === task.id) row.pending = entry.session.teamPending();
        if (this.batches.active || row.state !== "idle" || row.instance !== task.assignee || task.state !== "ready" || !task.brief.trim()) continue;
        const key = binding(entry, task, current);
        if (entry.offer?.binding !== key) entry.offer = { token: randomUUID(), binding: key };
        row.offer = entry.offer.token;
        row.policy = entry.policy;
      }
    }
    if (signature !== this.previous) { this.previous = signature; this.version++; }
    current.presence = this.version;
    current.workerCount = rows.length;
    if (pane) this.refreshLaunch();
    return pane && !this.stopping && !this.opening && rows.length < MAX_WORKERS ? { rows, launch: this.launch, catalog: this.catalog } : { rows };
  }

  checkAssignment(instance: string) {
    const entry = this.entries.get(instance);
    if (this.stopping || !entry || describe(entry).state !== "idle") throw new Error("STALE: select an idle Team worker");
  }

  execute(action: TeamDispatch, board: Board) {
    const current = board.status("user");
    if (this.stopping || current.mode !== "owner" || action.board !== current.board || action.epoch !== current.epoch) {
      throw new Error("STALE: refresh the owner board");
    }
    const entry = this.entries.get(action.instance);
    if (action.op === "resolve_run") {
      if (entry) throw new Error("BUSY: close the original worker before resolving its task");
      return board.resolveRun(action);
    }
    if (!entry || entry.closing) throw new Error("STALE: worker no longer present");
    if (action.op !== "dispatch") {
      const active = entry.active;
      if (!active || active.run.id !== action.id || active.run.promptId !== action.promptId) {
        throw new Error("STALE: this is not the current attempt");
      }
      // An unrelated board edit must not disable Stop for this exact prompt.
      if (action.op === "stop_run") return active.stop("user_stop");
      return active.reply(action.requestId, action.answer);
    }
    if (this.batches.active) throw new Error("BUSY: stop the active queue before a manual run");
    this.checkAssignment(action.instance);
    const task = board.view({ tab: "board", id: action.id }, "user").tasks[0];
    const { session, offer } = entry;
    if (!offer || offer.token !== action.offer || offer.binding !== binding(entry, task, current)) {
      throw new Error("STALE: review this worker and task again");
    }
    const mcp = entry.channel && entry.channel.status() !== "unsupported";
    const prompt = teamPrompt(task, current.cwd, mcp ? offer.token : undefined);
    // Reloading the pane doesn't replace a running server's prompt template.
    if (createHash("sha256").update(prompt).digest().join(".") !== action.promptHash) {
      throw new Error("STALE: prompt differs from review. Reconnect the matching server before running.");
    }
    if (hiddenCharacters(prompt) || redact(prompt) !== prompt || session.cwd !== current.cwd) {
      throw new Error("INVALID: check workspace and task for hidden or sensitive content");
    }
    return this.startRun(board, task, entry, action, prompt, mcp ? offer.token : randomUUID(), Date.now() + RUN_MS, !!mcp);
  }

  private startBatch(board: Board, task: TeamTask, item: TeamBatchItem, offer: TeamBatchOffer, ordinal: number, digest: string, elapsedUntil: number) {
    const entry = this.entries.get(item.instance)!;
    const { board: name, epoch, deadline, batch, limit } = offer;
    const action = { op: "dispatch" as const, board: name, epoch, revision: board.status("user").revision,
      id: task.id, generation: task.generation, taskRevision: task.revision, instance: item.instance, offer: batch, promptHash: digest };
    this.startRun(board, task, entry, action, item.prompt, item.promptId, deadline, item.tools, { debit: { id: batch, ordinal, digest, limit }, elapsedUntil });
  }

  private startRun(board: Board, task: TeamTask, entry: Entry, action: Extract<TeamDispatch, { op: "dispatch" }>,
    prompt: string, promptId: string, deadline: number, mcp: boolean, batch?: { debit: NonNullable<TeamRun["batch"]>; elapsedUntil: number }) {
    const { session, instance } = entry;
    const { agent, sandbox } = session;
    const { policy } = entry;
    const run = { id: task.id, epoch: action.epoch, generation: task.generation, attempt: task.attempt + 1,
      instance, agent, sandbox, policy, model: session.summary().model, transcript: redact(session.transcript.path),
      ...(mcp && { mcp: true as const }), pid: session.link?.child?.pid, promptId, deadline, batch: batch?.debit };
    const active = new ActiveRun(run, session, board, () => { if (entry.active === active) entry.active = undefined; }, () => {
      if (batch) this.batches.end("Run did not reach review · inspect the task");
    });
    // No await or ACP I/O between checking the live binding and committing intent.
    board.dispatch(action, run);
    entry.offer = undefined;
    entry.active = active;
    active.start(prompt, entry.channel, batch?.elapsedUntil);
    return { promptId: run.promptId };
  }

  async perform(action: TeamWorkerControl, current: TeamSummary, board?: Board) {
    if (this.stopping || current.mode !== "owner" || action.board !== current.board || action.epoch !== current.epoch
      || action.revision !== current.revision) throw new Error("STALE: refresh the owner board");
    if (action.op === "close_worker") {
      const entry = this.entries.get(action.instance);
      if (!entry) throw new Error("STALE: worker no longer present");
      entry.active?.beforeClose();
      this.batches.workerClosed(entry.instance);
      return this.remove(entry);
    }
    this.refreshLaunch();
    const key = this.defaultsKey;
    const profile = this.catalog.find(item => item.agent === action.agent);
    if (this.opening || action.launch !== this.launch || !profile) {
      throw new Error("STALE: review the current worker offer");
    }
    if ((action.sandbox !== undefined && !profile.sandboxes?.includes(action.sandbox)) || (action.permission !== undefined && !profile.permission)) {
      throw new Error("INVALID: unsupported worker access");
    }
    if (action.mcp && profile.teamTools === false) throw new Error("UNSUPPORTED: this adapter cannot accept Team tools");
    if (this.size >= MAX_WORKERS) throw new Error("LIMIT: close a worker first");
    this.launch = randomUUID();
    const instance = randomUUID();
    let entry: Entry;
    let channel: WorkerChannel | undefined;
    try {
      if (action.mcp) {
        this.opening = true;
        channel = await openChannel();
        const fresh = board?.status("user");
        if (this.stopping || !fresh || fresh.mode !== "owner" || fresh.epoch !== current.epoch || fresh.revision !== current.revision) {
          throw new Error("STALE: refresh before starting the worker");
        }
      }
      if (this.fleet.defaults.refresh().key !== key) throw new Error("STALE: review changed worker defaults");
      const worker = this.fleet.startWorker(action.agent, current.cwd, channel && [channel.server], action);
      const policy = profile.permission ? worker.session.spec.permissionsLabel! : profile.policy;
      entry = { ...worker, policy, channel, instance, board, phase: "starting" };
      worker.session.onTeamInput = () => lifecycle(entry, "session.needs_input");
    } catch (error) { await channel?.close(); throw error; }
    finally { this.opening = false; }
    this.entries.set(instance, entry);
    void entry.ready.then(() => {
      entry.phase = "connected";
      void entry.session.link?.closed.then(() => {
        if (!entry.closing && !this.stopping) {
          lifecycle(entry, "session.lost");
          this.batches.workerClosed(entry.instance);
        }
        return channel?.close();
      });
    }, error => {
      void channel?.close();
      entry.channel = undefined;
      entry.phase = "failed";
      entry.reason = error instanceof StartupIssue ? error.message
        : error instanceof SessionIdentityError
          ? "Agent returned an invalid or duplicate session ID · existing sessions unchanged"
          : error instanceof ModePinError
            ? "Could not confirm the configured mode · check CLI support and sandbox requirements. No fallback used."
            : "Check login, workspace, sandbox requirements and agent configuration";
    });
    return { instance };
  }

  private remove(entry: Entry) {
    return entry.closing ??= Promise.all([entry.channel?.close(), entry.close(this.stopping ? "team" : "user")]).then(() => {
      lifecycle(entry, "session.closed");
      this.entries.delete(entry.instance);
    });
  }

  async shutdown() {
    this.stopping = true;
    this.batches.end("Owner closed");
    for (const entry of this.entries.values()) entry.active?.shutdown();
    await Promise.all(Array.from(this.entries.values(), entry => this.remove(entry)));
  }
}
