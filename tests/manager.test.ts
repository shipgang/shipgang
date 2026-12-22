import { expect, mock, test, type Engine } from "claude-code/testing";
import { paneAt } from "./dock-rows";
import type { On, SessionContextBreakdown } from "claude-code";
import type { AgentRow, Management, Manager } from "../types";

const pane = paneAt(46, 26);
const inline = { ...pane.props, bodyColumns: 24, placement: "inline", scroll: { offset: 0, bodyRows: 5 } } as const;
const server = "11111111-1111-4111-8111-111111111111";
const instance = "22222222-2222-4222-8222-222222222222";
const intent = "33333333-3333-4333-8333-333333333333";
const revision = instance + ":1";
const row: AgentRow = {
  id: "agent-session", agent: "alpha", instance, revision, alias: "Review", owner: "user", status: "done", canSend: true,
  cwd: "/repo/client", sandbox: "strict", transcript: "/log/live", current: "", recent: ["Read project"], files: ["src/file.ts"],
  chat: [{ origin: "claude", prompt: "First task", response: "First result" }, { origin: "user", prompt: "Next task", response: "Next result" }],
  settings: [
    { id: "mode", name: "Mode", current: "pinned", writable: false, options: [{ value: "pinned", name: "Pinned" }, { value: "other", name: "Other" }] },
    { id: "model", name: "Model", current: "a", writable: true, options: [{ value: "a", name: "Base" }, { value: "b", name: "Group / Large" }] },
  ],
};
const target = { session: row.id, revision };
const key = "row:" + row.id;
const draftKey = "acp:" + instance + ":prompt";
const gap = { type: "Text", text: /Transcript incomplete · could not be written \(EISDIR\)/ } as const;

async function setup($: Engine, on: On, stall?: () => Promise<void>, compact?: { enabled: boolean; reads: number }) {
  const clock = mock.clock(on);
  const manager: Manager = {
    protocol: "manager-v1", server,
    catalog: [
      { agent: "alpha", sandbox: "read-only", sandboxes: ["strict", "read-only"], policy: "Auto-review" },
      { agent: "beta", sandboxes: [], policy: "No sandbox · full disk access without approval" },
    ],
    history: [{ agent: "beta", alias: "Archived", instance: "closed", by: "user", transcript: "/log/closed", transcriptIncomplete: "EISDIR" }],
  };
  const direct: unknown[] = [], via: string[] = [], draft: string[] = [];
  on("ui.focus", { plugin: "*" }, (_, e) => { if (e.element) state.focus.push(e.element); return {}; });
  on("mcp.call", { tool: "agent_panel" }, async (_, e) => {
    direct.push(e.args);
    await state.waitDirect?.();
    if (state.replyUnknown) throw new Error("lost receipt");
    return { value: { content: [], isError: false } };
  });
  on("prompt.submit", (_, e) => { via.push(e.text); return { text: e.text, origin: e.origin }; });
  on("prompt.fill", (_, e) => { expect(e.mode).toBe("append"); draft.push(e.text); return { isFilled: true }; });
  const state = { direct, via, draft, focus: [] as string[], toasts: [] as string[], stopResult: JSON.stringify({ ok: true, reset: false }), lists: 0, offline: false, replyUnknown: false, waitDirect: undefined as (() => Promise<void>) | undefined, rows: [row], copied: "", opens: 0, actions: [] as Management[], error: "" };
  on("ui.open", () => { state.opens++; return { value: { isPlaced: true } }; });
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  on("ui.copy", (_, e) => { state.copied = e.text; return { value: { isCopied: true } }; });
  on("ui.toast", (_, e) => { state.toasts.push(e.text); return { value: undefined }; });
  on("session.model", () => ({ value: "test-main" }));
  on("session.usage", (_, e) => {
    if (compact && e.breakdown) {
      expect(e.breakdown).toBe("summary");
      compact.reads++;
    }
    const context = compact ? { window: 1_000_000, tokens: 151_500, percent: 15,
      breakdown: e.breakdown ? { rawMaxTokens: 350_000, isAutoCompactEnabled: compact.enabled } as SessionContextBreakdown : undefined }
      : { window: 100000, tokens: 42500, percent: 43 };
    return { value: { startedAt: 1, context, rateLimits: [], cost: { usd: 0.03 } } };
  });
  on("session.cwd", () => ({ value: "/repo/host" }));
  on("mcp.call", { tool: "agent_list" }, (_, e) => {
    state.lists++;
    if (state.offline) throw new Error("private-host-error");
    const { manager: tab, detail } = e.args;
    const sessions = state.rows.map(r => ({ ...r, revision: r.id === detail ? r.revision : undefined,
      chat: tab === "chat" ? r.chat : undefined, settings: tab === "settings" ? r.settings : undefined,
      files: tab === "files" ? r.files : undefined, pending: r.id === detail ? r.pending : undefined }));
    return { value: { isError: false, content: [], structuredContent: { panelProtocol: "intent-v1", sessions,
      ...(!!tab && { manager: { ...manager, history: tab === "history" ? manager.history : [] } }) } } };
  });
  on("process.run", () => ({ value: { exitCode: 0, stdout: intent, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }));
  on("mcp.call", { tool: "agent_manage" }, async (_, e) => {
    expect(e.args.intent).toBe(intent);
    const action: Management = JSON.parse(String(e.args.payload));
    state.actions.push(action);
    if (stall) await stall();
    if (state.error) return { value: { isError: true, content: [{ type: "text", text: state.error }] } };
    if (action.op === "create") state.rows = [{ ...row, agent: action.agent, alias: action.alias, cwd: action.cwd, chat: [], recent: [] },
      ...state.rows.filter(r => r.id !== row.id)];
    if (action.op === "close") state.rows = [];
    if (action.op === "revoke") state.rows = [{ ...row, handoff: false, revision: instance + ":2" }];
    if (action.op === "rename") state.rows = [{ ...row, alias: action.alias, revision: instance + ":2" }];
    const result = { ok: true, ...(action.op === "create" && { ...target, instance }),
      ...(action.op === "reserve" && { handle: "shipgang:" + intent }) };
    return { value: { isError: false, content: [{ type: "text", text: action.op === "stop" ? state.stopResult : JSON.stringify(result) }] } };
  });
  await $.command.run({ command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  return { ui: await $.ui.mount(pane), clock, state, manager };
}

test("empty Map distinguishes missing roster data from the first incoming request", async ($, on) => {
  let offline = false;
  on("agent.list", () => {
    if (offline) throw new Error("unavailable");
    return { value: [] };
  });
  on("agent.limits", () => ({ value: { concurrent: 20, depth: 3, isBackgroundEnabled: true } }));
  const { ui, state, clock } = await setup($, on);
  state.rows = [];
  await ui.press({ key: "map" });
  expect(await ui.find({ type: "Text", text: /Member sources/ })).toBeDefined();
  expect(await ui.find({ key: "map-alerts" })).toBeUndefined();
  expect(await ui.find({ key: "suggest-team" })).toBeDefined();
  offline = true;
  await ui.press({ key: "map-refresh" });
  expect(await ui.find({ type: "Text", text: /Member sources/ })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Claude unavailable/ })).toBeDefined();
  offline = false;
  state.rows = [{ ...row, status: "needs_input", requestKind: "question" }];
  await clock.advance(2000);
  await ui.press({ key: "pin:acp:" + instance });
  expect(await ui.find({ key })).toBeDefined();
  expect(await ui.find({ type: "Text", text: "›Chat" })).toBeDefined();
  expect(await ui.find({ key: "tab:settings" })).toBeDefined();
  expect(state.actions).toHaveLength(0);
  await ui.unmount();
});

test("session detail keeps the supplied project and access warning after compacting", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  state.rows = [{ ...row, status: "running", accessWarning: "Access changed" }];
  await clock.advance(2000);
  await ui.press({ key });
  expect(await ui.find({ type: "Text", text: /Agent · .*repo\/client/ })).toBeDefined();
  for (const props of [pane.props, inline]) {
    await ui.redraw(props);
    expect(await ui.find({ type: "Text", text: /Access changed/ })).toBeDefined();
    expect(await ui.find({ key: "stop-chat" })).toBeDefined();
  }
  expect(state.actions).toHaveLength(0);
  await ui.unmount();
});

