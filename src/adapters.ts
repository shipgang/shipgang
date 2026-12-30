import { redact, singleLine } from "./redaction.ts";
import { incomplete, permissionReview } from "./turns/permission.ts";

const MAX_TEAM_QUESTION = 3000;
const MAX_PLAN = 4000;
const MAX_PARAMS = 1500;

// Agent→client requests parked until an explicit reply.
// Dispatch is by method name: vendor methods are prefixed (`_x.ai/…`), so no per-agent config is needed.

export type Pending = { id: string; method: string; params: any; resolve: (result: unknown) => void };

type Handler = {
  direct?: "permission" | "question";
  /** What Claude sees in the tool result and the transcript. */
  describe(params: any): string;
  /** Maps Claude's free-text answer to the JSON-RPC result the agent expects. */
  reply(params: any, answer: string): unknown;
  /** Result that declines the request (agent_cancel / agent_close). */
  decline: unknown;
};

const tryJson = (s: string) => { try { return JSON.parse(s); } catch { return undefined; } };
// Grok may send vendor params wrapped as {method, params}.
const unwrap = (p: any) => (p && typeof p === "object" && "method" in p && p.params && typeof p.params === "object" ? p.params : p);

// The generic adapter broadcasts text and accepts arbitrary answer maps. Team reviews one exact question only.
export function teamQuestion(raw: unknown) {
  const questions = unwrap(raw)?.questions;
  if (!Array.isArray(questions) || questions.length !== 1) return;
  const q = questions[0];
  if (typeof q?.question !== "string" || !q.question.trim()) return;
  const visible = (value: unknown) => typeof value === "string" && value.length <= MAX_TEAM_QUESTION && !incomplete(value) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u2800]/u.test(value);
  if (!visible(q.question) || (q.header !== undefined && !visible(q.header)) || (q.options !== undefined && (!Array.isArray(q.options) || q.options.some((o: any) =>
    !visible(o?.label) || (o.description !== undefined && !visible(o.description)))))) return;
  const text = JSON.stringify(q);
  if (text.length > MAX_TEAM_QUESTION || !visible(text)) return;
  const simple = Object.keys(q).length === 1;
  return { text: simple ? q.question as string : text, reply: (answer: string) => ({ outcome: "accepted", answers: { [q.question]: answer } }) };
}

export type AskedQuestion = { question: string; multiSelect?: true; options?: { label: string; description?: string }[] };

// The pane draws each question and choice on its own line; anything it cannot show whole falls back to the text.
export function askedQuestions(raw: unknown, max: number): AskedQuestion[] | undefined {
  const questions = unwrap(raw)?.questions;
  if (!Array.isArray(questions) || !questions.length) return;
  const shown = (value: unknown) => typeof value === "string" && !incomplete(value) ? singleLine(value) || undefined : undefined;
  const result: AskedQuestion[] = [];
  for (const q of questions) {
    const question = shown(q?.question);
    if (!question || (q.multiSelect !== undefined && typeof q.multiSelect !== "boolean")) return;
    if (q.options !== undefined && !Array.isArray(q.options)) return;
    const options: NonNullable<AskedQuestion["options"]> = [];
    for (const o of q.options ?? []) {
      const label = shown(o?.label);
      const description = o?.description === undefined || o.description === "" ? undefined : shown(o.description);
      if (!label || (o.description !== undefined && o.description !== "" && !description)) return;
      options.push({ label, ...(description && { description }) });
    }
    result.push({ question, ...(q.multiSelect && { multiSelect: true as const }), ...(options.length && { options }) });
  }
  return JSON.stringify(result).length <= max ? result : undefined;
}

const permission: Handler = {
  direct: "permission",
  describe: p => permissionReview(p).description,
  reply: (p, answer) => permissionReview(p).reply(answer),
  decline: { outcome: { outcome: "cancelled" } },
};

// Reply shape as Grok 1.0.92 accepts it: outcome accepted|cancelled|skip_interview|chat_about_this.
const grokAsk: Handler = {
  direct: "question",
  describe(raw) {
    const p = unwrap(raw);
    const qs = (p.questions ?? []).map((q: any) => {
      const opts = (q.options ?? []).map((o: any) => o.label + (o.description ? ` (${o.description})` : "")).join(" | ");
      return `- ${q.question}${q.multiSelect ? " [multi-select]" : ""}${opts ? `\n  options: ${opts}` : ""}`;
    });
    return `${qs.join("\n")}\nReply with the answer text (applies to every question), a JSON {"<question>": "<answer>"} map, or cancelled / skip_interview.`;
  },
  reply(raw, answer) {
    const p = unwrap(raw);
    const control = answer.trim();
    if (["cancelled", "skip_interview", "chat_about_this"].includes(control)) return { outcome: control };
    const j = tryJson(answer);
    const answers = j && typeof j === "object" && !Array.isArray(j)
      ? j
      : Object.fromEntries((p.questions ?? []).map((q: any) => [q.question, answer]));
    return { outcome: "accepted", answers };
  },
  decline: { outcome: "cancelled" },
};

function clipped(text: string, max: number) {
  return text.length > max ? text.slice(0, max) + " … [truncated " + (text.length - max) + " chars]" : text;
}

function reviewPlan(raw: unknown) {
  const text = unwrap(raw)?.planContent;
  if (typeof text !== "string" || !text.trim()) return { text: "(missing plan)", complete: false };
  return { text: clipped(redact(text), MAX_PLAN), complete: text.length <= MAX_PLAN && !incomplete(text) };
}

// Grok's exit-plan reply shape; not yet exercised against a real Grok.
const grokExitPlan: Handler = {
  describe(raw) {
    const { text, complete } = reviewPlan(raw);
    return "The agent wants to leave plan mode with this plan:\n" + text + "\n" +
      (complete ? "Reply approved, abandoned, or request_changes: <feedback>." : "Incomplete plan · approval disabled. Reply abandoned or request_changes: <feedback>.");
  },
  reply(raw, answer) {
    const m = answer.trim().match(/^(approved|abandoned|request_changes)\s*:?\s*([\s\S]*)$/);
    if (!m) throw new Error("answer approved, abandoned, or request_changes: <feedback>");
    if (m[1] === "approved" && !reviewPlan(raw).complete) throw new Error("Incomplete plan: approval disabled");
    return { outcome: m[1], ...(m[2] && { feedback: m[2] }) };
  },
  decline: { outcome: "abandoned", feedback: "The coordinator cancelled this turn." },
};

// Unknown requests: shape unverified, so Claude must reply with the exact JSON result.
const unknown: Handler = {
  describe(p) { return `Unrecognised request. Params: ${clipped(redact(JSON.stringify(p) ?? "null"), MAX_PARAMS)}\nReply with the JSON result to send back.`; },
  reply(_p, answer) {
    try { return JSON.parse(answer); } catch (e) {
      throw new Error(`agent_reply must be the JSON result for this request (${(e as Error).message}). The request is still open; reply again.`);
    }
  },
  decline: {},
};

const HANDLERS: Record<string, Handler> = {
  "session/request_permission": permission,
  "_x.ai/ask_user_question": grokAsk,
  "x.ai/ask_user_question": grokAsk,
  "_x.ai/exit_plan_mode": grokExitPlan,
  "x.ai/exit_plan_mode": grokExitPlan,
};

export const handlerFor = (method: string): Handler => Object.hasOwn(HANDLERS, method) ? HANDLERS[method] : unknown;
