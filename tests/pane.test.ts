import { expect, mock, test } from "claude-code/testing";
import type { On } from "claude-code";
import type { AgentRow } from "../types";
import { paneAt } from "./dock-rows";
import { buttonKeys } from "../hooks/form-focus";

const pane = paneAt(46, 26);
const band = {
  plugin: "shipgang", component: "AbovePrompt", surface: "terminal",
  props: { isWorking: true, hasSurvey: false, isCollapsed: false, maxRows: 5, bodyColumns: 80, scroll: { offset: 0, bodyRows: 5 }, view: {} },
} as const;
const command = { command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } } as const;
const busy: AgentRow = { instance: "test", revision: "test:1", id: "one-12345678", agent: "codex", cwd: "/repo/demo", sandbox: "none", transcript: "/log/one",
  status: "running", label: "Check retry logic", seconds: 75, current: "→ npm test", recent: ["✓ Read package.json", "× Missing file"] };
const asking: AgentRow = { ...busy, agent: "grok", label: "Review docs", status: "needs_input", id: "two-87654321", current: "Permission: edit" };

const intent = "11111111-1111-4111-8111-111111111111";
function allowIntent(on: On) {
  const helper = { exitCode: 0, node: "24.0.0" };
  on("process.run", (_, e) => {
    const output = { stderr: "private data", isStdoutTruncated: false, isStderrTruncated: false };
    if (e.argv[1] === "-p") return { value: { ...output, exitCode: 0, stdout: helper.node + "\n" } };
    expect(e.argv[1]).toContain("/dist/intent.mjs");
    expect(JSON.parse(e.init?.stdin ?? "{}").message).toBeDefined();
    return { value: { ...output, exitCode: helper.exitCode, stdout: helper.exitCode ? "" : intent } };
  });
  return helper;
}

function setup(on: On) {
  const helper = allowIntent(on);
  const clock = mock.clock(on);
  const state = { open: false, calls: 0, rows: [busy, asking], copied: "", toasts: [] as string[], offline: false, old: false as boolean | "manager", configIssue: "" };
  on("ui.panes", () => ({ value: state.open ? [{ id: pane.requestId, title: "ACP agents", isFocused: true, isShown: true, isPlaced: true }] : [] }));
  on("ui.open", () => { state.open = true; return { value: { isPlaced: true } }; });
  on("ui.copy", (_, e) => { state.copied = e.text; return { value: { isCopied: true } }; });
  on("ui.toast", (_, e) => { state.toasts.push(e.text); return { value: undefined }; });
  on("mcp.call", { tool: "agent_list" }, (_, e) => {
    expect(e.tool).toBe("agent_list");
    expect(e.server).toBe("plugin:shipgang:shipgang");
    state.calls++;
    return { value: { content: [], structuredContent: { sessions: state.rows, ...(state.old !== true && { panelProtocol: "intent-v1" }), ...(!state.old && { manager: { protocol: "manager-v1", server: "server", catalog: [], history: [], ...(state.configIssue && { configIssue: state.configIssue }) } }) }, isError: state.offline } };
  });
  return { clock, state, helper };
}


test("inline hides metadata, stale data clears on error and recovers", async ($, on) => {
  const { state, clock } = setup(on);
  await $.command.run(command);
  const ui = await $.ui.mount({ ...pane, props: { ...pane.props, placement: "inline", bodyColumns: 32 } });
  expect(await ui.find({ type: "Text", text: /12345678/ })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Needs input/ })).toBeDefined();
  state.offline = true;
  await clock.advance(2000);
  expect(await ui.find({ type: "Text", text: /ShipGang unavailable/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /Needs input/ })).toBeUndefined();
  state.offline = false;
  state.old = true;
  await clock.advance(2000);
  expect(await ui.find({ type: "Text", text: /Older ShipGang/ })).toBeDefined();
  state.old = "manager";
  await clock.advance(2000);
  expect(await ui.find({ type: "Text", text: /Older ShipGang/ })).toBeDefined();
  state.old = false;
  state.rows = [];
  await clock.advance(2000);
  expect(await ui.find({ key: "row:" + asking.id })).toBeUndefined();
  expect(await ui.find({ key: "all" })).toBeUndefined();
  state.open = false;
  await clock.advance(8000);
  expect(state.calls).toBe(6);
  await ui.unmount();
});