test("dashboard uses the effective auto-compact window with measured tokens and caches local summaries", async ($, on) => {
  const compact = { enabled: true, reads: 0 };
  const { ui, clock } = await setup($, on, undefined, compact);
  await ui.press({ key: "agent-tools" });
  await clock.advance(6000);
  expect(compact.reads).toBe(1);
  expect(await ui.find({ type: "Text", text: /151.5K \/ 350K/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /43%/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /model 1M/ })).toBeDefined();
  compact.enabled = false;
  await clock.advance(60000);
  expect(await ui.find({ type: "Text", text: /151.5K \/ 1M/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /15%/ })).toBeDefined();
  await ui.unmount();
});

test("dashboard reports actual measurements, event history and one shared time axis", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  await ui.press({ key: "agent-tools" });
  state.rows = [{ ...row, telemetry: { model: "test-model", effort: "high", started: 500, ended: 1000,
    events: [{ at: 1000, text: "Turn complete" }] } }];
  await clock.advance(2000);
  expect(await ui.find({ type: "Text", text: /test-main/ })).toBeDefined();
  for (const text of [/43%/, /Estimated cost/, /test-model · high/, /Turn complete/]) {
    expect(await ui.find({ type: "Text", text })).toBeDefined();
  }
  state.rows.push({ ...row, instance: "second", id: "other", telemetry: { started: 1000, ended: 2000 } });
  await ui.redraw({ ...inline, bodyColumns: 60 });
  await clock.advance(2000);
  expect(await ui.find({ type: "Text", text: /test-main/ })).toBeUndefined();
  for (const text of [/━+·/, /·━+/, /Review.*tsession/, /Review.*other/]) expect(await ui.find({ type: "Text", text })).toBeDefined();
  expect(state.actions).toHaveLength(0);
  await ui.unmount();
});

test("mouse launch starts from the chosen vendor and never starts while editing", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  state.rows = [];
  await clock.advance(2000);
  await ui.press({ key: "agent-tools" });
  await ui.press({ key: "quick:beta" });
  expect(await ui.find({ key: "new-cwd" })).toBeUndefined();
  await ui.press({ key: "advanced" });
  await ui.press({ key: "clear-project" });
  expect(await ui.find({ key: "start" })).toBeUndefined();
  await ui.press({ key: "current-project" });
  await ui.press({ key: "review-idle" });
  await ui.press({ key: "ack-access" });
  expect((await ui.find({ key: "start" }))?.text).toContain("beta");
  expect(state.actions).toHaveLength(0);
  await ui.unmount();
});

