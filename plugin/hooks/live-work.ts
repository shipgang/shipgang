const WORDS_MAX = 4000;
const TOOLS_MAX = 4;
const PATH_MAX = 40;
const SEGMENTS = 2;
const PATHS = ["file_path", "notebook_path"];
// The first one given is used, so a call's own description comes before its command.
const WORDS = ["description", "command", "pattern", "query", "url", "skill", "summary", "path"];
type Said = { text: string; at: number };
type Tool = { text: string; on?: true };
export type Work = { asked?: Said; tools: Tool[]; answer?: Said };

/** The server masks credentials, so none goes to it cut in half, and no invite, a key it cannot tell from other words. */
export function outgoing(words: string) {
  const s = words.trim().replace(/\bsg1\.\S+/g, "sg1.…");
  return s.length > WORDS_MAX ? s.slice(0, WORDS_MAX).replace(/\S+$/, "") : s;
}

let work: Work | undefined;
export const workNow = () => work;
export function workOver() { work = undefined; }

function shortPath(path: string, cwd: string) {
  const inside = path.startsWith(cwd + "/") ? path.slice(cwd.length + 1) : path;
  return inside.startsWith("/") || inside.length > PATH_MAX ? "…/" + inside.split("/").filter(Boolean).slice(-SEGMENTS).join("/") : inside;
}

/** What the person is asked while the session waits for the answer; nothing tells when they go on to the next one. */
function firstQuestion(call: Record<string, unknown>) {
  const all = Array.isArray(call.questions) ? call.questions as { question?: unknown }[] : [];
  const first = all[0]?.question;
  return typeof first === "string" && outgoing(first).split("\n")[0] + (all.length > 1 ? ` (and ${all.length - 1} more)` : "");
}

/** One field says what the call is for; the rest it was given, such as a file's text, never leaves the session. */
function toolWords(call: Record<string, unknown>, cwd: string) {
  const tool = String(call.tool);
  const mcp = /^mcp__(?:plugin_[^_]+_)?(.+?)__(.+)$/.exec(tool);
  if (mcp) return mcp[1] + ": " + mcp[2];
  const given = (key: string) => typeof call[key] === "string" && outgoing(call[key]);
  const path = PATHS.map(given).find(Boolean);
  if (path) return tool + " " + shortPath(path, cwd);
  const words = tool === "AskUserQuestion" ? firstQuestion(call) : WORDS.map(given).find(Boolean);
  return words ? tool + ": " + words.split("\n")[0] : tool;
}

// A long call still under way stays, however many short ones come after it.
function add(tools: Tool[], tool: Tool) {
  if (tools.length < TOOLS_MAX) return [...tools, tool];
  const out = tools.find(t => !t.on) ?? tools[0];
  return [...tools.filter(t => t !== out), tool];
}

export function workAsked(text: string, at: number) {
  work = { tools: [], ...work, asked: { text: outgoing(text), at } };
}

export function workBegan() {
  // Until the next answer the one before is still its last.
  work = { ...(work?.asked && { asked: work.asked }), ...(work?.answer && { answer: work.answer }), tools: [] };
}

/** What ends the call again. */
export function workCalled(call: Record<string, unknown>, cwd: string) {
  const tool: Tool = { text: toolWords(call, cwd), on: true };
  work = { ...work, tools: add(work?.tools ?? [], tool) };
  return () => {
    if (work) work = { ...work, tools: work.tools.map(t => t === tool ? { text: t.text } : t) };
  };
}

export function workAnswered(answer: string | undefined, at: number) {
  if (!work) return;
  // The board draws no Markdown.
  const text = answer && outgoing(answer.replace(/^#+ |\*\*|`/gm, ""));
  work = { ...work, tools: text ? [] : work.tools.map(t => ({ text: t.text })), ...(text && { answer: { text, at } }) };
}
