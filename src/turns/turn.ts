import { RequestError, type PromptResponse } from "@agentclientprotocol/sdk";
import type { TeamResult } from "../../plugin/types/index.d.ts";
import { errText, type Link } from "../acp/link.ts";
import { display, lines, redact, RedactedStream, singleLine, teamText, type Origin, type Transcript, type TurnOrigin } from "../transcript.ts";

const MAX_TEXT = 30_000;
const MAX_ACTIVITY = 60;
const MAX_RESPONSE = 2048;
const PREVIEW_BUFFER = MAX_RESPONSE * 2;
const MAX_LABEL = 72;
const MAX_ERROR = 2000;
const MS_PER_SECOND = 1000;
let promptSeq = 0;

type Context = { transcript: Transcript; label?: string } & (
  | { origin: Origin; onFinish(): void }
  | { origin: "team"; promptId: string; warning(): string | undefined; onFinish(result: TeamResult): void }
);
const TEAM_STOPS = new Set(["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled", "error"]);

export class Turn {
  private readonly ctx: Context;
  readonly origin: TurnOrigin;
  readonly promptId: string;
  readonly started = Date.now();
  readonly label?: string;
  cancelledBy?: TurnOrigin;
  ended?: number;
  phase?: string;
  stopReason?: string;
  usage?: Record<string, number>;
  error?: string;
  private drained = false;
  private readonly stream = new RedactedStream();
  private text = "";
  private omitted = 0;
  private activity: string[] = [];
  private earlier = 0;
  private preview = "";
  private readonly lostBefore: number;

  constructor(ctx: Context) {
    this.ctx = ctx;
    this.lostBefore = ctx.transcript.lost;
    this.origin = ctx.origin;
    this.promptId = ctx.origin === "team" ? ctx.promptId : `shipgang-${process.pid}-${++promptSeq}`;
    if (ctx.label) this.label = display(ctx.label).slice(0, MAX_LABEL);
  }

  get done() { return this.ended !== undefined; }
  get seconds() { return Math.max(0, ((this.ended ?? Date.now()) - this.started) / MS_PER_SECOND); }
  get undrained() { return this.done && this.origin !== "user" && !this.drained; }

  releaseTeam(promptId: string) {
    if (this.origin !== "team" || this.promptId !== promptId || !this.undrained) throw new Error("stale or active Team turn");
    this.drained = true;
    this.text = "";
  }

  prompt(link: Link, sessionId: string, text: string) {
    this.ctx.transcript.prompt(text, this.origin);
    link.conn.agent.request<PromptResponse & { usage?: unknown }>("session/prompt", {
      sessionId, prompt: [{ type: "text", text }], _meta: { promptId: this.promptId },
    }).then(r => {
      this.recordUsage(r?.usage ?? r?._meta?.usage);
      if (this.ctx.origin === "team") {
        if (!TEAM_STOPS.has(r?.stopReason)) return this.finish("error", "Invalid ACP stop reason");
        const warning = this.ctx.warning();
        if (warning && r.stopReason === "end_turn") return this.finish("error", warning);
      }
      this.settle(r?.stopReason);
    }, e => {
      if (this.origin !== "team") return this.finish("error", errText(e));
      // Only a JSON-RPC error confirms a response. A transport rejection leaves the outcome unknown.
      if (e instanceof RequestError) this.finish("error", e.message);
      else this.finish("lost", "ACP prompt connection lost");
    });
  }

  recordUsage(value: unknown) {
    if (this.done || this.usage || !value || typeof value !== "object") return;
    const keys = ["inputTokens", "outputTokens", "cachedReadTokens", "totalTokens", "modelCalls"];
    const valid = Object.entries(value).filter(([k, v]) => keys.includes(k) && typeof v === "number"
      && (this.origin !== "team" || (Number.isSafeInteger(v) && v >= 0)));
    if (valid.length || this.origin !== "team") this.usage = Object.fromEntries(valid);
  }

  finish(stop: string | undefined, error?: string) {
    if (this.origin === "team" && stop !== "lost" && stop !== "error") return;
    this.settle(stop, error);
  }