test("a long model offer can be paged, filtered and selected by clicking", async ($, on) => {
  const { ui, state } = await setup($, on);
  const options = Array.from({ length: 62 }, (_, i) => ({ value: "v" + i, name: "Model " + i }));
  state.rows = [{ ...row, settings: [{ id: "model", name: "Model", current: "v1", writable: true, options }] }];
  await ui.press({ key });
  await ui.press({ key: "tab:settings" });
  await ui.press({ key: "config:" + revision + ":model" });
  await ui.press({ key: "next" });
  expect(await ui.find({ key: "pick:model:v8" })).toBeDefined();
  await ui.input({ key: "find-option", text: "Model 61", kind: "change" });
  expect(state.actions).toHaveLength(0);
  await ui.press({ key: "pick:model:v61" });
  expect(state.actions).toEqual([{ op: "configure", ...target, id: "model", value: "v61" }]);
  await ui.unmount();
});

async function readLaunch(ui: Awaited<ReturnType<typeof setup>>["ui"]) {
  let text = "";
  for (let i = 0; i < 20 && await ui.find({ key: "launch-next" }); i++) {
    text += (await ui.find({ key: "launch-page" }))?.text;
    await ui.press({ key: "launch-next" });
  }
  return text;
}

test("New uses host cwd, discloses policy and starts idle only on an explicit press", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  state.rows = [];
  await clock.advance(2000);
  expect((await ui.find({ key: "new" }))?.props.hotkey).toBeUndefined();
  await ui.press({ key: "new" });
  await ui.press({ key: "advanced" });
  expect((await ui.find({ key: "new-cwd" }))?.props.value).toBe("/repo/host");
  expect(await ui.find({ type: "Text", text: /● read-only/ })).toBeDefined();
  await ui.press({ key: "sandbox:alpha:strict" });
  await ui.press({ key: "vendor:beta" });
  expect(await ui.find({ key: "sandbox:alpha:strict" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /without approval/ })).toBeDefined();
  await ui.input({ key: "new-alias", text: "Worker", kind: "change" });
  await ui.input({ key: "new-cwd", text: "relative" });
  expect(await ui.find({ key: "start" })).toBeUndefined();
  await ui.input({ key: "new-cwd", text: "/repo/new" });
  await ui.redraw(inline);
  await clock.advance(2000);
  expect((await ui.find({ key: "new-alias" }))?.props.value).toBe("Worker");
  await ui.press({ key: "review-idle" });
  expect(await ui.find({ key: "start" })).toBeUndefined();
  expect(await readLaunch(ui)).toContain("/repo/new");
  await ui.press({ key: "ack-access" });
  expect((await ui.find({ key: "start" }))?.props.hotkey).toBeUndefined();
  expect(state.actions).toHaveLength(0);
  await ui.press({ key: "start" });
  expect(state.actions).toEqual([{ op: "create", server, agent: "beta", alias: "Worker", cwd: "/repo/new" }]);
  expect(await ui.find({ key: draftKey })).toBeDefined();
  expect(await ui.find({ key: "new-alias" })).toBeUndefined();
  await ui.unmount();
});

for (const route of ["direct", "via", "draft", "idle"]) test("New agent first prompt · " + route, async ($, on) => {
  const { ui, state, clock, manager } = await setup($, on);
  const prompt = "Review changes\nNo edits.";
  const agent = route === "direct" ? "pi" : "opencode";
  manager.catalog.push({ agent, policy: "Test policy", sandboxes: [] });
  state.rows = [];
  await clock.advance(2000);
  await ui.press({ key: "agent-tools" });
  await ui.press({ key: "quick:" + agent });
  await ui.input({ key: "new-prompt", text: prompt });
  expect((await ui.find({ key: "new-prompt" }))?.props.placeholder).toContain("What should the agent do?");
  expect(await ui.find({ type: "Text", text: /uses both models/ })).toBeDefined();
  if (route === "direct" || route === "draft") await ui.press({ key: "route:" + route });
  await ui.redraw(inline);
  await clock.advance(2000);
  expect((await ui.find({ key: "new-prompt" }))?.props.value).toBe(prompt);
  expect(state.actions).toHaveLength(0);
  if (route === "draft") {
    await ui.press({ key: "edit-draft" });
    expect(state.actions).toHaveLength(0);
    expect(state.draft).toEqual(["\n\n---\n\nAsk " + agent + " to: " + prompt]);
    expect(await ui.find({ type: "Text", text: /nothing sent or reserved/ })).toBeDefined();
    expect(await ui.find({ key: draftKey })).toBeUndefined();
  } else {
    await ui.press({ key: route === "idle" ? "review-idle" : "review-launch" });
    expect(state.actions).toHaveLength(0);
    expect(await readLaunch(ui)).toContain("Review changes");
    if (agent === "pi") await ui.press({ key: "ack-access" });
    await ui.press({ key: route === "idle" ? "start" : "start:" + route });
    const create = { op: "create", agent, cwd: "/repo/host", alias: "", server };
    expect(state.actions).toEqual(route === "via" ? [create, { op: "reserve", ...target }] : [create]);
    expect(state.draft).toHaveLength(0);
    if (route === "via") {
      expect(state.via[0]).toContain("shipgang:" + intent);
      expect(state.via[0]).toContain(JSON.stringify(prompt));
      expect(state.via[0]).toContain("Add only relevant context");
    }
    expect((await ui.find({ key: draftKey }))?.props.value).toBe(route === "direct" ? "" : prompt);
  }
  expect(state.direct).toEqual(route === "direct" ? [{ ...target, message: prompt, intent }] : []);
  expect(state.via).toHaveLength(route === "via" ? 1 : 0);
  await ui.unmount();
});

