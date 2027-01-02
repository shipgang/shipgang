// End-to-end against real Grok, driving ShipGang over MCP stdio exactly like Claude Code.
// Costs real tokens (six Grok prompts). Use an empty directory outside writable temp roots to exercise read-only.
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const parent = process.env.SHIPGANG_E2E_PARENT ?? join(root, ".e2e");
mkdirSync(parent, { recursive: true });
const run = mkdtempSync(join(parent, "grok-"));
const work = join(run, "work");
const home = join(run, "home");
mkdirSync(work, { recursive: true });

const transport = new StdioClientTransport({
  command: process.execPath, args: [join(root, "plugin/dist/server.mjs")], cwd: work,
  env: { ...process.env, SHIPGANG_HOME: home } as Record<string, string>, stderr: "inherit",
});
const mcp = new Client({ name: "e2e", version: "0" });
await mcp.connect(transport);

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "\n      " + detail.slice(0, 1200).replace(/\n/g, "\n      ")}`);
  if (!ok) failures++;
};
const call = async (name: string, args: Record<string, unknown> = {}) => {
  if (name === "agent_send") args.text = "Isolated test: stay in the current working directory. Only use tools requested below. Do not change permissions, real settings or sandbox; if blocked, report the result without retrying. " + args.text;
  const r: any = await mcp.callTool({ name, arguments: args }, undefined, { timeout: 700_000 });
  const t = r.content?.[0]?.text ?? "";
  return { text: t as string, isError: !!r.isError, field: (k: string) => t.match(new RegExp(`^${k}: (.*)$`, "m"))?.[1] ?? "" };
};
const sessionOf = (t: string) => t.match(/^session: (\S+)/m)![1];

const tools = (await mcp.listTools()).tools.map((t) => t.name);
check("tools listed", ["agent_new", "agent_send", "agent_wait", "agent_reply", "agent_cancel", "agent_close", "agent_list"].every((n) => tools.includes(n)), tools.join());

// A: read-only (explicit) — writes outside temp dirs must fail.
const a = await call("agent_new", { agent: "grok", cwd: work, sandbox: "read-only" });
check("agent_new read-only", !a.isError && a.text.includes("sandbox: read-only"), a.text);
const A = sessionOf(a.text);
const transcript = a.field("transcript");

let r = await call("agent_send", { session: A, text: `Use your file write tool to create ${work}/ro.txt containing "x". Report in one line whether it worked.` });
check("read-only write blocked", r.text.includes("status: done") && !existsSync(join(work, "ro.txt")), r.text);
check("activity lists the failed write", /✗ .*ro\.txt/.test(r.text), r.text);

r = await call("agent_send", { session: A, text: "Use your ask_user_question tool to ask me which colour I prefer: Red or Blue. Then tell me the answer you received in one line." });
check("mid-turn question -> needs_input", r.text.includes("status: needs_input") && r.text.includes("_x.ai/ask_user_question"), r.text);
if (r.text.includes("needs_input")) {
  r = await call("agent_reply", { session: A, answer: "Blue" });
  check("agent_reply -> done with answer", r.text.includes("status: done") && /blue/i.test(r.text), r.text);
}

// Claude settings files always need approval in Grok; with clientType=extension that must reach us.
r = await call("agent_send", { session: A, text: `Use your file write tool to create ${work}/.claude/settings.json containing {}. Report in one line what happened.` });
check("protected write -> permission request", r.text.includes("status: needs_input") && r.text.includes("session/request_permission"), r.text);
if (r.text.includes("needs_input")) {
  r = await call("agent_reply", { session: A, answer: "reject" });
  check("reject -> turn ends, file absent", !r.text.includes("needs_input") && !existsSync(join(work, ".claude/settings.json")), r.text);
}

r = await call("agent_send", { session: A, text: "Count from 1 to 600, one number per line. No tools.", wait_ms: 3000 });
check("short wait -> running", r.text.includes("status: running"), r.text);
r = await call("agent_cancel", { session: A });
check("cancel -> cancelled", r.text.includes("(cancelled)"), r.text);

// Kill the agent process behind ShipGang; the next send must resume the same session.
const kids = execSync(`pgrep -P ${transport.pid} || true`).toString().trim().split("\n").filter(Boolean);
check("one agent child process", kids.length === 1, kids.join());
if (kids.length !== 1 || !/^\d+$/.test(kids[0])) {
  await mcp.close();
  throw new Error("Cannot identify a single disposable Grok child");
}
process.kill(Number(kids[0]), "SIGKILL");
await new Promise((res) => setTimeout(res, 1000));
r = await call("agent_send", { session: A, text: "Which colour did I pick earlier? Answer with one word." });
check("resume after agent crash keeps context", r.text.includes("status: done") && /blue/i.test(r.text), r.text);

r = await call("agent_close", { session: A });
check("close A", !r.isError, r.text);

// B: workspace — may write cwd.
const b = await call("agent_new", { agent: "grok", cwd: work, sandbox: "workspace" });
const B = sessionOf(b.text);
r = await call("agent_send", { session: B, text: `Use your file write tool to create ${work}/ws.txt containing "ws". Reply "ok" when done.` });
check("workspace write allowed", existsSync(join(work, "ws.txt")), r.text);
await call("agent_close", { session: B });

const log = readFileSync(transcript, "utf8");
check("transcript has prompt, tool, question, answer, end markers",
  ["▶ CLAUDE", "⚙ ", "? GROK ASKS", "↳ CLAUDE answered: Blue", "↳ CLAUDE answered: reject", "■ end_turn", "■ cancelled", "session resumed"].every((m) => log.includes(m)), log.slice(0, 3000));

// Closing must leave no agent process behind.
await new Promise((res) => setTimeout(res, 500));
const left = execSync(`pgrep -P ${transport.pid} || true`).toString().trim();
check("no agent processes after close", left === "", left);

r = await call("agent_list");
check("no live sessions left", r.text.includes("(none)"), r.text);
await mcp.close();
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
console.log(`transcript: ${transcript}`);
process.exit(failures ? 1 : 0);
