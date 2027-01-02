import { randomUUID } from "node:crypto";
import type { NewSessionResponse, ResumeSessionResponse } from "@agentclientprotocol/sdk";
import { TRANSCRIPT_DIR, type AgentSpec } from "./config.ts";
import { Transcript, display, redact, RECENT_TOOLS, type Origin, type TurnOrigin } from "./transcript.ts";
import type { AgentRow, ConfigChoice, TeamResult } from "../plugin/types/index.d.ts";
import { Link, errText, withTimeout, TimeoutError } from "./acp/link.ts";
import type { SpecialistReport } from "./report-acp.ts";
import { Turn } from "./turns/turn.ts";
import { Events, type Sending } from "./acp/events.ts";

const log = (...a: unknown[]) => console.error("[shipgang]", ...a); // stdout is the MCP channel
const DEFAULT_START_MS = 90_000;
const MAX_TIMER_MS = 2_147_483_647;
const SHORT_ID = 8;
const LOST_LINES = 5;

type Status = AgentRow["status"];
export class SessionIdentityError extends Error {}

export class Session {
  id = "";
  link: Link | null = null;
  transcript!: Transcript;
  turn: Turn | null = null;
  closed = false;
  private readonly nonce = randomUUID();
  private readonly startTimeout = Number(process.env.SHIPGANG_START_TIMEOUT_MS ?? DEFAULT_START_MS);
  private readonly events = new Events();
  private readonly requests = this.events.requests;
  private readonly options = this.events.options;
  private configuring = false;
  private opening?: Link;
  epoch = 0;
  private cancelling = false;
  private sending?: Sending;
  readonly agent: string;
  readonly spec: AgentSpec;
  readonly cwd: string;
  readonly sandbox: string | undefined;

  constructor(agent: string, spec: AgentSpec, cwd: string, sandbox: string | undefined) {
    this.agent = agent; this.spec = spec; this.cwd = cwd; this.sandbox = sandbox;
  }

  report?: SpecialistReport;
  onTeamInput?: () => void;
  get pending() { return this.requests.pending ?? null; }
  set onChange(listener: () => void) { this.events.onWake = listener; }
  get configEpoch() { return this.options.epoch; }
  get configNotice() { return this.options.notice; }
  summary() { return this.options.summary(); }
  settings(): ConfigChoice[] { return this.closed || !this.link ? [] : this.options.list().map(c => this.spec.specialist ? { ...c, writable: false } : c); }

  async configure(id: string, value: string) {
    const blocked = this.spec.specialist ? "Specialist settings are read-only" : this.blocked();
    if (blocked) throw new Error(blocked);
    const link = this.link;
    if (!link) throw new Error("session connection lost; no live configuration");
    this.configuring = true;
    try {
      await this.options.change(link, this.id, id, value);
      this.checkConnection(link);
    } catch (error) {
      if (error instanceof TimeoutError) await this.discard(link);
      throw error;
    } finally { this.configuring = false; }
  }

  // Grok’s UUIDv7 prefixes can collide for sessions started close together.
  get shortId() {
    const suffix = this.id.replace(/-/g, "").slice(-SHORT_ID);
    return /^[a-zA-Z0-9_]+$/.test(suffix) ? suffix : this.nonce.slice(-SHORT_ID);
  }

  private async connect() {
    let owner: Link | undefined;
    let opening = true;
    const active = (early = false) => !this.closed && (this.link === owner || (early && opening));
    const events = this.events.bind(this, active, () => this.sending);
    const sink = this.report?.bind(events, this, active) ?? events;
    try {
      owner = await Link.open(this.spec, this.cwd, this.sandbox, sink, this.startTimeout, link => {
        if (this.closed) throw new Error("session is closed");
        this.opening = link;
      });
    } finally { opening = false; this.opening = undefined; }
    const link = owner;
    if (this.closed) {
      await link.kill();
      throw new Error("session is closed");
    }
    this.link = link;
    link.closed.then(() => {
      if (this.link !== link) return;
      this.detach();
      // A dropped connection proves nothing about the work: report "lost", never "done".
      const team = this.turn?.origin === "team";
      if (this.turn && !this.turn.done && (!this.closed || team)) {
        this.turn.finish("lost", team ? "ACP connection lost" : link.stderrTail.slice(-LOST_LINES).join("\n") || undefined);
      }
      this.transcript?.note(`agent connection closed${this.closed || team ? "" : " (will resume on next send)"}`);
      this.events.wake();
    });
    return link;
  }

  private checkConnection(link: Link) {
    if (this.spec.specialist && this.events.accessWarning) throw new Error(this.events.accessWarning);
    if (this.closed || this.link !== link) throw new Error("session is closed");
  }

  detach() { this.link = null; this.events.disconnect(); }

  private async discard(link: Link) {
    if (this.link === link) this.detach();
    await link.kill();
  }

  private sessionParams() {
    return { cwd: this.cwd, mcpServers: [], ...(this.spec.sessionMeta && { _meta: this.spec.sessionMeta }) };
  }