test("a refused launch can be reviewed without losing the project or repeating the start", async ($, on) => {
  const { ui, state, manager, clock } = await setup($, on);
  await ui.press({ key: "new" });
  await ui.press({ key: "advanced" });
  await ui.input({ key: "new-cwd", text: "/repo/typo", kind: "change" });
  await ui.input({ key: "new-prompt", text: "Hold this" });
  await ui.press({ key: "review-launch" });
  state.error = "cwd is not an existing directory";
  await ui.press({ key: "start:via" });
  expect(state.via).toHaveLength(0);
  manager.server = instance;
  await clock.advance(2000);
  expect(await ui.find({ key: "start" })).toBeUndefined();
  await ui.press({ key: "review-form" });
  expect((await ui.find({ key: "new-cwd" }))?.props.value).toBe("/repo/typo");
  expect((await ui.find({ key: "new-prompt" }))?.props.value).toBe("Hold this");
  expect(state.actions).toHaveLength(1);
  await ui.unmount();
});

for (const permission of [false, true]) test("Stop during a missing first prompt receipt · permission " + permission, async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let finish!: () => void;
  state.waitDirect = () => new Promise<void>(resolve => {
    finish = resolve;
    state.rows = [{ ...row, canSend: false, origin: "user", status: permission ? "needs_input" : "running",
      pending: permission ? { id: "perm", kind: "permission", text: "Review?", choices: ["reject"] } : undefined }];
    started();
  });
  await ui.press({ key: "new" });
  await ui.input({ key: "new-prompt", text: "Only once" });
  await ui.press({ key: "route:direct" });
  await ui.press({ key: "review-launch" });
  const launch = ui.press({ key: "start:direct" });
  await ready;
  try {
    await clock.advance(2000);
    await ui.press({ key: permission ? "stop:perm" : "stop-chat" });
    expect(state.actions.at(-1)).toEqual({ op: "stop", ...target });
    state.rows = [row];
    await clock.advance(166000);
    expect(await ui.find({ type: "Text", text: /Delivery unknown/ })).toBeDefined();
    expect((await ui.find({ key: draftKey }))?.props.value).toBe("Only once");
  } finally { finish(); await launch; }
  expect(state.direct).toHaveLength(1);
  await ui.unmount();
});

test("a slow start shows progress, never a second submit or the prior form", async ($, on) => {
  let started!: () => void;
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { started = resolve; });
  const stall = new Promise<void>(resolve => { finish = resolve; });
  const { ui, state } = await setup($, on, () => { started(); return stall; });
  await ui.press({ key: "new" });
  await ui.press({ key: "review-idle" });
  const press = ui.press({ key: "start" });
  await pending;
  try {
    await ui.redraw(inline);
    expect((await ui.find({ type: "Progress" }))?.props.label).toBe("Starting idle agent");
    expect(await ui.find({ type: "Input" })).toBeUndefined();
    expect(await ui.find({ key: "start" })).toBeUndefined();
  } finally { finish(); await press; }
  expect(state.actions).toHaveLength(1);
  await ui.unmount();
});

test("launch presets never import alias, chat or draft and cannot outlive the offer", async ($, on) => {
  const { ui, state, manager, clock } = await setup($, on);
  await ui.press({ key: "new" });
  await ui.press({ key: "advanced" });
  await ui.input({ key: "new-alias", text: "Prior" });
  await ui.input({ key: "new-prompt", text: "Current task" });
  await ui.press({ key: "route:draft" });
  await ui.press({ key: "preset:" + row.id });
  expect((await ui.find({ key: "new-prompt" }))?.props.value).toBe("Current task");
  expect(await ui.find({ key: "edit-draft" })).toBeDefined();
  expect((await ui.find({ key: "new-alias" }))?.props.value).toBe("");
  expect((await ui.find({ key: "new-cwd" }))?.props.value).toBe(row.cwd);
  expect(await ui.find({ type: "Text", text: /● strict/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /Next result/ })).toBeUndefined();
  manager.server = "44444444-4444-4444-8444-444444444444";
  await clock.advance(2000);
  expect(await ui.find({ key: "start" })).toBeUndefined();
  expect(await ui.find({ key: "new-cwd" })).toBeUndefined();
  await ui.press({ key: "back" });
  expect(await ui.find({ key: "review-form" })).toBeDefined();
  await ui.press({ key: "back" });
  await ui.press({ key: "new" });
  await ui.press({ key: "advanced" });
  expect((await ui.find({ key: "new-cwd" }))?.props.value).toBe("/repo/host");
  await ui.press({ key: "sandbox:alpha:strict" });
  await ui.press({ key: "review-idle" });
  expect(state.actions).toHaveLength(0);
  await ui.press({ key: "start" });
  expect(state.actions).toEqual([{ op: "create", server: manager.server, alias: "", cwd: "/repo/host", agent: "alpha", sandbox: "strict" }]);
  await ui.unmount();
});

