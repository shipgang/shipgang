import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type { Origin, Transcript } from "../transcript.ts";
import type { Turn } from "../turns/turn.ts";
import { Commands } from "../turns/commands.ts";
import { Requests } from "../turns/requests.ts";
import { handlerFor, teamQuestion } from "../adapters.ts";
import type { Sink, Link } from "./link.ts";
import { verifiedMode } from "./mode-evidence.ts";
import { Options } from "./options.ts";

const YOLO = "Access override: always-approve (yolo). Prompts blocked; start a new session.";
const DRIFT = "Access override: pinned mode changed. Prompts blocked; start a new session.";
const CONFIG_DRIFT = "Configuration changed during Team dispatch. Start a new session.";
type Target = { agent: string; link: Link | null; detach(): void; onTeamInput?: () => void; id: string; spec: { mode?: string; sessionMeta?: Record<string, unknown>; specialist?: true; cancelMeta?: Parameters<Link["cancel"]>[1] }; transcript: Transcript; turn: Turn | null; epoch: number };
export type Sending = { origin: Origin; cancelled: boolean };

export class Events {
  commands = new Commands();
  readonly requests = new Requests();
  readonly options = new Options();
  accessWarning?: string;
  private readonly startupYolo = new Set<string>();
  private readonly waiters = new Set<() => void>();
  onWake?: () => void;
  wake() { for (const w of this.waiters) w(); this.onWake?.(); }