  private settle(stop: string | undefined, error?: string) {
    if (this.done) return;
    if (typeof stop !== "string" || !stop.trim()) {
      stop = "error";
      error = "Agent did not report a stop reason";
    }
    this.stopReason = singleLine(stop);
    this.error = error && redact(this.origin === "team" ? teamText(error) : error).slice(0, MAX_ERROR).toWellFormed();
    this.append(this.stream.push("", true));
    if (this.origin === "team" && this.stream.overflowed && this.stopReason === "end_turn") {
      this.stopReason = "error";
      this.error = "Output omitted after an oversized line. Check the workspace before resolving.";
    }
    this.ended = Date.now();
    this.endTranscript();
    // Team keeps the transcript as the record of a run: one with a gap must not pass as a clean end.
    if (this.ctx.origin === "team" && this.ctx.transcript.lost > this.lostBefore) {
      this.error = "Could not finalize the Team transcript";
      if (this.stopReason === "end_turn") this.stopReason = "error";
    }
    if (this.ctx.origin !== "team") return this.ctx.onFinish();
    const result: TeamResult = {
      stop: this.stopReason, text: this.text.toWellFormed(), truncated: this.omitted > 0 || this.stream.overflowed,
      ...(this.usage && { usage: this.usage }), ...(this.error && { error: this.error }),
    };
    try { this.ctx.onFinish(result); }
    catch { console.error("[shipgang] Team result collector failed; release requires durable recovery"); }
  }

  private endTranscript() {
    this.ctx.transcript.flushUnfinished();
    const tok = this.usage ? `tokens in ${this.usage.inputTokens ?? "?"} / out ${this.usage.outputTokens ?? "?"}` : "";
    this.ctx.transcript.turnEnd(this.stopReason!, [this.seconds.toFixed(1) + "s", tok, this.error].filter(Boolean).join(" · "));
    this.ctx.transcript.note("ShipGang did not check for file changes. Review the workspace if the agent had write access.");
  }

  chunk(text: string) {
    if (this.done) return;
    this.phase = "Writing a response";
    this.append(this.stream.push(this.origin === "team" ? teamText(text) : text));
  }

  checkpoint() {
    if (!this.done) this.append(this.stream.checkpoint());
  }

  private append(safe: string) {
    if (this.origin !== "user") {
      const next = this.text + safe;
      this.omitted += Math.max(0, next.length - MAX_TEXT);
      this.text = next.slice(-MAX_TEXT);
    }
    if (this.preview.length < PREVIEW_BUFFER) this.preview += safe.slice(0, PREVIEW_BUFFER - this.preview.length);
  }

  get problem() {
    if (this.error) return display(this.error);
    if (this.stopReason === "cancelled") return this.cancelledBy ? { user: "by you", claude: "by Claude", team: "by Team" }[this.cancelledBy] : "by agent";
    if (this.stopReason === "lost") return "Connection dropped";
    if (this.stopReason === "error") return "No cause reported";
  }

  get response() {
    const clean = lines(this.preview + (this.preview.length < PREVIEW_BUFFER ? this.stream.preview : ""));
    const clipped = clean.length > MAX_RESPONSE || this.preview.length === PREVIEW_BUFFER;
    return clipped ? clean.slice(0, MAX_RESPONSE - 1) + "…" : clean;
  }

  record(line: string) {
    if (this.done || this.origin !== "claude") return;
    this.activity.push(singleLine(line));
    if (this.activity.length > MAX_ACTIVITY) {
      this.activity.shift();
      this.earlier++;
    }
  }

  drain() {
    if (this.origin === "team") return { text: "", activity: [], stopReason: undefined, error: undefined, usage: undefined };
    const { text, activity, omitted, earlier } = this;
    this.omitted = 0;
    this.earlier = 0;
    this.text = "";
    this.activity = [];
    if (this.done) this.drained = true;
    return {
      text: omitted ? `[… ${omitted} earlier chars omitted; see the transcript]\n` + text : text,
      activity: earlier ? [`… ${earlier} earlier`, ...activity] : activity,
      stopReason: this.stopReason,
      error: this.done && this.origin === "claude" ? this.error : undefined,
      usage: this.done && this.origin === "claude" ? this.usage : undefined,
    };
  }
}