test("history copies closed transcript paths only and flags an incomplete one; compact and expanded layouts retain navigation", async ($, on) => {
  const { ui, state } = await setup($, on);
  expect(await ui.find({ key: "copy:closed" })).toBeUndefined();
  expect((await ui.find({ key: "resize" }))?.props.hotkey).toBeUndefined();
  await ui.press({ key: "resize" });
  expect(state.opens).toBe(2);
  await ui.redraw(inline);
  if (!await ui.find({ key: "history" })) await ui.press({ key: "agent-tools" });
  await ui.press({ key: "history" });
  expect(await ui.find({ key })).toBeUndefined();
  expect(await ui.find({ type: "Input" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Archived/ })).toBeDefined();
  expect(await ui.find(gap)).toBeDefined();
  await ui.press({ key: "copy:closed" });
  expect(state.copied).toBe("/log/closed");
  await ui.press({ key: "back" });
  expect(await ui.find({ key })).toBeDefined();
  expect(state.actions).toHaveLength(0);
  await ui.unmount();
});

test("Activity renders agy web queries once without unescaping commands or control codes", async ($, on) => {
  const { ui, state } = await setup($, on);
  const query = '"QA Wolf" OR "test environment"';
  const path = '"C:\\work"';
  const command = '✓ Execute echo \\"quoted\\"';
  const literal = '✓ "example\\u001b[31m" on Web';
  const partial = '✓ "\\"QA Wolf\\" OR…';
  state.rows = [{ ...row, agent: "agy", current: "→ " + JSON.stringify(path) + " on Web",
    recent: ["✓ " + JSON.stringify(query) + " on Web", command, literal, partial] }];
  await ui.press({ key });
  await ui.press({ key: "tab:activity" });
  for (const text of ["→ Web · " + path, "✓ Web · " + query, command, literal, partial]) {
    expect(await ui.find({ type: "Text", text })).toBeDefined();
  }
  await ui.unmount();
});

test("detail tabs fetch the selected instance, flag an incomplete transcript and keep its chat draft across refresh and resize", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  await ui.press({ key });
  expect(await ui.find({ type: "Text", text: /Next result/ })).toBeDefined();
  await ui.press({ key: "earlier" });
  expect(await ui.find({ type: "Text", text: /First task/ })).toBeDefined();
  await ui.input({ key: draftKey, kind: "change", text: "my draft" });
  expect((await ui.find({ key: "tab:activity" }))?.props.hotkey).toBeUndefined();
  await ui.press({ key: "tab:activity" });
  expect(await ui.find({ type: "Text", text: /Read project/ })).toBeDefined();
  expect(await ui.find(gap)).toBeUndefined();
  expect(await ui.find({ type: "Input" })).toBeUndefined();
  await ui.press({ key: "copy" });
  expect(state.copied).toBe(row.transcript);
  await ui.press({ key: "tab:files" });
  expect(await ui.find({ type: "Text", text: "src/file.ts" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /not Git status/ })).toBeDefined();
  state.rows = [{ ...row, id: "other", instance: "other", revision: "other:1", status: "running" }, { ...row, transcriptIncomplete: "EISDIR" }];
  await ui.redraw(inline);
  await clock.advance(2000);
  expect(await ui.find({ key: "row:other" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: "src/file.ts" })).toBeDefined();
  await ui.press({ key: "tab:activity" });
  expect(await ui.find(gap)).toBeDefined();
  await ui.press({ key: "tab:chat" });
  expect(state.focus).toEqual([draftKey, draftKey]);
  expect((await ui.find({ key: draftKey }))?.props.value).toBe("my draft");
  expect(state.actions).toHaveLength(0);
  await ui.unmount();
});

test("settings offer only live writable choices, no optimism after refusal, rename targets one revision", async ($, on) => {
  const { ui, state } = await setup($, on);
  await ui.press({ key });
  await ui.press({ key: "tab:settings" });
  const model = "config:" + revision + ":model";
  expect(await ui.findAll({ type: "Button", text: /Change/ })).toHaveLength(1);
  expect(await ui.find({ type: "Text", text: /Mode · Pinned .*read-only/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /Model · Base/ })).toBeDefined();
  state.error = "Setting changed";
  await ui.press({ key: model });
  await ui.press({ key: "pick:model:b" });
  expect(state.actions).toEqual([{ op: "configure", ...target, id: "model", value: "b" }]);
  expect(await ui.find({ type: "Text", text: /Setting changed/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /Model · Base/ })).toBeDefined();
  state.error = "";
  expect(await ui.find({ type: "Input" })).toBeUndefined();
  await ui.press({ key: "rename" });
  await ui.input({ key: "alias:" + instance, text: "Audit" });
  expect(state.actions).toHaveLength(1);
  await ui.press({ key: "save-alias" });
  expect(state.actions[1]).toEqual({ op: "rename", ...target, alias: "Audit" });
  expect(await ui.find({ type: "Input" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Audit/ })).toBeDefined();
  await ui.unmount();
});

test("Chat can stop the displayed turn without opening Settings", async ($, on) => {
  const { ui, state } = await setup($, on);
  state.rows = [{ ...row, status: "running", canSend: false }];
  await ui.press({ key });
  await ui.redraw(inline);
  await ui.press({ key: "stop-chat" });
  expect(state.actions).toEqual([{ op: "stop", ...target }]);
  await ui.unmount();
});

