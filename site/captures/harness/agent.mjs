// Scripted ACP agent for product captures: sample work in an invented project, no model, no network.
// argv[2] picks the script (permission | question | running | done | story); argv[3] names the CLI it stands in for.
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { crew, gate } from "./story.mjs";

const script = process.argv[2] ?? "done";
const cli = process.argv[3] ?? "";
// CLIs that ShipGang launches in a pinned mode offer it as a mode select option, as codex-acp does.
const MODES = { codex: ["read-only", "auto", "agent-full-access"], agy: ["default", "auto"], muse: ["default", "allowAll"] };
const modeOption = currentValue => ({ id: "mode", category: "mode", name: "Mode", type: "select", currentValue, options: MODES[cli].map(value => ({ value, name: value })) });
const sessionId = randomUUID();
const out = message => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const update = u => out({ method: "session/update", params: { sessionId, update: u } });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const say = async (text, pause = 120) => {
  for (const part of text.match(/.{1,24}/gs) ?? []) {
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: part } });
    await sleep(pause / 4);
  }
};
const tool = (toolCallId, title, kind, extra = {}) => update({ sessionUpdate: "tool_call", toolCallId, title, kind, status: "pending", ...extra });
const done = (toolCallId, extra = {}) => update({ sessionUpdate: "tool_call_update", toolCallId, status: "completed", ...extra });
const text = value => [{ type: "content", content: { type: "text", text: value } }];
const diff = (path, oldText, newText) => [{ type: "diff", path, oldText, newText }];
let pending = 1000;
const waiting = new Map();
const ask = (method, params) => new Promise(resolve => { const id = ++pending; waiting.set(id, resolve); out({ id, method, params }); });
let cancelled = false;

const scripts = {
  // OpenCode's own policy lets it edit but asks before shell commands.
  async permission(cwd) {
    await say("The expiry field accepts 13 as a month. Fixing the bound in the validator.\n");
    const edit = diff(cwd + "/src/card-form.ts", "  return month >= 1 && month <= 13;\n", "  return month >= 1 && month <= 12;\n");
    tool("e1", "Edit src/card-form.ts", "edit", { content: edit, locations: [{ path: cwd + "/src/card-form.ts" }] });
    await sleep(300);
    done("e1", { content: edit });
    await say("Now checking it with the card form tests.\n");
    const command = "npm test -- card-form";
    tool("t1", command, "execute", { rawInput: { command } });
    const answer = await ask("session/request_permission", {
      sessionId,
      toolCall: { toolCallId: "t1", title: command, kind: "execute", rawInput: { command } },
      options: [{ optionId: "allow", kind: "allow_once", name: "Allow once" }, { optionId: "reject", kind: "reject_once", name: "Reject" }],
    });
    const allowed = answer.result?.outcome?.optionId === "allow";
    if (allowed) done("t1", { content: text("✓ card-form (3 tests)\n") });
    await say(allowed ? "Tests pass. The month check now stops at 12.\n" : "Skipped the tests.\n");
  },
  async question() {
    await say("I found two places that show the declined-card message. Before I rewrite it, one choice.\n");
    tool("g1", "Search for declined-card copy", "search");
    await sleep(300);
    done("g1", { content: text("src/messages.ts:14\nsrc/checkout/summary.tsx:88\n") });
    const answer = await ask("_x.ai/ask_user_question", { sessionId, questions: [{
      question: "Which tone should the declined-card message use?",
      options: [{ label: "Plain", description: "Your card was declined." }, { label: "Helpful", description: "Try another card or contact your bank." }],
    }] });
    await say(`Using: ${JSON.stringify(answer.result?.answers ?? {})}\n`);
  },
  async running() {
    await say("Adding retries with backoff to the payment client, then running its tests.\n");
    tool("e1", "Edit src/payment-client.ts", "edit", { content: diff("src/payment-client.ts", "const response = await fetch(url, init);\n", "const response = await withRetry(() => fetch(url, init), { attempts: 3 });\n") });
    await sleep(300);
    done("e1");
    tool("t1", "Run npm test -- payment-client", "execute", { rawInput: { command: "npm test -- payment-client" } });
    const lines = ["> checkout@1.4.0 test", "> vitest run payment-client", "", " ✓ retries a 503 twice, then succeeds", " ✓ gives up after three attempts"];
    let shown = "";
    for (const line of lines) {
      shown += line + "\n";
      update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "in_progress", content: text(shown) });
      await sleep(400);
    }
    while (!cancelled) await sleep(500);
  },
  async done(cwd) {
    await say("Adding the release note for the card form fix.\n");
    tool("r1", "Read CHANGELOG.md", "read", { locations: [{ path: cwd + "/CHANGELOG.md" }] });
    await sleep(200);
    done("r1", { content: text("# Changelog\n\n## 1.4.0\n- Saved cards on the payment step.\n") });
    const edit = diff(cwd + "/CHANGELOG.md", "# Changelog\n\n## 1.4.0\n", "# Changelog\n\n## 1.4.1\n- The expiry month now stops at 12.\n\n## 1.4.0\n");
    tool("e1", "Edit CHANGELOG.md", "edit", { content: edit, locations: [{ path: cwd + "/CHANGELOG.md" }] });
    await sleep(200);
    done("e1", { content: edit });
    await say("Added a 1.4.1 entry above 1.4.0. No other files changed.\n");
  },
  // The demo story: this CLI's steps from story.mjs, held at each gate until the harness has its frame.
  async story() {
    let tools = 0, gates = 0;
    for (const [kind, a, b] of crew.find(c => c.agent === cli).steps) {
      if (kind === "say") await say(a);
      if (kind === "tool") tool("s" + ++tools, a, b);
      if (kind === "done") done("s" + tools);
      if (kind === "gate") await gate(cli + "-" + ++gates);
    }
  },
};

let cwd = "";
createInterface({ input: process.stdin }).on("line", async line => {
  const m = JSON.parse(line);
  if (!m.method && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); return; }
  if (m.method === "initialize") return out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } } } });
  if (m.method === "session/new") {
    cwd = m.params.cwd;
    return out({ id: m.id, result: { sessionId, ...(MODES[cli] && { configOptions: [modeOption(MODES[cli][0])] }) } });
  }
  if (m.method === "session/set_config_option") return out({ id: m.id, result: { configOptions: [modeOption(m.params.value)] } });
  if (m.method === "session/cancel") { cancelled = true; return; }
  if (m.method === "session/prompt") {
    cancelled = false;
    await (scripts[script] ?? scripts.done)(cwd);
    return out({ id: m.id, result: { stopReason: cancelled ? "cancelled" : "end_turn", _meta: { usage: { inputTokens: 1840, outputTokens: 212 } } } });
  }
  if (m.id !== undefined) out({ id: m.id, result: {} });
});