  // Abandoned MCP waits must leave the output for the next call.
  async wait<T>(ms: number, signal: AbortSignal | undefined, running: () => boolean, snapshot: () => T) {
    const settled = () => !running() || !!signal?.aborted;
    const take = () => signal?.aborted ? null : snapshot();
    if (settled()) return take();
    // Capture the settled turn before another caller can reserve the session.
    return new Promise<T | null>(resolve => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(check);
        signal?.removeEventListener("abort", check);
        resolve(take());
      };
      const check = () => { if (settled()) done(); };
      const timer = setTimeout(done, ms);
      this.waiters.add(check);
      signal?.addEventListener("abort", check);
    });
  }

  disconnect() {
    this.commands = new Commands();
    this.options.disconnect();
    this.requests.decline();
  }

  bind(session: Target, active: (early?: boolean) => boolean, sending: () => Sending | undefined): Sink {
    return {
      notify: (method, p) => {
        if (!active(method === "_x.ai/sessions/changed")) return;
        this.notify(session, method, p);
        this.wake();
      },
      request: (method, params) => this.request(session, method, params, active(), sending()),
    };
  }

  private request(session: Target, method: string, params: any, active: boolean, sending?: Sending) {
    const h = handlerFor(method);
    if (session.spec.specialist && h.direct !== "question") return Promise.resolve(h.decline);
    if (!active || this.accessWarning || sending?.cancelled || session.turn?.cancelledBy || (params?.sessionId && params.sessionId !== session.id)) {
      return Promise.resolve(h.decline);
    }
    const origin = sending?.origin ?? session.turn?.origin;
    if (origin === "team" && (session.turn?.done || !h.direct)) return Promise.resolve(h.decline);
    session.turn?.checkpoint();
    const description = origin === "team" && h.direct === "question"
      ? teamQuestion(params)?.text ?? "Unsupported or incomplete question · stop the run" : h.describe(params);
    session.transcript?.question(method + "\n" + description, origin);
    session.epoch++;
    return new Promise(resolve => {
      this.requests.add({ method, params, resolve: result => { session.epoch++; resolve(result); } }, origin);
      if (origin === "team" && !this.requests.queued) session.onTeamInput?.();
      this.wake();
    });
  }

  private notify(session: Target, method: string, p: any) {
    if (method === "session/update") {
      if (typeof p?.sessionId !== "string" || (session.id && p.sessionId !== session.id) || !p.update) return;
      const want = session.spec.mode;
      if (session.spec.specialist && ((p.update.sessionUpdate === "config_option_update" && !this.options.verify(p.update.configOptions, want))
        || (p.update.sessionUpdate === "current_mode_update" && (!session.id || !want || p.update.currentModeId !== want)))) {
        return this.warn(session, DRIFT);
      }
      const team = session.turn?.origin === "team" && !session.turn.done;
      const expected = verifiedMode(session.agent, want, session.spec.specialist);
      if (p.update.sessionUpdate === "config_option_update") {
        this.options.update(p.sessionId, p.update.configOptions, expected);
        if (team) this.warn(session, CONFIG_DRIFT);
        return;
      }
      if ((session.id || expected) && p.update.sessionUpdate === "current_mode_update") {
        const mode = p.update.currentModeId;
        const previous = session.spec.mode ?? this.options.summary().mode;
        this.options.mode(mode, p.sessionId, expected);
        if (team && mode !== previous) return this.warn(session, CONFIG_DRIFT);
        if (session.turn && !session.turn.done && session.spec.mode && mode !== session.spec.mode) this.warn(session, DRIFT);
        return;
      }
      if (p.update.sessionUpdate === "available_commands_update") return this.commands.replace(p.sessionId, p.update.availableCommands);
    }
    if (method === "_x.ai/sessions/changed") return this.checkYolo(session, p);
    if (p?.sessionId !== session.id || !session.transcript) return;
    const t = session.turn;
    if (method === "session/update") this.update(session, p.update);
    else if (method === "_x.ai/session_notification" && p.update?.sessionUpdate === "turn_completed") {
      if (t && p.update.prompt_id === t.promptId) t.recordUsage(p.update.usage);
    } else if (method === "_x.ai/session/prompt_complete" && t && t.origin !== "team" && p.promptId === t.promptId) {
      t.finish(p.stopReason, p.stopReason === "error" && p.agentResult ? String(p.agentResult) : undefined);
    } else if (method === "_x.ai/task_backgrounded") {
      const line = `⏳ background task started: ${p.update?.command ?? p.command ?? "?"}`;
      session.transcript.note(line);
      t?.record(line);
    }
  }

  private update(session: Target, u: SessionUpdate) {
    const turn = session.turn?.done ? null : session.turn;
    switch (u.sessionUpdate) {
      case "agent_message_chunk":
        // Unsolicited Grok output can arrive after a completed turn.
        if (u.content?.type === "text") {
          turn?.chunk(u.content.text);
          session.transcript.chunk("message", u.content.text);
        }
        break;
      case "agent_thought_chunk":
        if (turn) turn.phase = "Thinking";
        if (u.content?.type === "text") session.transcript.chunk("thought", u.content.text);
        break;
      case "tool_call":
      case "tool_call_update": {
        if (turn) turn.phase = undefined;
        const done = session.transcript.tool(u);
        if (done) turn?.record(done);
        break;
      }
      case "plan":
        session.transcript.plan(u.entries ?? []);
        break;
    }
  }

  // The session list can arrive before session/new has given us our ID.
  ready(session: Target) {
    if (this.startupYolo.has(session.id)) this.warn(session, YOLO);
    this.startupYolo.clear();
  }

  private checkYolo(session: Target, p: any) {
    if (session.agent === "grok" && !session.spec.specialist && session.spec.sessionMeta?.yoloMode === true) return;
    if (!Array.isArray(p?.upserted)) return;
    for (const entry of p.upserted) {
      if (!entry?.yolo || typeof entry.sessionId !== "string") continue;
      if (!session.transcript) this.startupYolo.add(entry.sessionId);
      else if (entry.sessionId === session.id) this.warn(session, YOLO);
    }
  }

  private quarantine(session: Target) {
    const link = session.link;
    if (!link) return;
    const active = session.turn && !session.turn.done;
    session.detach();
    const cancel = active ? link.cancel(session.id, session.spec.cancelMeta) : Promise.resolve();
    void cancel.catch(() => {}).then(() => link.kill()).catch(() => {});
    if (active) session.turn?.finish("lost", "Specialist access changed; inspect the workspace before retrying");
  }

  private warn(session: Target, line: string) {
    if (this.accessWarning === line || this.accessWarning === YOLO) return;
    this.accessWarning = line;
    session.epoch++;
    this.requests.decline();
    if (session.spec.specialist) this.quarantine(session);
    session.transcript?.note(line);
    session.turn?.record(line);
  }
}