test("stop is distinct from close; changed work invalidates confirmation, including a pending question", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  state.rows = [{ ...row, status: "running", canSend: false }];
  await ui.press({ key });
  await ui.press({ key: "tab:settings" });
  expect(await ui.find({ type: "Select" })).toBeUndefined();
  await ui.press({ key: "stop" });
  expect(state.actions).toEqual([{ op: "stop", ...target }]);
  await ui.press({ key: "close" });
  expect(await ui.find({ type: "Text", text: /Active turn/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /agent-session/ })).toBeDefined();
  expect((await ui.find({ key: "confirm-close" }))?.props.hotkey).toBeUndefined();
  await ui.press({ key: "cancel-close" });
  await ui.press({ key: "close" });
  state.rows = [{ ...row, status: "needs_input", pending: { id: "question", kind: "question", text: "Which?" },
    uncollected: true, revision: "new-turn" }];
  await clock.advance(2000);
  expect(await ui.find({ key: "confirm-close" })).toBeUndefined();
  await ui.press({ key: "close" });
  expect(await ui.find({ type: "Text", text: /Pending requests/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /Uncollected/ })).toBeDefined();
  expect(state.actions).toHaveLength(1);
  await ui.press({ key: "confirm-close" });
  expect(state.actions[1]).toEqual({ op: "close", session: row.id, revision: "new-turn" });
  await ui.unmount();
});

test("a reservation can be revoked, but a replacement never inherits a rename form", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  state.rows = [{ ...row, handoff: true, canSend: false }];
  await ui.press({ key });
  await ui.press({ key: "tab:settings" });
  expect(await ui.find({ type: "Select" })).toBeUndefined();
  expect(await ui.find({ key: "rename" })).toBeUndefined();
  await ui.press({ key: "revoke" });
  expect(state.actions).toEqual([{ op: "revoke", ...target }]);
  await ui.press({ key: "rename" });
  await ui.input({ key: "alias:" + instance, text: "Old draft", kind: "change" });
  state.rows = [{ ...row, instance: "replacement", revision: "replacement:1" }];
  await clock.advance(2000);
  expect(await ui.find({ type: "Input" })).toBeUndefined();
  expect(await ui.find({ key: "save-alias" })).toBeUndefined();
  await ui.press({ key });
  await ui.press({ key: "tab:settings" });
  await ui.press({ key: "rename" });
  expect((await ui.find({ key: "alias:replacement" }))?.props.value).toBe(row.alias);
  expect(state.actions).toHaveLength(1);
  await ui.unmount();
});

test("a permission interrupts settings, including in a five-row inline pane", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  await ui.press({ key });
  await ui.press({ key: "tab:settings" });
  await ui.press({ key: "rename" });
  await ui.redraw(inline);
  state.rows = [{ ...row, revision: "request", status: "needs_input", pending: {
    id: "perm", kind: "permission", choices: ["allow", "reject"], text: "Read ".repeat(100),
  } }];
  await clock.advance(2000);
  expect(await ui.find({ key: "reject:perm" })).toBeDefined();
  expect(await ui.find({ key: "review:perm" })).toBeDefined();
  expect(await ui.find({ key: "allow:perm" })).toBeUndefined();
  expect(await ui.find({ type: "Input" })).toBeUndefined();
  expect(await ui.find({ key: "tab:chat" })).toBeUndefined();
  expect(await ui.find({ key: "close" })).toBeUndefined();
  expect(state.actions).toHaveLength(0);
  await ui.unmount();
});

for (const bodyColumns of [24, 56, 86]) {
  test("Stop and Reject stay independent throughout five-row permission review at " + bodyColumns, async ($, on) => {
    const { ui, state } = await setup($, on);
    const text = "a".repeat(330) + "LAST";
    state.rows = [{ ...row, status: "needs_input", current: "Permission: write A (+1)", revision: "queue:2", pending: {
      id: "perm", kind: "permission", choices: ["allow", "reject"], text,
    } }];
    await ui.redraw({ ...inline, bodyColumns });
    await ui.press({ key });
    expect(await ui.find({ key: "allow:perm" })).toBeUndefined();
    expect(await ui.find({ key: "stop:perm" })).toBeDefined();
    expect(await ui.find({ key: "reject:perm" })).toBeDefined();
    await ui.press({ key: "review:perm" });
    let seen = "";
    for (let page = 0; page < 25; page++) {
      const lines = (await ui.find({ key: "permission-text" }))!.text.split("\n");
      expect(lines.length).toBeLessThanOrEqual(bodyColumns === 24 ? 1 : 2);
      seen += lines.join("");
      expect(await ui.find({ key: "stop:perm" })).toBeDefined();
      expect(await ui.find({ key: "reject:perm" })).toBeDefined();
      if (!await ui.find({ key: "next:perm" })) break;
      expect(await ui.find({ key: "allow:perm" })).toBeUndefined();
      await ui.press({ key: "next:perm" });
    }
    expect(seen).toBe(text);
    expect((await ui.find({ key: "allow:perm" }))?.text).toBe("Allow once");
    expect((await ui.find({ key: "stop:perm" }))?.props.hotkey).toBeUndefined();
    await ui.press({ key: "stop:perm" });
    expect(state.actions).toEqual([{ op: "stop", session: row.id, revision: "queue:2" }]);
    await ui.unmount();
  });
}

