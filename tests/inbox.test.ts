import { expect, mock, test, type Engine } from "claude-code/testing";
import type { AgentInfo, On } from "claude-code";
import { browser, sameTarget, sessions } from "../hooks/session-list";
import { dockRows, paneAt } from "./dock-rows";
import { installChecked } from "./installed";
import type { AgentRow, Manager } from "../types";

const pane = paneAt(46, 17);
const inline = { ...pane.props, bodyColumns: 24, placement: "inline", scroll: { offset: 0, bodyRows: 5 } } as const;
const manager: Manager = {
  protocol: "manager-v1", server: "11111111-1111-4111-8111-111111111111", history: [],
  catalog: [{ agent: "alpha", sandbox: "strict", sandboxes: ["strict"], policy: "Inspect" }],
};
const acp: AgentRow = { id: "original", instance: "session-a", alias: "Review", agent: "alpha", status: "running", seconds: 22,
  owner: "user", sandbox: "strict", cwd: "/repo", transcript: "/log", current: "Checking tests", recent: [],
  telemetry: { events: [{ at: 1500, text: "Read file" }] } };
const request: AgentRow = { ...acp, id: "asking", instance: "session-b", status: "needs_input", requestKind: "permission",
  alias: "Audit", current: "Permission requested" };
const native = { id: "task-one", status: "running", taskStatus: "running", startTime: 10, type: "Explore", kind: "local_agent",
  description: "private description", label: "private label", cwd: "/repo" } as AgentInfo;
const worker = "22222222-2222-4222-8222-222222222222";
const boardKey = "worker:demo:3:" + worker;
const nativeKey = "native:10:task-one";

