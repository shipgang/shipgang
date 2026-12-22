import { createHash } from "node:crypto";
import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type { Sink } from "./acp/link.ts";
import { handlerFor } from "./adapters.ts";
import type { Turn } from "./turns/turn.ts";
import { REPORT_LIMIT, saveReport } from "./report.ts";

const SHA256_BYTES = 32;
export function reportDigest(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const bytes = value.split(".");
  return bytes.length === SHA256_BYTES && bytes.every(b => /^(?:0|[1-9]\d?|1\d\d|2[0-4]\d|25[0-5])$/.test(b));
}

export class SpecialistReport {
  private readonly instance: string;
  private expected?: string;
  private turn?: Turn;
  private message?: string;
  private text: string | undefined = "";
  path?: string;
  failed?: true;

  constructor(instance: string, expected: string) { this.instance = instance; this.expected = expected; }

  claim(turn: Turn, brief: string) {
    if (!this.expected) return;
    const expected = this.expected;
    this.expected = undefined;
    if (turn.origin !== "user" || createHash("sha256").update(brief).digest().join(".") !== expected) return this.fail();
    this.turn = turn;
  }

  fail() {
    if (this.path) return;
    this.expected = this.turn = undefined;
    this.reset();
    this.failed = true;
  }

  // Neither the clipped pane preview nor agent_wait's drainable buffer owns the final answer.
  bind(sink: Sink, session: { id: string; turn: Turn | null }, active: () => boolean): Sink {
    return {
      request: (method, params) => {
        if (active() && (!params?.sessionId || params.sessionId === session.id) && handlerFor(method).direct === "question") this.reset();
        return sink.request(method, params);
      },
      notify: (method, params) => {
        if (this.turn && session.turn === this.turn && !this.turn.done && method === "session/update"
          && active() && params?.sessionId === session.id && params.update) this.update(params.update);
        sink.notify(method, params);
      },
    };
  }

  private reset() { this.text = ""; this.message = undefined; }

  private update(update: SessionUpdate) {
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "plan") return this.reset();
    if (update.sessionUpdate !== "agent_message_chunk") return;
    if (update.messageId != null && update.messageId !== this.message) {
      this.reset();
      this.message = update.messageId;
    }
    if (this.text === undefined || update.content?.type !== "text") return;
    const part = update.content.text;
    this.text = typeof part === "string" && this.text.length + part.length <= REPORT_LIMIT ? this.text + part : undefined;
  }

  finish(turn: Turn, trusted: boolean) {
    if (turn !== this.turn) return;
    const text = this.text;
    this.fail();
    if (!trusted || !text || turn.cancelledBy || turn.error || turn.stopReason !== "end_turn") return;
    try {
      this.path = saveReport(this.instance, text);
      this.failed = undefined;
    } catch { /* A storage error must not change the turn or consume its output. */ }
  }
}