test("access override persists on list, chat and settings without send or mode changes", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  const accessWarning = "Access override: always-approve (yolo). Prompts blocked; start a new session.";
  const warning = async () => expect(await ui.find({ type: "Text", text: /Access override: always-approve/ })).toBeDefined();
  state.rows = [{ ...row, accessWarning, canSend: false }];
  await clock.advance(2000);
  await warning();
  await ui.redraw({ ...inline, bodyColumns: 56 });
  await warning();
  await ui.press({ key });
  await warning();
  for (const route of ["send:", "via:", "draft:"]) expect(await ui.find({ key: route + draftKey })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Waiting for Claude/ })).toBeUndefined();
  await ui.press({ key: "tab:settings" });
  await clock.advance(4000);
  await warning();
  expect(await ui.find({ type: "Button", text: "Change" })).toBeUndefined();
  expect(await ui.find({ key: "close" })).toBeDefined();
  expect(state.actions).toHaveLength(0);
  await ui.unmount();
});

const permissionRow: AgentRow = { ...row, status: "needs_input", canSend: false, pending: {
  id: "perm", kind: "permission", choices: ["allow", "reject"], text: "Read file?",
} };

for (const outcome of ["Stop refused", "Stop unknown", "Cancel requested", "Connection reset"]) {
  test("permission shows " + outcome + " without leaking errors or resending on Back", async ($, on) => {
    const { ui, state, clock } = await setup($, on);
    state.rows = [permissionRow];
    if (outcome === "Stop refused") state.error = "No active turn.";
    if (outcome === "Stop unknown") state.stopResult = '{"ok":true,"reset":"not a flag"}';
    if (outcome === "Connection reset") state.stopResult = '{"ok":true,"reset":true}';
    await ui.redraw(inline);
    await ui.press({ key });
    await ui.press({ key: "stop:perm" });
    await ui.press({ key });
    await ui.press({ key });
    expect(await ui.find({ type: "Text", text: outcome })).toBeDefined();
    expect(await ui.find({ type: "Text", text: /private-host-error/ })).toBeUndefined();
    expect(await ui.find({ key: "allow:perm" })).toBeUndefined();
    if (state.error) {
      await ui.press({ key: "review:perm" });
      expect(await ui.find({ key: "allow:perm" })).toBeDefined();
    } else {
      const before = state.lists;
      await ui.press({ key: "check-stop:perm" });
      expect(state.lists).toBe(before + 1);
      expect(await ui.find({ type: "Text", text: "Still pending" })).toBeDefined();
      await ui.press({ key: "stop:perm" });
      expect(state.actions).toHaveLength(1);
    }
    await clock.advance(500);
    await ui.press({ key: "stop:perm" });
    expect(state.actions).toHaveLength(2);
    expect(state.direct).toHaveLength(0);
    state.rows = [{ ...permissionRow, revision: "new", pending: { ...permissionRow.pending!, id: "new" } }];
    await clock.advance(2000);
    expect(await ui.find({ key: "allow:new" })).toBeUndefined();
    await ui.press({ key: "review:new" });
    expect(await ui.find({ key: "allow:new" })).toBeDefined();
    await ui.unmount();
  });
}

for (const reload of [true, false]) test("lost Stop stays unknown after a late receipt · reload " + reload, async ($, on) => {
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  let started!: () => void, finish!: () => void;
  const pending = new Promise<void>(resolve => { started = resolve; });
  const stall = new Promise<void>(resolve => { finish = resolve; });
  const { ui, state, clock } = await setup($, on, () => { started(); return stall; });
  state.rows = [permissionRow, { ...permissionRow, instance: "second", id: "other" }];
  await ui.press({ key });
  const press = ui.press({ key: "stop:perm" });
  await pending;
  try {
    expect(await ui.find({ type: "Text", text: "Stopping…" })).toBeDefined();
    expect(await ui.find({ key: "stop:perm" })).toBeUndefined();
    expect(await ui.find({ key: "allow:perm" })).toBeUndefined();
    await ui.press({ key });
    await ui.press({ key: "row:other" });
    await ui.press({ key: "review:perm" });
    expect(await ui.find({ key: "allow:perm" })).toBeDefined();
    await ui.press({ key: "row:other" });
    await ui.press({ key });
    if (reload) await $.session.start({ isInteractive: true, surface: "terminal", cwd: "/" });
    else await clock.advance(166000);
  } finally { finish(); await press; }
  expect(await ui.find({ type: "Text", text: "Stop unknown" })).toBeDefined();
  state.offline = true;
  await ui.press({ key: "check-stop:perm" });
  expect(await ui.find({ key: "stop:perm" })).toBeUndefined();
  state.offline = false;
  await clock.advance(2000);
  expect(await ui.find({ key: "check-stop:perm" })).toBeDefined();
  expect(state.actions).toHaveLength(1);
  await ui.unmount();
});

for (const waiting of [false, true]) test("a blocked create cannot hide another turn or steal its selection · permission " + waiting, async ($, on) => {
  let started!: () => void, finish!: () => void, first = true;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const stall = new Promise<void>(resolve => { finish = resolve; });
  const { ui, state, clock } = await setup($, on, async () => {
    if (first) { first = false; started(); await stall; }
  });
  state.rows = [{ ...(waiting ? permissionRow : row), id: "other", instance: "peer", revision: "peer:1", status: waiting ? "needs_input" : "running" }];
  await ui.press({ key: "new" });
  await ui.press({ key: "review-idle" });
  const launch = ui.press({ key: "start" });
  await ready;
  try {
    await clock.advance(2000);
    await ui.press({ key: "row:other" });
    expect(await ui.find({ key: "start" })).toBeUndefined();
    await ui.press({ key: waiting ? "stop:perm" : "busy-stop" });
    expect(state.actions[1]).toEqual({ op: "stop", session: "other", revision: "peer:1" });
  } finally { finish(); await launch; }
  expect(state.actions).toHaveLength(2);
  expect(await ui.find({ key: "row:other" })).toBeDefined();
  expect(await ui.find({ key: "row:agent-session" })).toBeUndefined();
  await ui.unmount();
});