test("a closed pane survives an MCP outage and reports a late pane response", async ($, on) => {
  const { state, clock } = setup(on);
  state.rows = [{ ...busy, origin: "user" }];
  await $.command.run(command);
  state.open = false;
  state.offline = true;
  await clock.advance(2000);
  state.offline = false;
  state.rows = [{ ...asking, origin: "user" }];
  await clock.advance(4000);
  const ui = await $.ui.mount(band);
  expect(await ui.find({ type: "Text", text: /grok needs input/ })).toBeDefined();
  state.rows = [{ ...asking, origin: "user", status: "done", stop: "end_turn" }];
  await clock.advance(6000);
  expect(state.toasts).toHaveLength(1);
  expect(state.toasts[0]).toContain("Done");
  expect(state.calls).toBe(4);
  await ui.unmount();
});

test("a stalled list cannot lock refresh or replace a later snapshot", async ($, on) => {
  const clock = mock.clock(on);
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  let started!: () => void;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { started = resolve; });
  const stall = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  on("mcp.call", { tool: "agent_list" }, async () => {
    const first = calls++ === 0;
    if (first) { started(); await stall; }
    return { value: { content: [], structuredContent: { panelProtocol: "intent-v1", sessions: [first ? asking : busy], manager: { protocol: "manager-v1", server: "server", catalog: [], history: [] } }, isError: false } };
  });
  const opening = $.command.run(command);
  await pending;
  await clock.advance(9000);
  await opening;
  const health = await $.ui.mount(pane);
  await health.press({ key: "diagnostics" });
  expect(await health.find({ type: "Text", text: "Read timed out" })).toBeDefined();
  await health.press({ key: "retry-list" });
  expect(await health.find({ type: "Text", text: "Previous read pending" })).toBeDefined();
  await health.press({ key: "diagnostics-back" });
  await health.unmount();
  await clock.advance(60_000);
  expect(calls).toBe(1);
  release();
  await clock.advance(2000);
  expect(calls).toBe(2);
  const ui = await $.ui.mount(pane);
  expect(await ui.find({ type: "Button", text: /codex/ })).toBeDefined();
  expect(await ui.find({ type: "Button", text: /grok/ })).toBeUndefined();
  await ui.unmount();
});

test("slow refresh ticks do not chain work onto the opening gesture", async ($, on) => {
  const clock = mock.clock(on);
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  let calls = 0;
  let release!: () => void;
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const stalled = new Promise<void>(resolve => { release = resolve; });
  on("mcp.call", { tool: "agent_list" }, async () => {
    calls++;
    start();
    await stalled;
    return { value: { isError: false, content: [], structuredContent: { panelProtocol: "intent-v1", sessions: [], manager: { protocol: "manager-v1", server: "server", catalog: [], history: [] } } } };
  });
  const opening = $.command.run(command);
  await started;
  await clock.advance(3000);
  release();
  await opening;
  expect(calls).toBe(1);
  await clock.advance(1100);
  expect(calls).toBe(2);
});

test("an unusable agents.json offers no launch and names the file to fix", async ($, on) => {
  const { state } = setup(on);
  state.rows = [];
  state.configIssue = "/home/u/.shipgang/agents.json cannot be used (not valid JSON at position 1), so no agents are offered. Fix it and restart Claude Code.";
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  expect(await ui.find({ type: "Text", text: /agents\.json cannot be used/ })).toBeDefined();
  expect(await ui.find({ key: "new" })).toBeUndefined();
});

test("an open pane backs off on repeated failures", async ($, on) => {
  const { state, clock } = setup(on);
  state.offline = true;
  await $.command.run(command);
  await clock.advance(60_000);
  expect(state.calls < 10).toBe(true);
  state.offline = false;
  await clock.advance(32_000);
  const ui = await $.ui.mount(pane);
  expect(await ui.find({ key: "row:" + busy.id })).toBeDefined();
  await ui.unmount();
});

test("a pane turn completing during an outage produces exactly one toast on recovery", async ($, on) => {
  const { state, clock } = setup(on);
  state.rows = [{ ...busy, origin: "user" }];
  await $.command.run(command);
  state.open = false;
  state.offline = true;
  await clock.advance(2000);
  state.rows = [{ ...busy, origin: "user", status: "done", stop: "end_turn" }];
  state.offline = false;
  await clock.advance(8000);
  expect(state.toasts).toHaveLength(1);
  expect(state.toasts[0]).toContain("Done");
});

