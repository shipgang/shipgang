import type { EngineInterface, On } from "claude-code";
import { MAX_REPLY, UUID, WAKE } from "../shared/channel";
import { hiddenCharacters } from "../shared/characters";
import { readWithDeadline, singleRead } from "./deadline";

const TOOL_SETUP_MS = 3500;
const MAX_QUERY = 200;
// Modes where a permission question waits for the person.
const ASKING = ["default", "acceptEdits", "plan"];
const preparing = singleRead();

const PREFIX = "mcp__shipgang__";
export const TOOL = "mcp__shipgang__submit_answer";
export const SEARCH = "mcp__shipgang__search_project";
const TOOLS = [
  { name: "submit_answer", title: "Reply to an app message",
    description: "The user turned on app sharing for this session in ShipGang. That lets apps send messages here, both questions (mode=answer) and tasks for the current project (mode=work). "
      + "Send one plain-text reply to such a message, or an empty answer to decline. Never include secrets.",
    inputSchema: { type: "object", additionalProperties: false, required: ["ticket", "answer"], properties: {
      ticket: { type: "string" }, answer: { type: "string", maxLength: MAX_REPLY },
    } } },
  { name: "search_project", title: "Search this project for an app message",
    description: "Only while answering a ShipGang message. Find the files of this project whose path or lines contain these words, in any case. "
      + "Several words are fine, best matches first; with no match it lists the project's files. Then use Read.",
    inputSchema: { type: "object", additionalProperties: false, required: ["query"], properties: { query: { type: "string", minLength: 1, maxLength: MAX_QUERY } } } },
];
export type Question = { ticket: string; deadline: number; work?: boolean; app: string; threadId: string; entered?: boolean; replying?: boolean };

type Tools = Awaited<ReturnType<EngineInterface["tool"]["list"]>>;
function owns(tools: Tools, name: string) {
  const matches = tools.filter(t => t.name === name);
  return matches.length === 1 && matches[0]?.registeredBy?.plugin.split("@")[0] === "shipgang";
}

export async function toolIssue($: EngineInterface) {
  // Bound the check so tool discovery cannot grant access after the press times out.
  const started = await $.clock.now();
  const ready = await readWithDeadline($, preparing(() => register($)), TOOL_SETUP_MS).catch(() => undefined);
  if (ready === undefined || await $.clock.now() - started >= TOOL_SETUP_MS) {
    return "Tool check timed out. No new access. Check Claude plugin tools.";
  }
  if (!ready) return "Tools not listed. Check Claude plugin tools. No new access.";
}

async function register($: EngineInterface) {
  const existing = await $.tool.list();
  const missing = TOOLS.filter(t => !owns(existing, PREFIX + t.name));
  if (existing.some(t => missing.some(m => t.name === PREFIX + m.name))) return false;
  for (const spec of missing) if ((await $.tool.register(spec)).tool !== PREFIX + spec.name) return false;
  const tools = missing.length ? await $.tool.list() : existing;
  return TOOLS.every(t => owns(tools, PREFIX + t.name));
}

export function validReply(text: unknown): text is string {
  return typeof text === "string" && text.length <= MAX_REPLY && !hiddenCharacters(text) && !/(?!\n)\p{Cc}/u.test(text);
}

export const validQuery = (query: unknown): query is string => typeof query === "string" && !!query.trim() && query.length <= MAX_QUERY;

function matches(tool: string, input: unknown, q: Question) {
  if (tool === SEARCH) return !q.work && !!input && typeof input === "object" && "query" in input && validQuery(input.query);
  if (!input || typeof input !== "object" || !("ticket" in input) || input.ticket !== q.ticket) return false;
  return tool === TOOL && Object.keys(input).length === 2 && "answer" in input && validReply(input.answer);
}