  async start(mcpServers: { name: string; command: string; args: string[]; env: { name: string; value: string }[] }[] = []) {
    if (!Number.isInteger(this.startTimeout) || this.startTimeout < 1 || this.startTimeout > MAX_TIMER_MS) {
      throw new Error(`SHIPGANG_START_TIMEOUT_MS must be an integer between 1 and ${MAX_TIMER_MS}`);
    }
    const link = await this.connect();
    try {
      const r = await withTimeout(link.conn.agent.request<NewSessionResponse>("session/new", { ...this.sessionParams(), mcpServers }), this.startTimeout, "session/new");
      if (typeof r.sessionId !== "string" || !r.sessionId || /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(r.sessionId)) throw new SessionIdentityError("invalid ACP session id");
      this.checkConnection(link);
      this.id = r.sessionId;
      await this.options.initialize(link, this.id, this.agent, this.spec.mode, r, this.spec.specialist);
      this.checkConnection(link);
      const transcript = Transcript.create(TRANSCRIPT_DIR, this.agent, this.shortId, this.nonce);
      const init = link.init;
      const version = init.agentInfo?.version ?? init._meta?.agentVersion;
      transcript.header({
        session: this.id,
        agent: [init.agentInfo?.name ?? this.agent, version].filter(Boolean).join(" "),
        cwd: this.cwd, sandbox: this.sandboxLabel(), permissions: this.spec.permissionsLabel,
      });
      this.transcript = transcript;
      this.events.ready(this);
    } catch (e) {
      await this.discard(link);
      if (e instanceof SessionIdentityError) throw e;
      throw link.sandboxIssue(this.spec, this.sandbox) ?? link.startError(e);
    }
  }

  sandboxLabel() {
    if (this.spec.url) return "set by the server";
    if (!this.sandbox) return "none";
    if (this.spec.sandboxEnv) return `${this.sandbox} (via ${this.spec.sandboxEnv})`;
    const args = this.spec.sandboxArgs?.[this.sandbox] ?? [];
    return `${this.sandbox} (${args.length ? "args: " + args.join(" ") : "no sandbox flag"})`;
  }

  private async reconnect() {
    const link = await this.connect();
    try {
      if (!link.init?.agentCapabilities?.sessionCapabilities?.resume) throw new Error(`${this.agent} cannot resume sessions; start a new one`);
      const r = await withTimeout(link.conn.agent.request<ResumeSessionResponse>("session/resume", { sessionId: this.id, ...this.sessionParams() }), this.startTimeout, "session/resume");
      this.checkConnection(link);
      await this.options.initialize(link, this.id, this.agent, this.spec.mode, r, this.spec.specialist);
      this.checkConnection(link);
    } catch (e) {
      await this.discard(link);
      throw link.sandboxIssue(this.spec, this.sandbox) ?? link.startError(e);
    }
    this.transcript.note("session resumed on a new connection");
    return link;
  }

  private blocked() {
    if (this.closed) return "session is closed";
    if (!this.transcript) return "session is not ready";
    if (this.events.accessWarning) return this.events.accessWarning;
    if (this.turn?.origin === "team" && (!this.turn.done || this.turn.undrained || this.cancelling)) return "Team turn reserved until durable collection";
    if (this.configuring) return "a configuration change is in progress";
    if (this.sending || this.pending || (this.turn && !this.turn.done)) return "a turn is already running: agent_wait, agent_reply or agent_cancel first";
    if (this.turn?.undrained) return "Claude must collect the previous turn with agent_wait first";
  }

  send(text: string, label?: string) { return this.begin("claude", text, label); }
  sendDirect(text: string) { return this.begin("user", text); }

  sendTeam(text: string, promptId: string, onFinish: (result: TeamResult) => void): void {
    const blocked = this.blocked() || this.configNotice;
    if (blocked) throw new Error(blocked);
    const link = this.link;
    if (!link) throw new Error("Team worker connection lost");
    if (this.turn && this.turn.origin !== "team") throw new Error("Team requires a dedicated worker");
    if (!promptId.trim() || this.turn?.promptId === promptId) throw new Error("Team requires a fresh prompt ID");
    this.epoch++;
    const turn = this.turn = new Turn({ origin: "team", promptId, transcript: this.transcript,
      warning: () => this.events.accessWarning || this.configNotice,
      onFinish: result => { this.requests.decline(); this.events.wake(); onFinish(result); },
    });
    try { turn.prompt(link, this.id, text); }
    catch { turn.finish("lost", "Could not dispatch Team prompt"); }
  }

  releaseTeam(promptId: string): void {
    if (!this.turn) throw new Error("No Team turn");
    this.turn.releaseTeam(promptId);
    this.epoch++;
  }

  teamPending(): AgentRow["pending"] { return this.requests.detail(true); }

  replyTeam(answer: string, requestId: string): void {
    if (this.closed || !this.link || this.events.accessWarning || this.configNotice) throw new Error("Team worker changed");
    this.requests.answer(answer, requestId, true);
    this.transcript.answer(answer, "team");
    this.events.wake();
  }