test("pending agents are visible from short detail and peer views", async ($, on) => {
  const { state } = setup(on);
  state.rows = [busy, { ...asking, requestKind: "question" }];
  on("tool.call", { tool: "ListAgents" }, () => ({ result: { listing: "", sections: [] } }));
  await $.command.run(command);
  const ui = await $.ui.mount({ ...pane, props: { ...pane.props, placement: "inline", scroll: { offset: 0, bodyRows: 5 } } });
  await ui.press({ key: "row:" + asking.id });
  expect(await ui.find({ type: "Text", text: /1 ask/ })).toBeDefined();
  await $.command.run({ ...command, args: "peers" });
  expect(await ui.find({ type: "Text", text: /1 ask/ })).toBeDefined();
  await ui.unmount();
});

test("band waits for approval, hides unlabeled commands and goes quiet when idle", async ($, on) => {
  const { state, clock } = setup(on);
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  let approve!: () => void;
  const approval = new Promise<void>(resolve => { approve = resolve; });
  on("tool.check", async () => {
    await approval;
    return { decision: "allow" };
  });
  on("tool.run", () => ({ result: {} }));
  await $.session.start({ isInteractive: true, surface: "terminal", cwd: "/" });
  await clock.advance(4000);
  expect(state.calls).toBe(0);
  state.rows = [];
  const sending = $.tool.call({ tool: "mcp__plugin_shipgang_shipgang__agent_send", session: busy.id, text: "test" });
  await clock.advance(5000);
  approve();
  await sending;
  expect(state.calls).toBe(0);
  state.rows = [busy, asking];
  await clock.advance(2000);
  const ui = await $.ui.mount(band);
  expect(await ui.find({ type: "Text", text: /grok needs input/ })).toBeDefined();
  state.rows = [{ ...asking, label: undefined, current: "Permission: private command" }];
  await clock.advance(2000);
  expect(await ui.find({ type: "Text", text: /private command/ })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /grok needs input/ })).toBeDefined();
  await ui.press({ key: "open" });
  expect(state.open).toBe(true);
  expect(await ui.find({ key: "open" })).toBeUndefined();
  state.open = false;
  state.rows = [{ ...busy, status: "done", stop: "end_turn", current: "" }];
  await clock.advance(8000);
  expect(state.calls).toBe(4);
  expect(await ui.find({ key: "open" })).toBeUndefined();
  await ui.unmount();
});

test("tool calls cannot submit as the pane", async ($, on) => {
  setup(on);
  const result = await $.tool.call({ tool: "mcp__plugin_shipgang_shipgang__agent_panel", session: busy.id, message: "hi", revision: "test" });
  expect(result.deny).toContain("Reserved");
  const management = await $.tool.call({ tool: "mcp__plugin_shipgang_shipgang__agent_manage", payload: "{}", intent });
  expect(management.deny).toContain("Reserved");
  const team = await $.tool.call({ tool: "mcp__plugin_shipgang_shipgang__team_control", payload: "{}", intent });
  expect(team.deny).toContain("Reserved");
});

test("an older server with valid revisions but no intent capability cannot render a composer", async ($, on) => {
  const { state, clock } = setup(on);
  state.rows = [{ ...busy, status: "done", canSend: true }];
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  await ui.press({ key: "row:" + busy.id });
  expect(await ui.find({ type: "Input" })).toBeDefined();
  state.old = true;
  await clock.advance(2000);
  expect(await ui.find({ type: "Input" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Older ShipGang/ })).toBeDefined();
  await ui.unmount();
});

test("a pane folder others can read, or one that is not the user's, says how to fix it and sends nothing", async ($, on) => {
  const { state, helper } = setup(on);
  state.rows = [{ ...busy, status: "done", canSend: true }];
  const sent: unknown[] = [];
  on("mcp.call", { tool: "agent_panel" }, (_, e) => { sent.push(e.args); return { value: { content: [], isError: false } }; });
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  await ui.press({ key: "row:" + busy.id });
  const key = "acp:test:prompt";
  for (const [exitCode, fix] of [[3, /chmod 700 ~\/\.shipgang-panel/], [4, /not a private folder you own; remove it/]] as const) {
    helper.exitCode = exitCode;
    await ui.input({ key, text: "hello", kind: "change" });
    await ui.press({ key: "send:" + key });
    expect(await ui.find({ type: "Text", text: fix })).toBeDefined();
  }
  expect(sent).toHaveLength(0);
  await ui.unmount();
});

