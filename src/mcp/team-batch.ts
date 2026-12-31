import { createHash, randomUUID } from "node:crypto";
import { teamPrompt } from "../../plugin/shared/team-prompt.ts";
import { hiddenCharacters } from "../../plugin/shared/characters.ts";
import type { TeamAction, TeamBatch, TeamBatchAction, TeamBatchItem, TeamBatchOffer, TeamSnapshot, TeamSummary, TeamTask } from "../../plugin/types/index.d.ts";
import type { Board } from "../team/board.ts";
import { redact } from "../redaction.ts";

export const BATCH_LIMIT = 3;
const WINDOW_MS = 1_800_000;
const PAGE_BYTES = 131_072;
const DIGEST = (offer: TeamBatchOffer) => createHash("sha256").update(JSON.stringify(offer)).digest().join(".");
type Profile = Omit<TeamBatchItem, "prompt" | "promptId" | "id" | "title" | "depends">;
type Ports = {
  profile(instance: string): Profile;
  start(board: Board, task: TeamTask, item: TeamBatchItem, offer: TeamBatchOffer, ordinal: number, digest: string, elapsedUntil: number): void;
  cancel(batch: string, reason: "deadline" | "user_stop"): void;
};

function item(task: TeamTask, cwd: string, ports: Ports, promptId: string): TeamBatchItem {
  const { title, id, depends, assignee } = task;
  if (!assignee || !task.brief.trim()) throw new Error("Assign a worker and brief to #" + id);
  const profile = ports.profile(assignee);
  const prompt = teamPrompt(task, cwd, profile.tools ? promptId : undefined);
  if (hiddenCharacters(prompt) || redact(prompt) !== prompt) throw new Error("Check workspace and task for hidden or sensitive content");
  return { ...profile, promptId, title, id, depends, prompt };
}

function review(ports: Ports, board: Board, current: TeamSummary, ids: number[], old?: TeamBatchOffer): TeamBatchOffer {
  if (!ids.length || ids.length > BATCH_LIMIT || new Set(ids).size !== ids.length) throw new Error("Choose 1–3 distinct tasks");
  const { tasks, graph } = board.batchInputs(current, ids);
  const { cwd, epoch, revision } = current;
  const items = tasks.map((task, index) => {
    if (!["ready", "waiting"].includes(task.state) || task.missing.some(id => !ids.slice(0, index).includes(id))) {
      throw new Error("Check readiness and select prerequisites before #" + task.id);
    }
    return item(task, cwd, ports, old?.items[index]?.promptId ?? randomUUID());
  });
  return { board: current.board, epoch, revision, cwd, batch: old?.batch ?? randomUUID(), graph,
    deadline: old?.deadline ?? Date.now() + WINDOW_MS, slots: 1, limit: ids.length, items };
}

// Serial, memory-only authority. Acceptance is the only automatic advance signal.
export class TeamBatches {
  private readonly ports: Ports;
  private offer?: TeamBatchOffer;
  private grant?: TeamBatchOffer;
  private state?: TeamBatch;
  private timer?: NodeJS.Timeout;
  private awaiting?: number;
  private elapsedUntil = 0;
  private offerUntil = 0;

  constructor(ports: Ports) { this.ports = ports; }

  get active() { return !!this.grant; }

  describe(current: TeamSummary) {
    current.batches = true;
    if (this.state) current.batch = { ...this.state };
  }

  preview(board: Board, page: TeamSnapshot, ids: number[]) {
    if (this.active || !ids.length) return;
    const current = page.current!;
    try {
      const previous = this.offer;
      let next = review(this.ports, board, current, ids, previous);
      if (previous && (previous.deadline <= Date.now() || performance.now() >= this.offerUntil || DIGEST(previous) !== DIGEST(next))) {
        next = review(this.ports, board, current, ids);
      }
      if (next.batch !== previous?.batch) this.offerUntil = performance.now() + WINDOW_MS;
      page.preview = this.offer = next;
      while (Buffer.byteLength(JSON.stringify(page)) > PAGE_BYTES) {
        if (page.tasks.length <= 1) throw new Error("Queue too large · review fewer tasks");
        page.tasks.pop();
        page.next--;
        page.more = true;
      }
    } catch (e) {
      delete page.preview;
      this.offer = undefined;
      page.batchIssue = e instanceof Error ? redact(e.message) : "Cannot prepare this queue";
    }
  }

