import { randomUUID } from "node:crypto";
import type { AgentRow } from "../../plugin/types/index.d.ts";
import { permissionReview } from "./permission.ts";
import { askedQuestions, handlerFor, teamQuestion, type Pending } from "../adapters.ts";
import { display, singleLine, type TurnOrigin } from "../transcript.ts";

const MAX_QUESTION = 3000;

export class Requests {
  private queue: (Pending & { origin: TurnOrigin })[] = [];
  private shown?: string;

  get pending() { return this.queue[0]; }
  get queued() { return Math.max(0, this.queue.length - 1); }

  add(request: Omit<Pending, "id">, origin: TurnOrigin = "claude") {
    this.queue.push({ ...request, origin, id: randomUUID() });
  }

  current(detail: boolean) {
    const p = this.pending;
    if (!p) return;
    if (p.origin === "team") return "Waiting for the user in Team";
    if (p.origin === "user" && !detail) return "Waiting for the user in /shipgang";
    const summary = p.method === "session/request_permission"
      ? "Permission: " + display(permissionReview(p.params).title) : "Waiting for a reply";
    return summary + (this.queued ? " (+" + this.queued + ")" : "");
  }

  describe() {
    const p = this.pending;
    if (!p || p.origin !== "claude") return;
    this.shown = p.id;
    return p.method + "\n" + handlerFor(p.method).describe(p.params);
  }

  detail(team = false): AgentRow["pending"] {
    const p = this.pending;
    if (!p || (p.origin === "team") !== team) return;
    const handler = handlerFor(p.method);
    const kind = handler.direct;
    if (!kind) return;
    if (kind === "permission") {
      const { text, choices } = permissionReview(p.params);
      return { id: p.id, kind, text, choices: [...choices] };
    }
    if (team) {
      const question = teamQuestion(p.params);
      return question && { id: p.id, kind, text: question.text, singleQuestion: true };
    }
    const clean = singleLine(handler.describe(p.params));
    const clipped = clean.length > MAX_QUESTION;
    const text = clipped ? clean.slice(0, MAX_QUESTION) + "… [truncated]" : clean;
    const questions = askedQuestions(p.params, MAX_QUESTION);
    return { id: p.id, kind, text: text.toWellFormed(), ...(questions && { questions }) };
  }

  answer(answer: string, requestId?: string, team = false) {
    const p = this.pending;
    if ((p?.origin === "team") !== team || (team && !requestId)) throw new Error("stale request or wrong Team owner");
    if (requestId !== undefined) {
      if (!p || p.id !== requestId) throw new Error("stale request: refresh before replying");
      const kind = handlerFor(p.method).direct;
      if (!kind) throw new Error("this request needs agent_reply");
      if (!answer.trim()) throw new Error("answer cannot be empty");
      if (kind === "permission") {
        const choices = this.detail(team)?.choices ?? [];
        if (!choices.some(c => c === answer)) throw new Error("choose an offered one-shot permission: " + (choices.join(" or ") || "none; stop the turn"));
      }
    } else {
      if (!p) throw new Error("nothing is waiting for an answer");
      if (p.origin === "user") throw new Error("Only the user can answer this request in /shipgang; use agent_cancel to cancel the turn");
      // A direct reply can advance the queue while Claude is composing agent_reply.
      if (this.shown !== p.id) throw new Error("request changed: agent_wait before replying");
    }
    const handler = handlerFor(p.method);
    const result = team && handler.direct === "question" ? teamQuestion(p.params)?.reply(answer) : handler.reply(p.params, answer);
    if (result === undefined) throw new Error("Cannot answer an incomplete or multi-question request. Stop the run.");
    this.queue.shift();
    p.resolve(result);
  }

  decline() {
    for (const p of this.queue.splice(0)) p.resolve(handlerFor(p.method).decline);
  }
}