test("the composer accepts exactly the server limit and refuses excess before issuing an intent", async ($, on) => {
  const { state } = setup(on);
  state.rows = [{ ...busy, status: "done", canSend: true }];
  const sent: number[] = [];
  on("mcp.call", { tool: "agent_panel" }, (_, e) => {
    sent.push(String(e.args?.message).length);
    return { value: { content: [], isError: false } };
  });
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  await ui.press({ key: "row:" + busy.id });
  const key = "acp:test:prompt";
  for (const n of [16_385, 16_384]) {
    await ui.input({ key, text: "x".repeat(n), kind: "change" });
    await ui.press({ key: "send:" + key });
  }
  expect(sent).toEqual([16_384]);
  await ui.unmount();
});

test("agent drafts survive reordering and slash completion; Enter sends only a typed message", async ($, on) => {
  mock.clock(on);
  allowIntent(on);
  const manual = { ...busy, status: "done", stop: "end_turn", canSend: true, current: "", commands: ["compact"],
    instance: "first", revision: "first:1", response: "Review complete", origin: "claude" };
  const other = { ...manual, id: "other", instance: "second", revision: "second:1" };
  const sent: unknown[] = [];
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  on("mcp.call", (_, e) => {
    if (e.tool === "agent_panel") sent.push(e.args);
    const text = JSON.stringify({ panelProtocol: "intent-v1", sessions: [manual, other], manager: { protocol: "manager-v1", server: "server", catalog: [], history: [] } });
    return { value: { content: [{ type: "text", text }], isError: false } };
  });
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  await ui.press({ key: "row:" + busy.id });
  expect(await ui.find({ type: "Text", text: /Review complete/ })).toBeDefined();
  const key = "acp:first:prompt";
  await ui.input({ key, text: "/co", kind: "change" });
  await ui.press({ key: "cmd:compact" });
  await ui.press({ key: "row:" + busy.id });
  await ui.press({ key: "row:other" });
  expect(await ui.find({ key })).toBeUndefined();
  await ui.press({ key: "row:other" });
  await ui.press({ key: "row:" + busy.id });
  expect(await ui.find({ key: "cmd:compact" })).toBeDefined();
  expect(sent).toHaveLength(0);
  await ui.input({ key, text: " ", kind: "submit" });
  expect(sent).toHaveLength(0);
  await ui.input({ key, text: "/compact", kind: "submit" });
  expect(sent).toEqual([{ intent, session: busy.id, message: "/compact", revision: "first:1" }]);
  expect(await ui.find({ key: "cmd:compact" })).toBeUndefined();
  await ui.unmount();
  const short = await $.ui.mount({ ...pane, props: { ...pane.props, placement: "inline", scroll: { offset: 0, bodyRows: 5 } } });
  expect(await short.find({ key })).toBeDefined();
  await short.press({ key: "row:" + busy.id });
  expect(await short.find({ key: "row:" + busy.id })).toBeDefined();
  await short.unmount();
});

test("Enter passes only to a drawn button, never to a field", async ($, on) => {
  const { state } = setup(on);
  state.rows = [{ ...busy, status: "done", stop: "end_turn", canSend: true, current: "" }];
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  await ui.press({ key: "row:" + busy.id });
  const drawn = buttonKeys(await ui.drawn());
  expect(drawn.has("row:" + busy.id)).toBe(true);
  expect(drawn.has("acp:test:prompt")).toBe(false);
  await ui.unmount();
});

test("a long permission requires review before Allow once becomes available", async ($, on) => {
  const { state, clock } = setup(on);
  state.rows = [{ ...asking, pending: { id: "long", kind: "permission", text: "⚠ OUTSIDE sandbox · " + "input ".repeat(250), choices: ["allow", "reject"] } }];
  const sent: unknown[] = [];
  on("mcp.call", { tool: "agent_panel" }, (_, e) => {
    sent.push(e.args);
    return { value: { isError: false, content: [] } };
  });
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  await ui.press({ key: "row:" + asking.id });
  expect(await ui.find({ key: "allow:long" })).toBeUndefined();
  expect(await ui.find({ key: "reject:long" })).toBeDefined();
  await ui.press({ key: "review:long" });
  expect(await ui.find({ key: "next:long" })).toBeDefined();
  for (let page = 0; page < 10 && await ui.find({ key: "next:long" }); page++) {
    expect(await ui.find({ key: "allow:long" })).toBeUndefined();
    await ui.press({ key: "next:long" });
  }
  expect(sent).toHaveLength(0);
  await clock.advance(450);
  await ui.press({ key: "allow:long" });
  expect(sent).toEqual([{ intent, session: asking.id, revision: "test:1", request: "long", message: "allow" }]);
  await ui.unmount();
});

