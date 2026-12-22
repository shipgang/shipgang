// Fake ACP agent over ndjson stdio for offline Session tests.
// FAKE_MODE: normal (default) | hang-new | resume-fail | two-perms | crash | yolo | slow | slow-text | report | set-mode-fail | config-mode | config-stuck
// Extra modes: commands | question | excerpt | reject-only
// Grok-like: sends _x.ai turn_completed (usage) and prompt_complete before the prompt reply.
import { linkSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const mode = process.env.FAKE_MODE ?? "normal";
const sessionId = process.env.FAKE_ID ?? (process.env.FAKE_UNIQUE_ID ? "fixture-" + process.pid : "fake-session-0001-abcd1234");
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const update = (sessionId, u) => out({ method: "session/update", params: { sessionId, update: u } });
let nextId = 1000;
const waiting = new Map();
const ask = (method, params) => new Promise((res) => { const id = ++nextId; waiting.set(id, res); out({ id, method, params }); });
let cancelled = false;
let worker;
const modes = [];
const access = (id = sessionId, yolo = true) => out({ method: "_x.ai/sessions/changed", params: {
  upserted: [{ sessionId: id, yolo, title: "TOKEN=private123" }], removed: [],
} });
const modeOption = (currentValue) => ({ id: "mode", category: "mode", type: "select", currentValue, options: [{ value: "default" }, { value: "full" }, ...(mode === "config-specialist" ? [{ value: "read-only" }] : [])] });

const offered = currentValue => [{ id: "model", category: "model", name: "Model", type: "select", currentValue,
  options: ["basic", "deep"].map(value => ({ name: value, value })) }, modeOption("default")];

createInterface({ input: process.stdin }).on("line", async (l) => {
  const m = JSON.parse(l);
  if (!m.method && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); return; }
  if (m.method === "initialize" && mode === "hang-init") return;
  if (m.method === "initialize") return out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } }, _meta: { agentVersion: "fake-1" } } });
  if (m.method === "session/new") {
    if (mode === "hang-new") return;
    if (mode === "grok-access") {
      const meta = m.params._meta;
      if (meta?.yoloMode || process.env.FAKE_OVERRIDE) access();
      modes.push(process.env.GROK_SANDBOX + ":" + (meta?.autoMode ? "auto" : meta?.yoloMode ? "always-approve" : "unknown"));
    }
    if (mode === "sandbox-failure") {
      process.stderr.write("socket deny resolution ");
      await sleep(40);
      process.stderr.write("failed: private-canary\n");
      await sleep(40);
      return out({ id: m.id, error: { code: -32602, message: "private-canary" } });
    }
    if (mode === "spoof-cwd") {
      console.error("fixture-local-path-canary");
      return out({ id: m.id, error: { code: -32602, message: "cwd not available: private-canary" } });
    }
    if (mode.startsWith("tools-")) {
      const { connectWorker } = await import("./fake-worker.mjs");
      worker = await connectWorker(m.params.mcpServers, mode);
    }
    if (mode === "verify-profile" && process.env.FIXTURE_PROFILE !== "read-only") {
      return out({ id: m.id, error: { code: -32602, message: "missing sandbox profile" } });
    }
    if (mode === "startup-yolo") { access(); access(sessionId, false); }
    if (mode === "foreign-yolo") access("different-session");
    if (mode === "config-select") return out({ id: m.id, result: { sessionId, configOptions: offered("basic") } });
    const configOptions = mode.startsWith("config-") ? [modeOption("default")] : undefined;
    if (mode === "commands") update(sessionId, {
      sessionUpdate: "available_commands_update",
      availableCommands: ["compact", "compact", "bad name", "sk-abcdefghijklmnopqrstuv", "x".repeat(100)].map(name => ({ name, description: "unused" })),
    });
    return out({ id: m.id, result: { sessionId, ...(configOptions && { configOptions }) } });
  }
  if (m.method === "session/set_config_option") {
    if (mode === "config-select") return out({ id: m.id, result: { configOptions: offered(m.params.value) } });
    modes.push(`config:${m.params.configId}=${m.params.value}`);
    return out({ id: m.id, result: { configOptions: [modeOption(mode === "config-stuck" ? "default" : m.params.value)] } });
  }
  if (m.method === "session/resume") {
    if (mode === "hang-resume") return;
    if (mode === "resume-fail") return out({ id: m.id, error: { code: -32002, message: "session not found" } });
    if (mode === "slow-resume") await sleep(300);
    if (mode === "resume-yolo") access();
    return out({ id: m.id, result: {} });
  }
  if (m.method === "session/cancel") { cancelled = true; return; }
  if (m.method === "session/set_mode") {
    if (mode === "idle-request") {
      // Receiving set_mode proves ShipGang processed session/new and knows the session ID.
      out({ id: m.id, result: {} });
      await ask("session/request_permission", { sessionId, toolCall: { toolCallId: "idle", title: "private fixture action" },
        options: [{ optionId: "r", kind: "reject_once", name: "Reject" }] });
      return;
    }
    if (mode === "set-mode-fail") return out({ id: m.id, error: { code: -32602, message: "unknown mode" } });
    modes.push(m.params.modeId);
    return out({ id: m.id, result: {} });
  }
  if (m.method === "session/prompt") {
    const sid = m.params.sessionId;
    if (mode === "no-stop") return;
    if (mode === "bad-stop") return out({ id: m.id, result: {} });
    if (mode === "secret-error") return out({ id: m.id, error: { code: -32603, message: "failed request\nTOKEN=private123\u202e" } });
    if (mode === "prompt-error") return out({ id: m.id, error: { code: -32603, message: "failed request" } });
    const promptId = m.params._meta?.promptId;
    cancelled = false;
    const say = text => update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
    if (worker) {
      await worker(m.params.prompt[0].text, () => ask("_x.ai/ask_user_question", { sessionId: sid, questions: [{ question: "Read mail?" }] }));
      return out({ id: m.id, result: { stopReason: "end_turn" } });
    }
    if (mode === "commands" || mode === "tools-offline") {
      say(m.params.prompt[0].text);
      update(sid, { sessionUpdate: "available_commands_update", availableCommands: [{ name: "help", description: "Other" }] });
      update("different-session", { sessionUpdate: "available_commands_update", availableCommands: [{ name: "wrong", description: "Other" }] });
      return out({ id: m.id, result: { stopReason: "end_turn" } });
    }
    if (mode === "excerpt") {
      update(sid, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "private thought" } });
      say("prefix\u001b\u202e XAI_API");
      say("_KEY=secret1234567\n" + "x".repeat(5000) + " suffix");
      return out({ id: m.id, result: { stopReason: "end_turn" } });
    }
    if (mode === "survivor") {
      // Simulate an external side effect after losing the parent transport.
      process.stdin.once("end", () => setTimeout(() => {
        const marker = process.env.FAKE_MARKER;
        // A reader observing the marker must never see the gap between create and write.
        writeFileSync(marker + ".part", promptId, { flag: "wx" });
        linkSync(marker + ".part", marker);
      }, 600));
      await ask("_x.ai/ask_user_question", { sessionId: sid, questions: [{ question: "Wait?" }] });
      return;
    }
    if (mode === "question" || mode === "team-question") {
      say("I need your preference before continuing.");
      const question = mode === "question" ? "Colour? TOKEN=abcdefghi" : "Colour?";
      const answer = await ask("_x.ai/ask_user_question", { sessionId: sid, questions: [{ question }] });
      say("choice: " + answer.result?.answers?.[question]);
      return out({ id: m.id, result: { stopReason: "end_turn" } });
    }
    if (mode === "reject-only" || mode === "masked-permission") {
      const answer = await ask("session/request_permission", {
        sessionId: sid, toolCall: { toolCallId: "t1", title: "write", rawInput: { CommandLine: "TOKEN=abcdefghi", BypassSandbox: true } },
        options: [mode === "reject-only" ? { optionId: "forever", kind: "allow_always", name: "Always" }
          : { optionId: "a", kind: "allow_once", name: "Allow" }, { optionId: "r", kind: "reject_once", name: "Reject" }],
      });
      say("selected: " + answer.result?.outcome?.optionId);
      return out({ id: m.id, result: { stopReason: "end_turn" } });
    }
    if (mode === "report" || mode === "grok-access" || mode.startsWith("config-")) {
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `modes=${modes.join(",")} argv=${process.argv.slice(3).join(" ")}` } });
      return out({ id: m.id, result: { stopReason: "end_turn" } });
    }
    if (mode === "crash") { update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "starting" } }); await sleep(50); process.exit(1); }
    if (mode === "yolo") { access(); access(sessionId, false); }
    if (mode === "drift") {
      for (const currentModeId of ["TOKEN=private123", "pinned"]) update(sid, { sessionUpdate: "current_mode_update", currentModeId });
    }
    if (mode === "two-perms") {
      const opts = [{ optionId: "a", kind: "allow_once", name: "Allow" }, { optionId: "r", kind: "reject_once", name: "Reject" }];
      const answers = await Promise.all([
        ask("session/request_permission", { sessionId: sid, toolCall: { toolCallId: "t1", title: "write A", rawInput: { path: "A", text: "a" } }, options: opts }),
        ask("session/request_permission", { sessionId: sid, toolCall: { toolCallId: "t2", title: "write B", rawInput: { path: "B", text: "b" } }, options: opts }),
      ]);
      update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `answers ${answers.map((a) => a.result?.outcome?.optionId).join(",")}` } });
    }
    if (mode === "slow" || mode === "slow-text") {
      if (mode === "slow-text") say("Working\n");
      update(sid, { sessionUpdate: "tool_call", toolCallId: "s1", title: "run", kind: "execute", status: "pending", rawInput: { command: "sleep 99" } });
      for (let i = 0; i < 100 && !cancelled; i++) await sleep(20);
      return out({ id: m.id, result: { stopReason: cancelled ? "cancelled" : "end_turn" } });
    }
    update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hel" } });
    update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "lo\n" } });
    update(sid, { sessionUpdate: "tool_call", toolCallId: "c1", title: "run_terminal_command", kind: "execute", status: "pending", rawInput: { command: "npm test" } });
    update(sid, { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "in_progress", content: [{ type: "content", content: { type: "text", text: "line1\n" } }] });
    update(sid, { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "in_progress", content: [{ type: "content", content: { type: "text", text: "line1\nline2\n" } }] });
    update(sid, { sessionUpdate: "tool_call_update", toolCallId: "c1", title: "Execute `npm test`", status: "completed", content: [{ type: "content", content: { type: "text", text: "line1\nline2\nok\n" } }] });
    update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } });
    await sleep(20);
    const usage = { inputTokens: 111, outputTokens: 22 };
    out({ method: "_x.ai/session_notification", params: { sessionId: sid, update: { sessionUpdate: "turn_completed", prompt_id: promptId, stop_reason: "end_turn", usage } } });
    out({ method: "_x.ai/session/prompt_complete", params: { sessionId: sid, promptId, stopReason: "end_turn", agentResult: null } });
    await sleep(300); // the real reply (with usage) arrives after ShipGang has already settled the turn
    return out({ id: m.id, result: { stopReason: "end_turn", _meta: { usage } } });
  }
  if (m.id !== undefined) out({ id: m.id, result: {} });
});