async function setup($: Engine, on: On, rows: AgentRow[], agents: AgentInfo[] = [], board = false) {
  const clock = mock.clock(on);
  const s = { rows, agents, offline: false, boardOffline: false, commands: [] as string[], writes: [] as string[],
    focus: [] as string[], toasts: [] as string[], reads: [] as string[], collision: false, nativeReads: 0, limits: 0, board, slug: "demo", cwd: "/repo",
    stallNative: undefined as (() => Promise<void>) | undefined, stallBoard: undefined as (() => Promise<void>) | undefined };
  on("ui.focus", { plugin: "*" }, (_, e) => { if (e.element) s.focus.push(e.element); return {}; });
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  on("ui.toast", (_, e) => { s.toasts.push(e.text); return { value: undefined }; });
  on("session.model", () => ({ value: "main-model" }));
  on("session.usage", () => ({ value: { startedAt: 1, context: { window: 100000, tokens: 42000, percent: 42 }, rateLimits: [] } }));
  on("session.cwd", () => ({ value: s.cwd }));
  on("agent.list", async () => {
    s.nativeReads++;
    if (s.offline) throw new Error("private error");
    const value = s.agents;
    await s.stallNative?.();
    return { value };
  });
  on("agent.limits", () => { s.limits++; return { value: { concurrent: 20, depth: 3, isBackgroundEnabled: true } }; });
  on("command.list", () => ({ value: [{ name: "tasks", description: "Tasks", source: s.collision ? "plugin" : "builtin" }] }));
  on("command.run", { command: "tasks" }, (_, e) => { s.commands.push(e.command); return {}; });
  on("state.get", { key: "teamAlert" }, () => ({ value: { version: 1, value: { shape: "team-alert-1", value: { enabled: s.board, unread: 0 } } } }));
  on("mcp.call", async (_, e) => {
    if (e.tool === "agent_list") {
      s.reads.push(e.tool);
      const sessions = s.rows.map(r => r.id !== e.args.detail ? r : { ...r, revision: r.instance + ":1",
        ...(r.requestKind && { pending: { id: "perm", kind: "permission", choices: ["reject"], text: "Restricted request" } }) });
      return { value: { isError: false, content: [], structuredContent: { panelProtocol: "intent-v1", sessions, manager } } };
    }
    if (e.tool === "agent_check") {
      s.reads.push(e.tool);
      return { value: { isError: true, content: [] } };
    }
    if (e.tool === "team_view") {
      s.reads.push(e.tool);
      if (s.boardOffline) throw new Error("private board error");
      const current = { board: s.slug, epoch: 3, revision: 1, cwd: s.cwd, mode: "owner", latest: 0, unread: 0, workerCount: 1 };
      const pool = { rows: [{ instance: worker, agent: "grok", state: "running", task: 12, promptId: manager.server, deadline: 10000 }] };
      const data = { current, pool, tasks: [], events: [], watches: [], dependents: [], impact: [], more: false, next: 0 };
      await s.stallBoard?.();
      return { value: { isError: false, content: [{ type: "text", text: JSON.stringify(data) }] } };
    }
    s.writes.push(e.tool);
    return { value: { isError: true, content: [] } };
  });
  const refresh = () => $.command.run({ command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  await refresh();
  const ui = await $.ui.mount(pane);
  const press = (key: string) => ui.press({ key });
  const labels = async () => (await ui.findAll({ type: "Text" })).map(n => n.text).join(" ");
  return { ui, s, clock, press, labels, refresh };
}

test("Session Log formats agy telemetry independently of Activity and keeps other vendors literal", async ($, on) => {
  const query = '"push" OR "inject" background jobs';
  const title = JSON.stringify(query) + " on Web";
  const clipped = ("✓ " + JSON.stringify(query + " more".repeat(50)) + " on Web").slice(0, 180);
  const { ui, press } = await setup($, on, [
    { ...acp, agent: "agy", alias: "research", recent: [], telemetry: { events: [
      { at: 1000, text: "✓ " + title }, { at: 2000, text: "✗ " + title }, { at: 2500, text: clipped },
    ] } },
    { ...acp, agent: "muse", id: "other", instance: "other", telemetry: { events: [{ at: 3000, text: "✓ " + title }] } },
  ]);
  await press("agent-tools");
  await press("inbox-metrics");
  expect(await ui.find({ type: "Text", text: "SESSION LOG" })).toBeDefined();
  for (const text of ["✓ Web · " + query, "✗ Web · " + query, "✓ " + title]) {
    expect(await ui.find({ type: "Text", text })).toBeDefined();
  }
  expect(await ui.find({ type: "Text", text: /^✓ "push" OR "inject" background jobs more .*…$/ })).toBeDefined();
  expect(await ui.findAll({ type: "Text", text: /^\d\d:\d\d:\d\d$/ })).toHaveLength(4);
  await ui.unmount();
});

test("Session cards open the right owner; workers never inherit ACP review", async ($, on) => {
  const { ui, press, s, labels } = await setup($, on, [acp, request], [native], true);
  expect(await labels()).not.toContain("private");
  expect((await ui.find({ key: "row:asking" }))?.text).toContain("▌");
  expect((await ui.find({ key: "row:asking" }))?.text).toContain("! Permission");
  expect((await ui.find({ key: "inspect:" + boardKey }))?.text).toContain("View worker");
  expect((await ui.find({ key: "row:asking" }))?.text).toContain("Review");
  expect(await ui.find({ key: "reject:perm" })).toBeUndefined();
  await press("inspect:" + boardKey);
  expect(await labels()).toContain("Task #12");
  expect(await labels()).toContain("Board-owned");
  expect(await ui.find({ key: "row:asking" })).toBeUndefined();
  expect(await ui.find({ key: "inbox-tasks" })).toBeUndefined();
  expect(await ui.find({ key: "inbox-map:" + boardKey })).toBeDefined();
  await press("inbox-back");
  expect(s.reads.sort()).toEqual(["agent_list", "team_view"]);
  await press("row:asking");
  expect(s.focus).toEqual([]);
  expect(await ui.find({ key: "reject:perm" })).toBeDefined();
  expect(await ui.find({ key: "allow:perm" })).toBeUndefined();
  expect(s.writes).toHaveLength(0);
  await ui.unmount();
});

test("Concurrent requests retain direct access to the second guarded review", async ($, on) => {
  const other = { ...request, id: "other", instance: "session-c" };
  const { ui, press, s } = await setup($, on, [request, other, acp]);
  await press("session-asks");
  expect(await ui.find({ key: "row:original" })).toBeUndefined();
  expect(await ui.find({ key: "reject:perm" })).toBeUndefined();
  await press("row:other");
  expect(await ui.find({ key: "reject:perm" })).toBeDefined();
  expect(await ui.find({ key: "allow:perm" })).toBeUndefined();
  expect(await ui.find({ key: "row:asking" })).toBeUndefined();
  expect(s.writes).toHaveLength(0);
  await ui.unmount();
});

test("Claude-only session uses Map or the built-in /tasks; never invokes a conflicting command", async ($, on) => {
  const { ui, press, s, labels } = await setup($, on, [], [native]);
  await press("inspect:" + nativeKey);
  expect(await labels()).toContain("Claude background");
  expect(await labels()).not.toContain("No agents");
  expect(await ui.find({ type: "Input" })).toBeUndefined();
  s.collision = true;
  await press("inbox-tasks");
  expect(s.commands).toHaveLength(0);
  expect(s.toasts.at(-1)).toContain("/tasks");
  s.collision = false;
  await press("inbox-tasks");
  expect(s.commands).toEqual(["tasks"]);
  expect(s.limits).toBe(0);
  expect(s.reads).toEqual(["agent_list"]);
  await press("inbox-map:" + nativeKey);
  expect(s.limits).toBe(1);
  expect(await labels()).toContain("Explore");
  expect(await ui.find({ key: "member-back" })).toBeDefined();
  expect(await ui.find({ key: "inspect:" + nativeKey })).toBeUndefined();
  expect(s.writes).toHaveLength(0);
  await ui.unmount();
});

test("stalled host usage cannot hide live agents or delay the next refresh", async ($, on) => {
  const clock = mock.clock(on);
  let started!: () => void;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { started = resolve; });
  const stall = new Promise<void>(resolve => { release = resolve; });
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  on("session.model", () => ({ value: "test-main" }));
  on("session.usage", async () => {
    started();
    await stall;
    return { value: { startedAt: 1, context: { window: 100000 }, rateLimits: [] } };
  });
  on("mcp.call", { tool: "agent_list" }, () => ({ value: { content: [], isError: false, structuredContent: {
    panelProtocol: "intent-v1", sessions: [acp], manager,
  } } }));
  const opening = $.command.run({ command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  await pending;
  await clock.advance(1000);
  await opening;
  const ui = await $.ui.mount({ ...pane, props: { ...pane.props, scroll: { offset: 0, bodyRows: 26 } } });
  expect(await ui.find({ key: "row:" + acp.id })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /test-main/ })).toBeUndefined();
  await ui.press({ key: "agent-tools" });
  release();
  await clock.advance(2000);
  expect(await ui.find({ type: "Text", text: /test-main/ })).toBeDefined();
  await ui.unmount();
});

test("An open agent survives regrouping but a recycled ID cannot inherit its detail", async ($, on) => {
  const { ui, press, s, clock, labels } = await setup($, on, [request, acp]);
  await press("row:original");
  s.rows = [{ ...acp, status: "done", current: "", stop: "end_turn" }, request];
  await clock.advance(2000);
  expect(await ui.find({ key: "tab:settings" })).toBeDefined();
  expect(await ui.find({ key: "row:asking" })).toBeUndefined();
  s.rows = [{ ...acp, instance: "replacement" }, request];
  await clock.advance(2000);
  expect(await labels()).toContain("Session closed or replaced");
  expect(await ui.find({ key: "tab:settings" })).toBeUndefined();
  expect(await ui.find({ key: "row:asking" })).toBeDefined();
  await press("row:original");
  expect(await ui.find({ key: "tab:settings" })).toBeDefined();
  expect(s.writes).toHaveLength(0);
  await ui.unmount();
});

test("A failed roster source is not an empty session; quick launch remains available", async ($, on) => {
  const { ui, press, s, clock, labels } = await setup($, on, [], [], true);
  s.offline = s.boardOffline = true;
  await clock.advance(2000);
  expect(await labels()).toContain("Claude bg unavailable");
  expect(await labels()).toContain("Workers unavailable");
  expect(await labels()).not.toContain("No sessions yet");
  expect(await labels()).not.toContain("private");
  await press("agent-tools");
  await press("quick:alpha");
  expect(await ui.find({ key: "new-prompt" })).toBeDefined();
  expect(s.writes).toHaveLength(0);
  await ui.unmount();
});

for (const [bodyColumns, bodyRows, count] of [[48, 17, 4], [66, 25, 12]] as const) {
  test("More and Resize fit beside recent sessions at " + bodyColumns + "×" + bodyRows, async ($, on) => {
    const rows = Array.from({ length: count - 1 }, (_, i) => ({ ...acp, id: "work-" + i, instance: "run-" + i }));
    const { ui } = await setup($, on, [request, ...rows]);
    await ui.redraw({ ...pane.props, bodyColumns, scroll: { offset: 0, bodyRows } });
    expect(await ui.find({ key: "agent-tools" })).toBeDefined();
    expect(await ui.find({ key: "resize" })).toBeDefined();
    expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(bodyRows);
    await ui.unmount();
  });
}

test("Empty Sessions offers Team and launch without auto-starting", async ($, on) => {
  const { ui, press, s, labels } = await setup($, on, []);
  expect(await labels()).toContain("No sessions yet");
  expect(await ui.find({ key: "plan-roles" })).toBeDefined();
  expect(await ui.find({ key: "quick:alpha" })).toBeUndefined();
  expect(await ui.find({ key: "inbox-metrics" })).toBeUndefined();
  await press("agent-tools");
  expect(await ui.find({ key: "quick:alpha" })).toBeDefined();
  expect(s.limits).toBe(0);
  await press("plan-roles");
  expect(s.limits).toBe(1);
  expect(await ui.find({ key: "map-goal" })).toBeDefined();
  expect(s.writes).toHaveLength(0);
  await ui.unmount();
});

test("24×5 retains warnings, mouse paging, usage and launch without routing Claude to ACP", async ($, on) => {
  const { ui, s, press, labels } = await setup($, on, [{ ...acp, alias: "界é".repeat(30), accessWarning: "Access changed" }], [native]);
  await ui.redraw(inline);
  expect(await labels()).toContain("Access changed");
  expect((await ui.find({ key: "row:original" }))!.text.length).toBeLessThanOrEqual(24);
  await press("all");
  await press("inbox-next");
  await press("inspect:" + nativeKey);
  expect(await ui.find({ key: "inbox-tasks" })).toBeDefined();
  expect(await ui.find({ key: "row:original" })).toBeUndefined();
  await press("inbox-back");
  await press("inbox-prev");
  expect(await ui.find({ key: "row:original" })).toBeDefined();
  await press("inbox-back");
  await press("agent-tools");
  await press("inbox-metrics");
  expect(await labels()).toContain("main-model");
  expect(await labels()).toContain("Read file");
  await press("inbox-metrics");
  await press("inbox-quick");
  expect(await ui.find({ key: "quick:alpha" })).toBeDefined();
  expect(await labels()).not.toContain("main-model");
  expect(s.writes).toHaveLength(0);
  await ui.unmount();
});

for (const source of ["native", "board"]) test("Slow " + source + " roster cannot delay ACP, stack reads or publish stale data", async ($, on) => {
  const board = source === "board";
  const { s, ui, refresh, clock, labels } = await setup($, on, [], board ? [] : [native], board);
  const oldKey = "inspect:" + (board ? boardKey : nativeKey);
  expect(await ui.find({ key: oldKey })).toBeDefined();
  let release!: () => void, started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const stall = new Promise<void>(resolve => { release = resolve; });
  const block = () => { started(); return stall; };
  if (board) s.stallBoard = block;
  else s.stallNative = block;
  s.rows = [request];
  const opening = refresh();
  await ready;
  try {
    await clock.advance(250);
    await opening;
    expect(await ui.find({ key: "row:asking" })).toBeDefined();
    expect(await ui.find({ key: oldKey })).toBeUndefined();
    expect(await labels()).toContain(board ? "Workers unavailable" : "Claude bg unavailable");
    s.rows = [];
    s.cwd = "/next";
    s.slug = "next";
    s.agents = board ? [] : [{ ...native, cwd: s.cwd, startTime: 20 }];
    await clock.advance(4000);
    expect(await labels()).not.toContain("No sessions yet");
    expect(await ui.find({ key: "row:asking" })).toBeUndefined();
    expect(s.reads.filter(t => t === "agent_list")).toHaveLength(4);
    expect(s.reads.filter(t => t === "team_view")).toHaveLength(board ? 2 : 0);
    expect(s.nativeReads).toBe(board ? 4 : 2);
    expect(s.limits).toBe(0);
  } finally { release(); }
  s.stallNative = s.stallBoard = undefined;
  await clock.advance(4000);
  expect(await ui.find({ key: oldKey })).toBeUndefined();
  const replacement = board ? "worker:next:3:" + worker : "native:20:task-one";
  expect(await ui.find({ key: "inspect:" + replacement })).toBeDefined();
  expect(s.writes).toHaveLength(0);
  await ui.unmount();
});

const group = (n: number) => Array.from({ length: n }, (_, i) => ({ ...acp, id: "live-" + i, instance: "run-" + i,
  alias: "Session " + i, cwd: "/work/shop" }));

test("All sessions pins page and search across detail, reordering and removal; recent changes separately", async ($, on) => {
  const rows = group(9);
  const { ui, press, s, labels, clock } = await setup($, on, rows);
  await ui.redraw({ ...pane.props, bodyColumns: 48, scroll: { offset: 0, bodyRows: 30 } });
  const cards = async () => (await ui.findAll({ type: "Button" })).filter(b => b.key?.startsWith("row:")).map(b => b.key);
  expect(await cards()).toHaveLength(4);
  await ui.redraw({ ...inline, bodyColumns: 82, scroll: { offset: 0, bodyRows: 6 } });
  expect(await cards()).toHaveLength(3);
  await press("all");
  expect(await cards()).toHaveLength(3);
  await ui.redraw({ ...pane.props, bodyColumns: 48, scroll: { offset: 0, bodyRows: 30 } });
  await press("filter:Agents");
  await ui.input({ key: "session-search", kind: "change", text: "ALPHA shop" });
  expect(await labels()).toContain("1–6 of 9");
  await press("inbox-next");
  expect(await cards()).toEqual(["row:live-6", "row:live-7", "row:live-8"]);
  await press("row:live-7");
  expect(await ui.find({ key: "tab:settings" })).toBeDefined();
  s.rows = rows.slice(1).reverse();
  await press("row:live-7");
  expect((await ui.find({ key: "session-search" }))?.props.value).toBe("ALPHA shop");
  expect(await cards()).toEqual(["row:live-6", "row:live-7", "row:live-8"]);
  s.rows = [request, ...s.rows];
  await clock.advance(2000);
  expect(await cards()).toEqual(["row:live-6", "row:live-7", "row:live-8"]);
  await press("session-reset");
  await press("filter:Asks");
  expect(await cards()).toEqual(["row:asking"]);
  await press("inbox-back");
  expect((await cards())[0]).toBe("row:live-7");
  expect(s.writes).toHaveLength(0);
  await ui.unmount();
});

test("Opening /shipgang with no ACP sessions discovers native and Orca rows once, without sending", async ($, on) => {
  mock.store(on, installChecked);
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("command.register", () => ({ value: { command: "shipgang" } }));
  const local = { name: "Review", ref: "bbccee", status: "idle" };
  const running = { name: "Review", cli: "agy", id: worker, route: "orca", pin: "a".repeat(24) };
  let nativeReads = 0, scans = 0, sends = 0;
  on("tool.call", { tool: "ListAgents" }, () => {
    nativeReads++;
    return { result: { listing: "", sections: [{ kind: "sessions", total: 1, rows: [local] }] } };
  });
  on("process.run", (_, e) => {
    expect(e.argv.slice(2)).toEqual(["running", "auto"]);
    scans++;
    return { value: { exitCode: 0, stdout: JSON.stringify({ sessions: scans === 1 ? [running] : [], unavailable: [] }),
      stderr: "", isStdoutTruncated: false, isStderrTruncated: false } };
  });
  on("session.send", () => { sends++; return { isDelivered: true }; });
  const { ui, press, clock, s, refresh } = await setup($, on, []);
  await $.session.start({ isInteractive: true, surface: "terminal", cwd: "/" });
  await refresh();
  await clock.advance(1);
  const peer = "inspect:peer:Review [bbccee]";
  const terminal = "inspect:terminal:orca:agy:" + worker + ":" + running.pin;
  expect(await ui.find({ key: peer })).toBeDefined();
  expect(await ui.find({ key: terminal })).toBeDefined();
  await press("all");
  await clock.advance(4000);
  expect([nativeReads, scans]).toEqual([1, 1]);
  await press("session-refresh");
  expect(await ui.find({ key: terminal })).toBeUndefined();
  expect(await ui.find({ key: peer })).toBeDefined();
  expect([nativeReads, scans, sends]).toEqual([2, 2, 0]);
  expect(s.focus).toEqual(["session-search"]);
  expect(s.writes).toHaveLength(0);
  await ui.unmount();
});

test("Search and filter reuse known terminal routes and exact native addresses without discovery or dispatch", async ($, on) => {
  const local = { name: "Review", ref: "bbccee", status: "idle" };
  const running = { name: "Review", cli: "agy", id: worker, route: "orca", pin: "b".repeat(24) };
  const peers = { items: [{ ...local, ref: "aabbcc" }, local], running: [running], scanIssue: "partial" };
  on("state.get", { key: "peers" }, () => ({ value: { version: 1, value: { shape: "peers-1", value: peers } } }));
  let calls = 0;
  mock.store(on, {});
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("tool.call", { tool: "ListAgents" }, () => { calls++; return { deny: "No discovery" }; });
  on("session.send", () => { calls++; return { isDelivered: true }; });
  const { ui, press, labels, s } = await setup($, on, [request, acp], [native], true);
  await $.session.start({ isInteractive: true, surface: "terminal", cwd: "/" });
  await ui.redraw({ ...inline, bodyColumns: 82, scroll: { offset: 0, bodyRows: 6 } });
  await press("all");
  await press("filter:Workers");
  expect((await ui.find({ key: "inspect:" + boardKey }))?.text).toContain("View worker");
  expect(await ui.find({ key: "row:asking" })).toBeUndefined();
  await press("filter:Terminals");
  await ui.input({ key: "session-search", text: "agy 2222", kind: "change" });
  expect(await labels()).toContain("Partial");
  const terminal = "inspect:terminal:orca:agy:" + worker + ":" + running.pin;
  expect((await ui.find({ key: terminal }))?.text).toContain("Review invite");
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(6);
  await press(terminal);
  expect(await labels()).toContain("Review");
  expect(await ui.find({ key: "connect-peer" })).toBeDefined();
  expect(await ui.find({ key: "session-search" })).toBeUndefined();
  await press("inspect-back");
  expect((await ui.find({ key: "session-search" }))?.props.value).toBe("agy 2222");
  await ui.input({ key: "session-search", text: "review bbccee", kind: "change" });
  await press("inspect:peer:Review [bbccee]");
  expect(await ui.find({ key: "peer:Review [bbccee]" })).toBeDefined();
  expect(await ui.find({ key: "peer:Review [aabbcc]" })).toBeUndefined();
  await press("back");
  expect((await ui.find({ key: "session-search" }))?.props.value).toBe("review bbccee");
  expect(s.writes).toHaveLength(0);
  expect(calls).toBe(0);
  expect(s.focus).toEqual(["session-search", "peer:Review [bbccee]"]);
  await ui.unmount();
});

test("Wheel and paging preserve a live anchor without repeating a short final page", () => {
  const rows = sessions({ shown: true, rows: group(12) }, { items: [] }, true);
  const state = browser();
  state.begin("All", rows);
  expect(state.page(rows, 6).start).toBe(0);
  state.move(1);
  expect(state.page(rows, 6).start).toBe(1);
  state.turn(1);
  expect(state.page(rows, 6).slice).toEqual(rows.slice(7));
  state.move(-1);
  expect(state.page(rows, 6).start).toBe(6);
  state.move(1);
  expect(state.page(rows, 2).slice).toEqual(rows.slice(6, 8));
  state.move(-1);
  expect(state.page(rows, 2).slice).toEqual(rows.slice(5, 7));
  state.move(99);
  expect(state.page(rows, 2).slice).toEqual(rows.slice(10));
  state.change("Agents", "no match");
  expect(state.page(rows, 2).slice).toHaveLength(0);
  state.change("Agents", "");
  expect(state.page(rows, 2).start).toBe(0);
});

test("Asks exclude Board input and blocked questions; stale route pins never match", () => {
  const question: AgentRow = { ...acp, status: "needs_input", requestKind: "question" };
  const blocked = { ...question, id: "blocked", instance: "other", accessWarning: "Access changed" };
  const view = { shown: true, rows: [request, question, blocked],
    roster: { workers: [{ key: boardKey, name: "grok · 22222222", branch: "", detail: "Task #12", state: "needs_input" }] } };
  const running = { id: worker, cli: "codex", name: "First", route: "queue" as const, pin: "one" };
  const rows = sessions(view, { items: [], running: [running] }, true);
  const state = browser();
  state.begin("Asks", []);
  expect(state.page(rows, 6).slice.map(row => row.status)).toEqual(["! Permission", "? Question"]);
  const changed = sessions(view, { items: [], running: [{ ...running, pin: "two" }] }, true);
  expect(sameTarget(rows.at(-1)!, changed.at(-1)!)).toBe(false);
  expect(rows.find(row => row.key === boardKey)?.action).toBe("View worker");
});