  private async begin(origin: Origin, text: string, label?: string) {
    if (this.turn?.origin === "team") throw new Error("Dedicated Team worker");
    const blocked = this.blocked();
    if (blocked) throw new Error(blocked);
    // Reserve the slot across resume and mode pinning, not just session/prompt.
    this.epoch++;
    const sending = this.sending = { origin, cancelled: false };
    try {
      if (origin === "user") this.events.commands.check(this.id, text);
      const link = this.link ?? await this.reconnect();
      this.checkConnection(link);
      const warning = this.events.accessWarning || this.configNotice;
      if (warning) throw new Error(warning);
      if (sending.cancelled || this.pending) throw new Error("session changed before send; refresh and try again");
      if (origin === "user") this.events.commands.check(this.id, text);
      const turn = new Turn({ origin, label, transcript: this.transcript, onFinish: () => {
        this.report?.finish(turn, !this.closed && !this.events.accessWarning && !this.configNotice);
        this.requests.decline(); this.events.wake();
      } });
      this.report?.claim(turn, text);
      turn.prompt(link, this.id, text);
      this.turn = turn;
    } catch (error) {
      this.report?.fail();
      throw error;
    } finally { this.sending = undefined; this.events.wake(); }
  }

  reply(answer: string) {
    this.requests.answer(answer);
    this.transcript.answer(answer);
    this.events.wake();
  }

  replyDirect(requestId: string, answer: string) {
    if (!requestId) throw new Error("missing request id");
    this.requests.answer(answer, requestId);
    this.transcript.answer(answer, "user");
    this.events.wake();
  }

  async cancel(by: TurnOrigin = "claude") {
    this.epoch++;
    if (this.sending) this.sending.cancelled = true;
    this.requests.decline();
    const { link, turn } = this;
    if (link && turn && !turn.done) {
      if (this.cancelling || (turn.origin === "team" && turn.cancelledBy)) return;
      this.cancelling = turn.origin === "team";
      turn.cancelledBy = by;
      try {
        this.transcript.note({ user: "User", claude: "Claude", team: "Team" }[by] + " cancelled the turn");
        await link.cancel(this.id, this.spec.cancelMeta);
      } catch (error) {
        // A cancel stuck behind a prompt write could otherwise reach the next turn.
        if (this.link === link && (!this.closed || this.cancelling)) this.turn?.finish("lost", this.cancelling ? "Team cancel failed" : errText(error));
        await this.discard(link);
      } finally { this.cancelling = false; }
    }
  }

  private closing?: Promise<void>;
  close(by: TurnOrigin = "claude") { return this.closing ??= this.stop(by); }

  private async stop(by: TurnOrigin) {
    this.closed = true;
    this.events.wake();
    await Promise.all([this.cancel(by).catch(() => {}), this.opening?.kill()]);
    const link = this.link;
    await link?.closeSession(this.id).catch(() => {});
    await link?.kill();
    this.transcript?.note("session closed");
  }

  status(): Status {
    if (this.closed) return "closed";
    if (this.pending) return "needs_input";
    if (this.sending || (this.turn && !this.turn.done)) return "running";
    if (this.turn?.stopReason === "lost") return "lost";
    if (this.turn?.stopReason === "error") return "failed";
    return "done";
  }

  wait(ms: number, signal?: AbortSignal) {
    return this.events.wait(ms, signal, () => this.status() === "running", () => this.snapshot());
  }

  // Unlike snapshot(), a UI refresh must not drain output that agent_wait still needs.
  overview(detail = false): AgentRow {
    const t = this.sending ? null : this.turn;
    const { active, recent } = t ? this.transcript.overview() : { active: [], recent: [] };
    let current = this.requests.current(detail) ?? "";
    if (!current && this.sending) current = "Connecting";
    if (!current && t && !t.done) current = active.length ? "→ " + active.shift() : t.phase ?? "Working";
    return {
      id: redact(this.id), agent: display(this.agent), status: this.status(), cwd: redact(this.cwd), sandbox: display(this.spec.url ? "set by the server" : this.sandbox ?? "none"),
      transcript: redact(this.transcript.path), transcriptIncomplete: this.transcript.incomplete, label: t?.label, stop: t?.stopReason && display(t.stopReason),
      seconds: t ? Math.floor(t.seconds) : undefined,
      origin: this.sending?.origin ?? t?.origin, canSend: !this.blocked() && !(this.link && this.configNotice),
      accessWarning: this.events.accessWarning,
      ...(detail && t?.origin !== "team" && { turnError: t?.problem, response: t?.response, pending: this.requests.detail(), commands: this.events.commands.list(this.id) }),
      current, recent: [...active.map(s => "→ " + s), ...recent].slice(0, RECENT_TOOLS),
    };
  }

  snapshot() {
    const t = this.sending ? null : this.turn;
    const output = t?.origin === "team" ? undefined : t?.drain();
    return {
      status: this.status(), session: this.id, origin: this.sending?.origin ?? t?.origin,
      text: output?.text ?? "", activity: output?.activity ?? [], stopReason: output?.stopReason,
      error: output?.error, usage: output?.usage,
      question: this.requests.describe(), queued: this.pending?.origin === "claude" ? this.requests.queued : 0,
      transcript: t?.origin === "team" ? undefined : this.transcript?.where,
    };
  }
}

export { log, errText };