test("retired Stop receipts do not exhaust the next session", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  state.rows = [permissionRow];
  await ui.press({ key });
  for (let i = 0; i < 66; i++) {
    state.rows = [{ ...permissionRow, revision: "turn:" + i, pending: { ...permissionRow.pending!, id: "p" + i } }];
    await clock.advance(2000);
    await ui.press({ key: "stop:p" + i });
    expect(state.actions).toHaveLength(i + 1);
  }
  await ui.unmount();
});

test("unclassified MCP failures cannot restore Allow or echo a provider error", async ($, on) => {
  const { ui, state } = await setup($, on);
  state.rows = [permissionRow];
  state.error = "private-host-error";
  await ui.press({ key });
  await ui.press({ key: "stop:perm" });
  expect(await ui.find({ type: "Text", text: "Stop unknown" })).toBeDefined();
  expect(await ui.find({ key: "allow:perm" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /private-host-error/ })).toBeUndefined();
  await ui.unmount();
});

for (const turn of ["permission", "running", "reset"]) test("Stop outcome survives a refresh retiring the turn · " + turn, async ($, on) => {
  let started!: () => void, finish!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const stall = new Promise<void>(resolve => { finish = resolve; });
  const { ui, state, clock } = await setup($, on, () => { started(); return stall; });
  const permission = turn === "permission";
  state.rows = [permission ? permissionRow : { ...row, status: "running", canSend: false }];
  state.stopResult = JSON.stringify({ ok: true, reset: turn === "reset" });
  await ui.press({ key });
  const press = ui.press({ key: permission ? "stop:perm" : "stop-chat" });
  await ready;
  try { state.rows = [{ ...row, revision: "done" }]; await clock.advance(2000); }
  finally { finish(); await press; }
  expect(state.toasts.join(" ")).toContain(turn === "reset" ? "Connection reset" : "Cancel requested");
  expect(await ui.find({ key: "stop-chat" })).toBeUndefined();
  await ui.unmount();
});

test("Chat Check cannot double-click Retry Stop", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  state.rows = [{ ...row, status: "running", canSend: false }];
  state.stopResult = "?";
  await ui.press({ key });
  await ui.press({ key: "stop-chat" });
  await ui.press({ key: "check-stop-chat" });
  await ui.press({ key: "stop-chat" });
  expect(state.actions).toHaveLength(1);
  await clock.advance(450);
  await ui.press({ key: "stop-chat" });
  expect(state.actions).toHaveLength(2);
  await ui.unmount();
});

test("a refused Stop does not mask a subsequent lost answer", async ($, on) => {
  const { ui, state } = await setup($, on);
  state.rows = [permissionRow];
  state.error = "No active turn.";
  state.replyUnknown = true;
  await ui.redraw(inline);
  await ui.press({ key });
  await ui.press({ key: "stop:perm" });
  await ui.press({ key: "reject:perm" });
  expect(await ui.find({ type: "Text", text: /Reply unknown/ })).toBeDefined();
  expect(await ui.find({ key: "allow:perm" })).toBeUndefined();
  expect(await ui.find({ key: "reject:perm" })).toBeUndefined();
  expect(state.direct).toHaveLength(1);
  await ui.unmount();
});

test("Diagnostics checks PATH only on click, discards extra fields and retires results on replacement", async ($, on) => {
  let calls = 0;
  on("mcp.call", { tool: "agent_check" }, () => {
    calls++;
    const checks = ["codex", "grok", "pi", "opencode", "agy", "muse"].map(agent => ({ agent, status: "found", path: "/private/secret" }));
    return { value: { isError: false, content: [{ type: "text", text: JSON.stringify({ checks }) }] } };
  });
  const { ui, manager, clock, state } = await setup($, on);
  if (await ui.find({ key: "agent-tools" })) await ui.press({ key: "agent-tools" });
  await ui.press({ key: "diagnostics" });
  await clock.advance(4000);
  expect(calls).toBe(0);
  await ui.press({ key: "check-clis" });
  await clock.advance(4000);
  expect(calls).toBe(1);
  expect(await ui.find({ type: "Text", text: /PATH only · login not checked/ })).toBeDefined();
  expect(await ui.findAll({ type: "Text", text: /CLI found/ })).toHaveLength(6);
  expect(await ui.find({ type: "Text", text: /private|secret|Review|agent-session/ })).toBeUndefined();
  await ui.redraw(inline);
  await ui.press({ key: "diagnostics-more" });
  expect(await ui.find({ key: "retry-list" })).toBeDefined();
  manager.server = "replacement";
  await clock.advance(2000);
  expect(await ui.find({ type: "Text", text: /CLI found/ })).toBeUndefined();
  await ui.press({ key: "diagnostics-back" });
  expect(state.actions).toHaveLength(0);
  expect(state.direct).toHaveLength(0);
  await ui.unmount();
});