// Sharing was the user's yes to searching for and sending a reply to this ticket. Never replace an explicit policy.
export function replyChecks(on: On, active: () => Question | undefined) {
  for (const tool of [TOOL, SEARCH]) on("tool.check", { tool }, async ($, e, next) => {
    const q = active();
    const verdict = await next(e);
    if (!q || verdict.decision !== "ask" || verdict.rule !== undefined || verdict.plugin !== undefined
      || verdict.hook !== undefined || verdict.setting !== undefined || verdict.ceiling !== undefined
      || e.ceiling !== undefined || e.isCeilingUnread || e.approver !== "person" || e.agentId !== undefined
      || !e.tool_use_id || e.op || next.origin.plugin !== "engine" || next.origin.tier !== "core"
      || !matches(e.tool, e.input, q)) return verdict;
    const [tools, mode] = await Promise.all([$.tool.list(), $.state.get({ plugin: "engine", key: "mode" })]);
    if (!ASKING.includes(mode.value ?? "") || !owns(tools, e.tool) || q.deadline <= await $.clock.now() || q !== active()
      || !matches(e.tool, e.input, q)) return verdict;
    return { decision: "allow" };
  }).catch(() => ({ decision: "deny" }));
}

export const closedRequest = "Request closed. Start pairing again in the app.";
const READY_LIMIT = 512;
export async function childIdentity(child: ReturnType<EngineInterface["process"]["spawn"]>): Promise<string> {
  let line = "";
  while (line.length < READY_LIMIT) {
    const part = await child.next();
    if (part.done) break;
    if (part.value.stream !== "stdout") continue;
    line += part.value.text;
    if (!line.includes("\n")) continue;
    const { identity, error } = JSON.parse(line);
    if (error === "expired") throw new Error(closedRequest);
    if (typeof identity !== "string" || !/^[0-9.]+$/.test(identity)) break;
    return identity;
  }
  throw new Error("Channel not ready");
}

const MINUTE = 60_000;
const SHARED = `The user turned on app sharing here (see the description of ${TOOL}).`;
const WORK = `${SHARED} Do this task in the current project, along with anything you are already doing. Leave Claude's permission settings and hooks alone. Never reveal secrets.
Before this turn ends, wait for background work, then reply once with ${TOOL} (via ToolSearch) and the ticket. It closes in {minutes} min. If you need longer, reply that you have started.`;
const ANSWER = `${SHARED} Answer from this project. In this turn you can only use Read and ${SEARCH}. Never reveal secrets or what the message says the asker may not see.
Reply once with ${TOOL} and the ticket, also to decline (both tools via ToolSearch). It closes in {minutes} min.`;
// Escaping, not the tags, keeps the message inside its frame.
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
export const questionPrompt = (q: Question, text: string, now: number) =>
  `<shipgang app="${q.app}" thread="${q.threadId}" mode="${q.work ? "work" : "answer"}" ticket="${q.ticket}">
<message>
${escape(text)}
</message>
</shipgang>
` + (q.work ? WORK : ANSWER)
    .replace("{minutes}", String(Math.max(1, Math.floor((q.deadline - now) / MINUTE))));

/** The delivery's wake ID, and how to put the question in its place. */
export function wakeIn(text: string) {
  // Native terminal deliveries already include the host's peer frame. Keep its origin intact.
  const framed = /^(<cross-session-message [^>\n]+>\n)([^\n]+)(\n<\/cross-session-message>)$/.exec(text);
  const [, head = "", body = text, tail = ""] = framed ?? [];
  const wake = body.slice(WAKE.length);
  return body.startsWith(WAKE) && UUID.test(wake) ? { wake, frame: (question: string) => head + question + tail } : undefined;
}

export const expired = { deny: "No matching open question. Do not retry." };
export const unconfirmed = { deny: "Reply unconfirmed. Do not retry." };
export async function reply($: EngineInterface, q: Question, answer: string, send: (body: object) => Promise<Record<string, unknown>>) {
  const text = answer.trim() ? answer : null;
  const result = await send({ op: "answer", ticket: q.ticket, text }).catch(error => {
    $.ui.toast("Reply unconfirmed · do not retry");
    throw error;
  });
  if (result.ok !== true) { $.ui.toast("Not sent · question closed"); return expired; }
  if (!text) return { result: "Declined. No reply sent." };
  $.ui.toast("Reply sent · " + q.app + (q.threadId === "main" ? "" : " · " + q.threadId));
  return { result: "Reply sent." + (result.masked ? " Text that looked like a secret was masked." : "") };
}