test("only offered permission decisions are rendered and bound to the pending request", async ($, on) => {
  const { state } = setup(on);
  state.rows = [{ ...asking, instance: "session", revision: "session:1", pending: {
    id: "p1", text: "Permission requested", kind: "permission", choices: ["reject"],
  } }];
  on("mcp.call", { tool: "agent_panel" }, (_, e) => {
    expect(e.args).toEqual({ intent, message: "reject", session: asking.id, request: "p1", revision: "session:1" });
    return { value: { isError: true, content: [{ type: "text", text: "Stale request" }] } };
  });
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  await ui.press({ key: "row:" + asking.id });
  expect(await ui.find({ key: "allow:p1" })).toBeUndefined();
  await ui.press({ key: "reject:p1" });
  expect(await ui.find({ type: "Text", text: /Stale request/ })).toBeDefined();
  await ui.unmount();
});

test("a pane opened while the host still connects the server says Starting, and reports a fault only once the host does", async ($, on) => {
  const { state, clock } = setup(on);
  let server = "pending";
  on("state.get", { plugin: "engine", key: "servers" }, () => ({ value: { version: 1, value: [{ name: "plugin:shipgang:shipgang", scope: "plugin", state: server }] } }));
  state.offline = true;
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  expect(await ui.find({ type: "Text", text: "Starting…" })).toBeDefined();
  expect(await ui.find({ key: "diagnostics" })).toBeUndefined();
  await clock.advance(2000);
  await clock.advance(2000);
  expect(await ui.find({ type: "Text", text: "Starting…" })).toBeDefined();
  state.offline = false;
  server = "connected";
  await clock.advance(2000);
  expect(await ui.find({ key: "row:" + asking.id })).toBeDefined();
  state.offline = true;
  server = "failed";
  await clock.advance(2000);
  expect(await ui.find({ type: "Text", text: /ShipGang unavailable/ })).toBeDefined();
  expect(await ui.find({ key: "diagnostics" })).toBeDefined();
  await ui.unmount();
});

test("Diagnostics distinguishes outage and incompatible protocol, never reuses stale controls", async ($, on) => {
  const { state, clock } = setup(on);
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  state.offline = true;
  await clock.advance(2000);
  await ui.press({ key: "diagnostics" });
  expect(await ui.find({ type: "Text", text: /Last known: 2/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /ShipGang unavailable/ })).toBeDefined();
  state.offline = false;
  state.old = true;
  await ui.press({ key: "retry-list" });
  expect(await ui.find({ type: "Text", text: "Unsupported protocol" })).toBeDefined();
  state.old = false;
  await ui.press({ key: "retry-list" });
  expect(await ui.find({ type: "Text", text: "ShipGang connected" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: "Manager: manager-v1" })).toBeDefined();
  expect(await ui.find({ key: "row:" + busy.id })).toBeUndefined();
  expect(state.calls).toBe(4);
  await ui.press({ key: "diagnostics-back" });
  expect(await ui.find({ key: "row:" + busy.id })).toBeDefined();
  await ui.unmount();
});

test("Diagnostics names a Node.js older than ShipGang needs and how to fix it", async ($, on) => {
  const { helper } = setup(on);
  helper.node = "22.17.0";
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  for (const key of ["settings", "settings-health"]) await ui.press({ key });
  const shown = (await ui.findAll({ type: "Text" })).map(t => t.text).join(" ").replace(/\s+/g, " ");
  expect(shown).toContain("ShipGang needs Node.js 22.18 or newer; found 22.17.0. Install a newer Node.js, put it first on PATH");
  await ui.unmount();
});

test("Diagnostics rejects malformed permission data without painting it or provider errors", async ($, on) => {
  const { state } = setup(on);
  state.rows = [{ ...asking, pending: { id: "private-id", kind: "permission", text: "private-command", choices: ["allow"] } }];
  Object.assign(state.rows[0]!.pending!, { choices: "allow" });
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  await ui.press({ key: "diagnostics" });
  expect(await ui.find({ type: "Text", text: "Invalid response" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /private-|repo|Permission/ })).toBeUndefined();
  expect(await ui.find({ key: "row:" + asking.id })).toBeUndefined();
  await ui.unmount();
});
