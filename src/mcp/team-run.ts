import type { TeamResult, TeamRun, TeamWorker } from "../../plugin/types/index.d.ts";
import type { Session } from "../session.ts";
import type { WorkerChannel } from "./worker-channel.ts";
import type { Board } from "../team/board.ts";

const CANCEL_GRACE_MS = 3_000;
const uncertain = (stop: string): TeamResult => ({ text: "", truncated: false, stop });

// Retain exclusive ownership until the collector commits, even when the ACP turn looks idle.
export class ActiveRun {
  readonly run: TeamRun;
  private readonly session: Session;
  private readonly board: Board;
  private readonly release: () => void;
  private readonly halt: () => void;
  private timer?: NodeJS.Timeout;
  private stopping?: string;
  private result?: TeamResult;
  private stored = false;
  private mailWarning?: string;
  private elapsedUntil = Infinity;

  private get expired() { return Date.now() >= this.run.deadline || performance.now() >= this.elapsedUntil; }
  private channel?: WorkerChannel;
  acknowledgments = 0;

  get probing() {
    return !this.result && !this.stopping && this.channel?.status() === "pending";
  }

  get online() {
    return !this.result && !this.stopping && !!this.session.link && !this.session.closed && !this.session.configNotice
      && !this.session.overview().accessWarning && !this.expired && this.channel?.status() === "available";
  }

  constructor(run: TeamRun, session: Session, board: Board, release: () => void, halt = () => {}) {
    this.run = run;
    this.session = session;
    this.board = board;
    this.release = release;
    this.halt = halt;
  }

  start(prompt: string, channel?: WorkerChannel, previewCutoff = Infinity) {
    // The queue can be revoked independently of this already-debited turn.
    const now = performance.now();
    this.elapsedUntil = Math.min(previewCutoff, now + (this.run.deadline - Date.now()));
    const remaining = this.elapsedUntil - now;
    if (remaining <= 0) return this.finish(uncertain("deadline"));
    this.timer = setTimeout(() => this.stop("deadline"), remaining).unref();
    try {
      if (this.run.mcp) {
        if (!channel) throw new Error("STALE: worker disconnected");
        this.channel = channel;
        channel.onProbe(() => channel.bind(this.run, call => {
          if (!this.online) throw new Error("STALE: inactive worker");
          const reply = this.board.worker(this.run, call);
          if (call.action.op === "ack") this.acknowledgments++;
          return reply;
        }, () => {
          if (this.result || this.stopping) return;
          this.halt();
          try { this.board.lifecycle(this.run.instance, "session.tools_lost", this.run); }
          catch { this.mailWarning = "Worker mail offline · restore storage to reconcile receipts"; }
        }));
      }
      this.session.sendTeam(prompt, this.run.promptId, result => this.finish(result));
    }
    catch { this.finish(uncertain("send_error")); }
  }

  private finish(result: TeamResult) {
    if (this.result) return;
    this.channel?.revoke();
    clearTimeout(this.timer);
    const reason = this.stopping ?? (this.expired ? "deadline" : undefined);
    this.result = reason && result.stop !== "cancelled" ? { ...result, stop: reason } : result;
    try {
      const state = this.persist();
      if (state !== "in_review" || reason) this.halt();
      if ((state === "in_review" || state === "failed") && !reason) {
        this.session.releaseTeam(this.run.promptId);
        this.release();
      }
    } catch { this.halt(); }
  }

  private persist() {
    if (!this.result || this.stored) return;
    const state = this.board.complete(this.run, this.result);
    this.stored = true;
    return state;
  }

  beforeClose() {
    if (!this.result) throw new Error("BUSY: stop the active task before closing this worker");
    try { this.persist(); }
    catch { throw new Error("STORAGE: result not saved. Restore storage and try Close again, or detach for takeover recovery."); }
  }

  shutdown() {
    if (!this.result) {
      this.stopping = "shutdown";
      this.finish(uncertain("shutdown"));
    }
  }

  stop(reason: "user_stop" | "deadline") {
    if (this.result || this.stopping) return;
    this.stopping = reason;
    this.halt();
    this.channel?.revoke();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.finish(uncertain(reason));
      void this.session.close("team").catch(() => {});
    }, CANCEL_GRACE_MS).unref();
    void this.session.cancel(reason === "deadline" ? "team" : "user").catch(() => {
      this.finish(uncertain(reason));
      void this.session.close("team").catch(() => {});
    });
  }

  reply(requestId: string, answer: string) {
    if (this.expired) this.stop("deadline");
    if (this.result || this.stopping) throw new Error("STALE: task is stopping or already finished");
    this.session.replyTeam(answer, requestId);
  }

  describe(): Pick<TeamWorker, "task" | "promptId" | "deadline" | "state" | "reason" | "model"> {
    const { id: task, promptId, deadline, model } = this.run;
    const base = { task, promptId, deadline, model, ...(this.mailWarning && { reason: this.mailWarning }) };
    if (this.result) return { ...base, state: "quarantined", reason: !this.stored
      ? "Result not saved · restore storage, then Close to retry saving"
      : "Session retired · close this worker and check the task before another run" };
    if (this.stopping) return { ...base, state: "running", reason: "Stopping · checking outcome" };
    if (this.session.pending) return { ...base, state: "needs_input" };
    return { ...base, state: "running" };
  }
}