  private change(status: TeamBatch["status"], reason?: string) {
    if (!this.state || !this.grant) return;
    this.state = { ...this.state, status, reason, version: this.state.version + 1 };
    if (status === "stopped" || status === "finished") {
      clearTimeout(this.timer);
      this.grant = undefined;
      this.awaiting = undefined;
    }
  }

  end(reason: string) { this.change("stopped", reason); }

  workerClosed(instance: string) {
    if (this.grant?.items.some(row => row.instance === instance)) this.end("Worker closed");
  }

  private checkTime() {
    if (!this.grant || this.grant.deadline <= Date.now() || performance.now() >= this.elapsedUntil) {
      this.end("Deadline passed");
      throw new Error("STALE: batch expired");
    }
  }

  control(action: TeamBatchAction, board: Board) {
    const current = board.status("user");
    if (current.mode !== "owner" || current.board !== action.board || current.epoch !== action.epoch) throw new Error("STALE: wrong board");
    if (action.op === "grant_batch") {
      const offer = this.offer;
      if (!offer || this.grant || offer.batch !== action.batch || action.revision !== current.revision ||
          action.digest !== DIGEST(offer) || offer.deadline <= Date.now() || performance.now() >= this.offerUntil) throw new Error("STALE: review the queue again");
      const ids = offer.items.map(row => row.id);
      if (DIGEST(review(this.ports, board, current, ids, offer)) !== action.digest) throw new Error("STALE: queue changed");
      this.offer = undefined;
      this.grant = offer;
      this.state = { batch: offer.batch, ids, deadline: offer.deadline, spent: 0, status: "running", version: 1 };
      const ms = Math.min(offer.deadline - Date.now(), this.offerUntil - performance.now());
      this.elapsedUntil = this.offerUntil;
      this.timer = setTimeout(() => {
        this.end("Deadline passed");
        this.ports.cancel(offer.batch, "deadline");
      }, ms).unref();
      this.advance(board);
      return;
    }
    const state = this.state;
    if (!state || state.batch !== action.batch || !this.grant) throw new Error("STALE: no matching active batch");
    if (action.op === "stop_batch") {
      this.end("Stopped by you");
      this.ports.cancel(state.batch, "user_stop");
      return;
    }
    if (action.version !== state.version) throw new Error("STALE: refresh batch controls");
    if (action.op === "pause_batch" && state.status === "running") return this.change("paused");
    if (action.op !== "resume_batch" || state.status !== "paused" || action.revision !== current.revision) {
      throw new Error("STALE: check batch status");
    }
    this.checkTime();
    this.change("running");
    if (!this.awaiting) this.advance(board);
  }

  applied(board: Board, action: TeamAction, revision: number, prior: number) {
    if (!this.grant || revision === prior) return;
    if (action.op !== "accept" || action.id !== this.awaiting) return this.end("Board changed · review remaining tasks again");
    this.awaiting = undefined;
    if (this.state!.spent === this.grant.limit) return this.change("finished");
    if (this.state!.status === "running") this.advance(board);
  }

  private advance(board: Board) {
    const offer = this.grant!, state = this.state!;
    try {
      this.checkTime();
      const current = board.status("user");
      const { tasks, graph } = board.batchInputs(current, state.ids);
      const next = tasks[state.spent];
      if (current.epoch !== offer.epoch || graph !== offer.graph || !next || next.state !== "ready" ||
          tasks.slice(0, state.spent).some(t => t.state !== "done" || t.acceptedBy !== "user")) throw new Error("Changed graph");
      for (const [index, task] of tasks.entries()) {
        const row = offer.items[index];
        if (JSON.stringify(item(task, current.cwd, this.ports, row.promptId)) !== JSON.stringify(row)) throw new Error("Changed profile");
      }
      this.checkTime();
      this.awaiting = next.id;
      this.ports.start(board, next, offer.items[state.spent], offer, state.spent + 1, DIGEST(offer), this.elapsedUntil);
      this.state!.spent++;
    } catch { this.end("Dispatch stopped · check worker, task, deadline and storage"); }
  }
}
