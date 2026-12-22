import { expect, mock, test, type Engine } from "claude-code/testing";
import { paneAt } from "./dock-rows";
import { openBoard, reply, stallRead } from "./board-entry";
import type { On } from "claude-code";
import type { TeamControl, TeamEvent, TeamQuery, TeamSnapshot, TeamSummary, TeamTask } from "../types";

const pane = paneAt(46, 26);
const inline = { ...pane.props, bodyColumns: 24, placement: "inline", scroll: { offset: 0, bodyRows: 5 } } as const;
const intent = "33333333-3333-4333-8333-333333333333";
const ref = { board: "project-1", epoch: 2, revision: 7 };
const owner: TeamSummary = { ...ref, cwd: "/repo", mode: "owner", unread: 1, latest: 9 };
const task: TeamTask = {
  id: 4, title: "Integration", brief: "Work externally", criteria: "Checks pass", depends: [2, 3], missing: [3],
  state: "waiting", revision: 6, generation: 0, attempt: 0, priority: 1, owner: "", reason: "", evidence: "",
};
const message: TeamEvent = { kind: "message.received", seq: 9, actor: "claude", at: 5000, revision: 7, body: "Inbox only", read: false };

async function setup($: Engine, on: On, mode: TeamSummary["mode"] | "none" = "owner", cwd = owner.cwd) {
  const clock = mock.clock(on);
  const data: TeamSnapshot = { current: mode === "none" ? undefined : { ...owner, mode }, tasks: [{ ...task }], events: [message],
    watches: [], more: false, next: 1, dependents: [5], impact: [5, 6] };
  const state = { shown: true, focus: [] as string[], probes: 0, lookups: [] as unknown[], history: { found: false } as object, dropped: false, cancelled: false, controls: [] as TeamControl[], queries: [] as TeamQuery[], proof: "", badProof: false,
    error: "", invalid: false, stall: undefined as Promise<void> | undefined, started: () => {} };
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.focus", { plugin: "*" }, (_, e) => { if (e.element) state.focus.push(e.element); return {}; });
  on("ui.panes", () => ({ value: state.shown ? [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] : [] }));
  on("session.cwd", () => ({ value: cwd }));
  on("session.model", () => ({ value: "test-main" }));
  on("session.usage", () => ({ value: { startedAt: 1, context: { window: 100000 }, rateLimits: [] } }));
  on("process.run", (_, e) => {
    expect(e.argv[1]).toMatch(/\/dist\/intent\.mjs$/);
    state.proof = String(e.init?.stdin);
    return { value: { exitCode: 0, stdout: state.badProof ? "" : intent, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } };
  });
  on("mcp.call", async (_, e) => {
    if (e.tool === "agent_list") return { value: { isError: false, content: [], structuredContent: { panelProtocol: "intent-v1", sessions: [] } } };
    if (e.tool === "team_status") {
      if (e.args.lookup) { state.lookups.push(e.args.lookup); return reply(JSON.stringify(state.history)); }
      if (e.args.recovery) return reply(JSON.stringify({ board: ref.board, selection: intent }));
      state.probes++;
      return reply(JSON.stringify({ ...data.current, enabled: !!data.current, unread: data.current?.unread ?? 0 }));
    }
    if (e.tool === "team_view") {
      state.queries.push(e.args as TeamQuery);
      const result = reply(state.invalid ? "{}" : JSON.stringify(data));
      if (state.stall) { state.started(); await state.stall; }
      return result;
    }
    expect(e.tool).toBe("team_control");
    expect(e.args.intent).toBe(intent);
    expect(state.proof).toBe(JSON.stringify({ payload: "team-v1:" + e.args.payload }));
    const control: TeamControl = JSON.parse(String(e.args.payload));
    state.controls.push(control);
    if (state.error) return reply(state.error, true);
    if (control.op === "open" || control.op === "create") data.current = { ...owner, mode: control.op === "create" ? "owner" : "pending" };
    if (control.op === "confirm") data.current = { ...owner, epoch: owner.epoch + 1 };
    if (control.op === "detach") { state.invalid = false; data.current = undefined; }
    if (control.op === "leave") data.current = undefined;
    if (control.op === "reconcile" && state.cancelled) return reply(JSON.stringify({ ok: true, stored: false }));
    if (control.op === "reconcile") return reply(JSON.stringify({ ok: true, stored: true, seq: 42, ...(control.action.op === "plan" && { task: 5 }) }));
    if (control.op === "apply") {
      expect(control.requestId).toMatch(/^[0-9a-f-]{36}$/);
      expect(control.revision).toBe(data.current?.revision);
      const action = control.action;
      if (action.op === "subscribe" && data.rules) {
        data.rules.version++;
        data.rules.topics = action.enabled ? [...data.rules.topics, action.topic] : data.rules.topics.filter(t => t !== action.topic);
      } else if (!["watch", "unwatch", "message", "ack", "checkpoint"].includes(action.op)) data.current!.revision++;
      if (state.dropped) return reply("missing receipt");
      if (control.action.op === "watch") data.watches = [control.action.id];
      if (control.action.op === "unwatch") data.watches = [];
    }
    return reply('{"ok":true}');
  });
  await $.command.run({ command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  const ui = await $.ui.mount(pane);
  await openBoard(ui);
  const click = (key: string) => ui.press({ key: "team-" + key });
  const type = (key: string, text: string) => ui.input({ key: "team-" + key, text, kind: "change" });
  const actions = () => state.controls.flatMap(c => c.op === "apply" ? [c.action] : []);
  return { ui, state, data, clock, click, type, actions };
}

test("board shows the active tab, clips list labels and gives task details the full width", async ($, on) => {
  const { ui, data, click } = await setup($, on);
  const title = "x".repeat(247);
  data.tasks = [{ ...task, title, owner: "QA", priority: 8 }];
  await click("refresh");
  expect(await ui.find({ type: "Text", text: "›Tasks" })).toBeDefined();
  const frames = async () => (await ui.findAll({ type: "Box" })).filter(b => b.props.borderStyle);
  for (const props of [inline, { ...pane.props, scroll: { offset: 0, bodyRows: 17 } }]) {
    await ui.redraw(props);
    const label = (await ui.find({ key: "team-task:4" }))?.text ?? "";
    expect(label).toMatch(/#4 x+…/);
    expect(label.length <= (props.bodyColumns - 2) * (props.placement === "dock" ? 2 : 1)).toBe(true);
  }
  expect(await ui.find({ key: "plan-roles" })).toBeDefined();
  await click("task:4");
  expect(await frames()).toHaveLength(0);
  expect(await ui.find({ type: "Text", text: "#4 " + title })).toBeDefined();
  await ui.unmount();
});

test("Team refreshes on revision changes and counts unread after the pane closes without opening a turn", async ($, on) => {
  const { ui, clock, state, data, click, type } = await setup($, on);
  await click("new");
  await type("title", "local draft");
  await clock.advance(5000);
  expect(state.queries).toHaveLength(1);
  data.current!.revision++;
  await clock.advance(5000);
  expect(state.queries).toHaveLength(2);
  expect((await ui.find({ key: "team-title" }))?.props.value).toBe("local draft");
  expect(state.focus).toEqual(["team-title"]);
  await ui.unmount();
  state.shown = false;
  data.current!.unread = 7;
  data.current!.revision++;
  await clock.advance(10000);
  expect(state.probes).toBe(4);
  expect(state.queries).toHaveLength(2);
  expect(state.controls).toHaveLength(0);
  const band = await $.ui.mount({ plugin: "shipgang", component: "AbovePrompt", surface: "terminal",
    props: { isWorking: false, hasSurvey: false, isCollapsed: false, maxRows: 5, bodyColumns: 80, scroll: { offset: 0, bodyRows: 5 }, view: {} } });
  expect((await band.find({ key: "team-inbox" }))?.text).toContain("7 unread");
  await band.unmount();
});

test("typing into a Team draft never rewrites the full board page", async ($, on) => {
  const writes: number[] = [];
  on("state.set", { key: "team" }, (_, e, next) => {
    writes.push(JSON.stringify(e).length);
    return next(e);
  });
  const { data, click, type, ui } = await setup($, on);
  data.tasks = Array.from({ length: 20 }, (_, i) => ({ ...task, id: i + 1, brief: "b".repeat(4096) }));
  await click("refresh");
  await click("new");
  writes.length = 0;
  await type("title", "sample");
  expect((await ui.find({ key: "team-title" }))?.props.value).toBe("sample");
  expect(writes.length).toBeGreaterThan(0);
  expect(Math.max(...writes)).toBeLessThan(4096);
  await click("discard");
  expect(await ui.find({ key: "team-task:20" })).toBeDefined();
  await ui.unmount();
});

test("Team notices new mail even at the same graph revision", async ($, on) => {
  const { ui, data, click, clock } = await setup($, on);
  await click("tab:inbox");
  data.current!.latest++;
  data.events = [{ ...message, seq: data.current!.latest, body: "Another message" }];
  await clock.advance(5000);
  expect(await ui.find({ type: "Text", text: /Another message/ })).toBeDefined();
  await ui.unmount();
});

test("/clear does not stop or double the Team notifier when the pane is closed", async ($, on) => {
  on("session.end", (_, e) => ({ sessionId: e.sessionId }));
  const { ui, clock, state, data } = await setup($, on);
  await ui.unmount();
  state.shown = false;
  await clock.advance(2000);
  await $.session.end({ reason: "clear", sessionId: "s1", resume: { id: "s1" } });
  data.current!.unread = 9;
  await clock.advance(15000);
  expect(state.probes).toBe(3);
  const band = await $.ui.mount({ plugin: "shipgang", component: "AbovePrompt", surface: "terminal",
    props: { isWorking: false, hasSurvey: false, isCollapsed: false, maxRows: 5, bodyColumns: 80, scroll: { offset: 0, bodyRows: 5 }, view: {} } });
  expect((await band.find({ key: "team-inbox" }))?.text).toContain("9 unread");
  await band.unmount();
});

test("Team requires an explicit board and takeover, then a separate leave", async ($, on) => {
  const { ui, click, state, type } = await setup($, on, "none");
  await type("slug", "Invalid");
  expect(await ui.find({ key: "team-open" })).toBeUndefined();
  await ui.input({ key: "team-slug", text: ref.board, kind: "submit" });
  expect(state.controls).toHaveLength(0);
  await click("open");
  expect(state.controls).toEqual([{ op: "open", board: ref.board, cwd: "/repo" }]);
  expect(await ui.find({ key: "team-new" })).toBeUndefined();
  await click("refresh");
  await click("takeover");
  expect(state.controls[1]).toEqual({ op: "confirm", ...ref });
  await click("leave");
  expect(state.controls).toHaveLength(2);
  await click("confirm-leave");
  expect(state.controls[2]).toEqual({ op: "leave", ...ref, epoch: 3 });
  await type("slug", ref.board);
  await click("create");
  expect(state.controls[3]).toEqual({ op: "create", board: ref.board, cwd: "/repo" });
  await ui.unmount();
});

test("an older board requests a distinct upgrade gesture", async ($, on) => {
  const { ui, state, data, click } = await setup($, on, "pending");
  data.current!.upgradeRequired = true;
  await click("refresh");
  expect(await ui.find({ type: "Text", text: /back up offline/ })).toBeDefined();
  expect((await ui.find({ key: "team-takeover" }))?.text).toContain("Upgrade");
  expect(state.controls).toHaveLength(0);
  await click("takeover");
  expect(state.controls).toEqual([{ op: "confirm", ...ref, upgrade: true }]);
  await ui.unmount();
});

test("chooser, takeover and worker consent preserve distinct workspace paths", async ($, on) => {
  const cwd = '/projects/My  Repo/"review"';
  const { ui, data, state, type, click } = await setup($, on, "none", cwd);
  const check = async () => {
    const path = (await ui.find({ type: "Text", text: /projects/ }))?.text ?? "";
    expect(JSON.parse(path)).toBe(cwd);
    expect(path).not.toContain("My Repo");
  };
  await check();
  await type("slug", ref.board);
  await click("open");
  expect(state.controls[0]).toEqual({ op: "open", board: ref.board, cwd });
  data.current!.cwd = cwd;
  await click("refresh");
  await check();
  await click("takeover");
  data.current!.cwd = cwd;
  data.current!.workerCount = 0;
  await click("refresh");
  data.pool = { rows: [], launch: intent, catalog: [{ agent: "fixture", policy: "Custom" }] };
  await click("tab:workers");
  await click("worker-start:fixture");
  await ui.redraw(inline);
  await check();
  expect(await ui.find({ type: "Text", text: /vendor account and network/ })).toBeDefined();
  expect(state.controls).toHaveLength(2);
  await ui.unmount();
});

test("Pi can start without the unsupported Team tools switch", async ($, on) => {
  const { ui, click, data, state } = await setup($, on);
  data.current!.workerCount = 0;
  await click("refresh");
  data.pool = { rows: [], launch: intent, catalog: [{ agent: "pi", policy: "Pi", teamTools: false }] };
  await click("tab:workers");
  await click("worker-start:pi");
  expect(await ui.find({ key: "team-worker-mcp" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Plain runs only/ })).toBeDefined();
  await click("worker-confirm");
  expect(state.controls).toEqual([{ op: "start_worker", ...ref, agent: "pi", launch: intent }]);
  await ui.unmount();
});

test("Team tools are an explicit per-launch option and reset on cancel", async ($, on) => {
  const { ui, click, data, state } = await setup($, on);
  data.current!.workerCount = 0;
  await click("refresh");
  data.pool = { rows: [], launch: intent, catalog: [{ agent: "fixture", policy: "Custom" }] };
  await click("tab:workers");
  await click("worker-start:fixture");
  await click("worker-mcp");
  expect(await ui.find({ type: "Text", text: /successful probe/ })).toBeDefined();
  await click("worker-cancel");
  await click("worker-start:fixture");
  expect(await ui.find({ type: "Text", text: /successful probe/ })).toBeUndefined();
  await click("worker-mcp");
  expect(state.controls).toHaveLength(0);
  await click("worker-confirm");
  expect(state.controls).toEqual([{ op: "start_worker", ...ref, agent: "fixture", launch: intent, mcp: true }]);
  await ui.unmount();
});

test("Workers require access review, update presence without graph writes and close only the exact instance", async ($, on) => {
  const { ui, state, click, data, clock } = await setup($, on);
  data.current!.workerCount = 0;
  data.current!.presence = 0;
  await click("refresh");
  const offer = { agent: "fixture", sandbox: "read-only", policy: "Review fixture access" };
  const launch = "33333333-3333-4333-8333-333333333334";
  data.pool = { rows: [], launch, catalog: [offer] };
  await click("tab:workers");
  await ui.redraw({ ...inline, bodyColumns: 56 });
  await click("worker-start:fixture");
  expect(await ui.find({ type: "Text", text: /Review fixture access/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /Sandbox · read-only/ })).toBeDefined();
  expect(state.controls).toHaveLength(0);
  await click("worker-cancel");
  await click("worker-start:fixture");
  data.pool.launch = intent;
  await click("refresh");
  expect(await ui.find({ key: "team-worker-confirm" })).toBeUndefined();
  await click("worker-cancel");
  await click("worker-start:fixture");
  const instance = "33333333-3333-4333-8333-333333333335";
  data.pool.rows = [{ agent: "fixture", state: "starting", instance, sandbox: "read-only" }];
  data.current!.workerCount = 1;
  data.current!.presence = 1;
  await click("worker-confirm");
  expect(state.controls).toEqual([{ op: "start_worker", ...ref, agent: "fixture", launch: intent }]);
  expect(await ui.find({ type: "Text", text: "Starting" })).toBeDefined();
  data.pool.rows[0]!.state = "idle";
  data.current!.presence++;
  await clock.advance(5000);
  expect(await ui.find({ type: "Text", text: "Idle" })).toBeDefined();
  await click("leave");
  expect(await ui.find({ key: "team-confirm-leave" })).toBeUndefined();
  await click("discard");
  await click("worker-close:" + instance);
  data.pool.rows = [];
  data.current!.workerCount = 0;
  await click("worker-confirm");
  expect(state.controls[1]).toEqual({ op: "close_worker", ...ref, instance });
  expect(data.current!.revision).toBe(ref.revision);
  await ui.unmount();
});

test("Team alert toggles use the latest rules version, not a graph edit", async ($, on) => {
  const { ui, data, click, actions } = await setup($, on);
  data.rules = { topics: ["task.ready"], version: 4, cursor: 0 };
  await click("tab:rules");
  expect((await ui.find({ key: "team-topic:task.ready" }))?.text).toContain("on");
  await click("topic:task.ready");
  expect(await ui.find({ type: "Text", text: /only for watched tasks/ })).toBeDefined();
  await click("topic:task.blocked");
  expect(actions()).toEqual([
    { op: "subscribe", topic: "task.ready", enabled: false, version: 4 },
    { op: "subscribe", topic: "task.blocked", enabled: true, version: 5 },
  ]);
  expect(data.current!.revision).toBe(ref.revision);
  await ui.unmount();
});

test("Team refresh cannot renew the takeover window or silently assume control", async ($, on) => {
  const { ui, clock, state, click } = await setup($, on, "pending");
  await clock.advance(20_000);
  await click("refresh");
  await clock.advance(10_000);
  expect(await ui.find({ key: "team-takeover" })).toBeUndefined();
  expect(state.controls).toHaveLength(0);
  await click("cancel");
  expect(state.controls).toEqual([{ op: "leave", ...ref }]);
  await ui.unmount();
});

test("Team plan validates dependency IDs and keeps edits across resize and revision changes", async ($, on) => {
  const { ui, state, type, data, click, actions } = await setup($, on);
  await click("new");
  await type("title", "API 文書");
  await type("depends", "2, 3x");
  expect(await ui.find({ key: "team-confirm-plan" })).toBeUndefined();
  await type("depends", "#2, 3 2");
  await type("brief", "scope");
  await ui.input({ key: "team-criteria", text: "Pass tests", kind: "submit" });
  await ui.redraw(inline);
  data.current!.revision++;
  await click("refresh");
  expect((await ui.find({ key: "team-title" }))?.props.value).toBe("API 文書");
  expect(await ui.find({ key: "team-confirm-plan" })).toBeUndefined();
  await click("review");
  expect(state.controls).toHaveLength(0);
  await click("confirm-plan");
  expect(actions()).toEqual([{ op: "plan", tasks: [{ title: "API 文書", brief: "scope", criteria: "Pass tests", depends: [2, 3] }] }]);
  await ui.unmount();
});

test("Team list shows assignment and priority without opening task details", async ($, on) => {
  const { ui, data, click } = await setup($, on);
  data.tasks = [{ ...task, owner: "QA", priority: 8 }];
  await click("refresh");
  expect((await ui.find({ key: "team-task:4" }))?.text).toContain("QA · P8");
  await ui.redraw({ ...inline, bodyColumns: 56 });
  expect((await ui.find({ key: "team-task:4" }))?.text).toContain("QA · P8");
  await ui.unmount();
});

test("a short Team board puts task state before the optional search and filters", async ($, on) => {
  const { ui, click, state } = await setup($, on);
  await ui.redraw({ ...inline, bodyColumns: 56 });
  expect((await ui.find({ key: "team-task:4" }))?.text).toContain("Waiting");
  expect(await ui.find({ key: "team-lookup" })).toBeUndefined();
  await click("filters");
  await click("filter:waiting");
  expect(state.queries.at(-1)).toEqual({ tab: "board", state: "waiting" });
  await click("task:4");
  expect(await ui.find({ key: "team-back" })).toBeDefined();
  expect(await ui.find({ key: "team-tab:board" })).toBeUndefined();
  await ui.unmount();
});

test("Team pages use the server offset, retain the filter, and fetch exact task details and one-shot watches", async ($, on) => {
  const { ui, data, click, state, actions } = await setup($, on);
  data.more = true; data.next = 13;
  await click("filter:waiting");
  data.more = false;
  await click("next");
  expect(state.queries.at(-1)).toEqual({ tab: "board", state: "waiting", offset: 13 });
  await click("task:4");
  expect(state.queries.at(-1)).toEqual({ tab: "board", id: 4 });
  expect(await ui.find({ type: "Text", text: /Waiting for #3/ })).toBeDefined();
  expect(await ui.find({ key: "team-submit" })).toBeUndefined();
  await click("watch");
  await click("back");
  expect(state.queries.at(-1)?.offset).toBe(13);
  await click("prev");
  expect(state.queries.at(-1)?.offset).toBe(0);
  await click("tab:rules");
  await click("unwatch:4");
  expect(actions()).toEqual([{ op: "watch", id: 4 }, { op: "unwatch", id: 4 }]);
  await ui.unmount();
});

test("a lost rejection and lost receipt keep the same request until cancellation returns the draft", async ($, on) => {
  const { ui, state, click, type, actions } = await setup($, on);
  await click("new");
  await type("title", "synthetic log");
  await type("brief", "TOKEN=secret123456");
  state.dropped = true;
  await click("confirm-plan");
  state.error = "INVALID: cannot reconcile";
  await click("receipt");
  await ui.press({ key: "agents" });
  await openBoard(ui);
  expect(await ui.find({ key: "team-confirm-plan" })).toBeUndefined();
  await click("recover");
  expect(await ui.find({ key: "team-confirm-detach" })).toBeDefined();
  await click("keep");
  state.error = "";
  state.cancelled = true;
  await click("receipt");
  expect((await ui.find({ key: "team-title" }))?.props.value).toBe("synthetic log");
  expect((await ui.find({ key: "team-brief" }))?.props.value).toBe("TOKEN=secret123456");
  expect(state.controls[1]).toEqual({ ...state.controls[0], op: "reconcile" });
  expect(state.controls[2]).toEqual(state.controls[1]);
  expect(actions()).toHaveLength(1);
  await ui.unmount();
});

test("an unresolved message can detach by exact selection without claiming delivery or resending", async ($, on) => {
  const { ui, state, click, type, actions } = await setup($, on);
  await click("tab:inbox");
  await click("message");
  await type("text", "check");
  state.dropped = true;
  await click("confirm-message");
  state.error = "INVALID: cannot reconcile";
  await click("receipt");
  await click("recover");
  expect(await ui.find({ type: "Text", text: /may have been stored/ })).toBeDefined();
  state.error = "";
  await click("confirm-detach");
  expect(state.controls.at(-1)).toEqual({ op: "detach", board: ref.board, selection: intent });
  expect(await ui.find({ key: "team-slug" })).toBeDefined();
  expect(actions()).toHaveLength(1);
  await ui.unmount();
});

test("lost task creation response cannot become another plan after refresh or switching tabs", async ($, on) => {
  const { ui, state, click, type, actions, data, clock } = await setup($, on);
  await click("new");
  await type("title", "Unique task");
  state.dropped = true;
  await click("confirm-plan");
  data.current!.revision++;
  await clock.advance(5000);
  await ui.press({ key: "agents" });
  await openBoard(ui);
  expect(await ui.find({ key: "team-confirm-plan" })).toBeUndefined();
  expect(await ui.find({ key: "team-review" })).toBeUndefined();
  await click("receipt");
  expect(await ui.find({ type: "Text", text: /Task created · #5/ })).toBeDefined();
  expect(state.controls[1]).toEqual({ ...state.controls[0], op: "reconcile" });
  expect(actions()).toHaveLength(1);
  await ui.unmount();
});

test("a dropped message response survives leaving the tab and is reconciled without a second send", async ($, on) => {
  const { ui, state, click, type, actions } = await setup($, on);
  await click("tab:inbox");
  await click("reply:9");
  await type("text", "exact body");
  state.dropped = true;
  await click("confirm-message");
  await ui.press({ key: "agents" });
  await openBoard(ui);
  expect(await ui.find({ key: "team-confirm-message" })).toBeUndefined();
  expect(await ui.find({ key: "team-review" })).toBeUndefined();
  await click("receipt");
  expect(await ui.find({ type: "Text", text: /Stored for Claude · event #42/ })).toBeDefined();
  expect(state.controls[1]).toEqual({ ...state.controls[0], op: "reconcile" });
  expect(actions()).toEqual([{ op: "message", body: "exact body", replyTo: 9 }]);
  await ui.unmount();
});

test("Feed filters combine type and exact instance without acknowledging private mail", async ($, on) => {
  const { ui, state, click, data } = await setup($, on);
  data.events = [{ kind: "session.needs_input", actor: "team", instance: intent, seq: 24, at: 50, revision: 7 }];
  await click("tab:feed");
  await click("kind:24");
  await click("instance:24");
  expect(state.queries.at(-1)).toMatchObject({ tab: "feed", kind: "session.needs_input", instance: intent, offset: 0 });
  await click("clear-feed");
  expect(state.queries.at(-1)?.kind).toBeUndefined();
  expect(state.queries.at(-1)?.instance).toBeUndefined();
  expect(state.controls).toHaveLength(0);
  await ui.unmount();
});

test("Team inbox reads never acknowledge or send; reply and ack target the exact seq, not feed content", async ($, on) => {
  const { ui, state, type, click, actions } = await setup($, on);
  await click("tab:feed");
  expect(await ui.find({ type: "Text", text: /Inbox only/ })).toBeUndefined();
  await click("tab:inbox");
  expect(await ui.find({ type: "Text", text: /Inbox only/ })).toBeDefined();
  await click("reply:9");
  await type("text", "Hello");
  await click("refresh");
  expect(state.controls).toHaveLength(0);
  await click("confirm-message");
  await click("ack:9");
  await click("message");
  await type("text", "New");
  await click("confirm-message");
  expect(actions()).toEqual([{ op: "message", body: "Hello", replyTo: 9 }, { op: "ack", seq: 9 }, { op: "message", body: "New" }]);
  await ui.unmount();
});

test("review, refresh and incoming messages preserve indentation and line breaks verbatim", async ($, on) => {
  const { ui, data, click, type, actions } = await setup($, on);
  const evidence = "if approved:\n    publish()\n\n  # end  ";
  const criteria = "checks:\n  - name:  deploy";
  data.tasks = [{ ...task, missing: [], state: "in_review", brief: "  indented  scope", criteria, evidence, submittedBy: "claude" }];
  await click("task:4");
  await click("accept");
  await click("refresh");
  for (const text of [evidence, criteria, "  indented  scope"]) expect(await ui.find({ type: "Text", text })).toBeDefined();
  expect(await ui.find({ type: "Text", text: "if approved:\npublish()" })).toBeUndefined();
  await click("discard");
  data.events = [{ ...message, body: evidence }];
  await click("tab:inbox");
  expect(await ui.find({ type: "Text", text: evidence })).toBeDefined();
  await click("message");
  await type("text", "  YAML:\n    - name  ");
  await click("confirm-message");
  expect(actions()).toEqual([{ op: "message", body: "  YAML:\n    - name  " }]);
  data.tasks[0]!.evidence = "bad\u001b[0m";
  await click("tab:board");
  expect(await ui.find({ key: "team-accept" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Stale/ })).toBeDefined();
  await ui.unmount();
});

test("ready notice actions reflect delivery, not the subscription at render time", async ($, on) => {
  const { ui, data, click, actions } = await setup($, on);
  data.tasks = [{ ...task, state: "ready", missing: [] }];
  data.rules = { topics: ["task.ready"], version: 2, cursor: 0 };
  data.readyNotice = "missing";
  await click("task:4");
  expect((await ui.find({ key: "team-watch" }))?.text).toContain("Add ready notice");
  data.readyNotice = "unread";
  await click("watch");
  expect(await ui.find({ type: "Text", text: /Inbox notice unread/ })).toBeDefined();
  data.rules.topics = [];
  data.readyNotice = "read";
  await click("refresh");
  expect(await ui.find({ key: "team-watch" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Inbox notice read/ })).toBeDefined();
  expect(actions()).toEqual([{ op: "watch", id: 4 }]);
  await ui.unmount();
});

test("editing a ready task previews owner, priority and new dependencies before saving", async ($, on) => {
  const { ui, data, click, type, actions } = await setup($, on);
  data.tasks = [{ ...task, missing: [], state: "ready" }];
  await click("task:4");
  expect(await ui.find({ key: "team-watch" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Already ready/ })).toBeDefined();
  await click("edit");
  expect((await ui.find({ key: "team-title" }))?.props.value).toBe(task.title);
  await type("owner", "Reviewer");
  await type("priority", "11");
  expect(await ui.find({ key: "team-confirm-edit" })).toBeUndefined();
  await type("priority", "8");
  await type("depends", "#1");
  expect(await ui.find({ type: "Text", text: /Reviewer · priority 8/ })).toBeDefined();
  expect(actions()).toHaveLength(0);
  await click("confirm-edit");
  expect(actions()).toEqual([{ op: "edit", id: 4, patch: { title: task.title, criteria: task.criteria,
    brief: task.brief, owner: "Reviewer", priority: 8, depends: [1] } }]);
  await ui.unmount();
});

test("Team manual evidence requires a distinct review and reopening previews the transitive impact", async ($, on) => {
  const { ui, data, type, click, actions } = await setup($, on);
  const ready: TeamTask = { ...task, state: "ready", missing: [] };
  data.tasks = [ready];
  await click("task:4");
  await click("submit");
  await type("text", "External report");
  data.tasks = [{ ...ready, state: "in_review", submittedBy: "user", evidence: "External report", revision: 8 }];
  await click("confirm-submit");
  await click("reject");
  expect(await ui.find({ key: "team-confirm-reject" })).toBeUndefined();
  await click("discard");
  await click("accept");
  expect(actions()).toHaveLength(1);
  data.tasks = [{ ...data.tasks[0]!, state: "done", revision: 9, acceptedBy: "user" }];
  await click("confirm-accept");
  await click("reopen");
  expect(await ui.find({ type: "Text", text: /Affected: #5, #6/ })).toBeDefined();
  await type("text", "Changed API");
  expect(actions()).toHaveLength(2);
  await click("confirm-reopen");
  expect(actions()).toEqual([{ op: "submit", id: 4, evidence: "External report" }, { op: "accept", id: 4 },
    { op: "reopen", id: 4, reason: "Changed API" }]);
  await ui.unmount();
});

test("a broken board has an explicit confirmed detach path independent of the last rendered revision", async ($, on) => {
  const { ui, state, data, click } = await setup($, on);
  data.current!.revision++;
  state.invalid = true;
  await click("refresh");
  await click("recover");
  await click("keep");
  expect(state.controls).toHaveLength(0);
  await click("recover");
  expect(await ui.find({ type: "Text", text: /Detach project-1/ })).toBeDefined();
  await click("confirm-detach");
  expect(state.controls).toEqual([{ op: "detach", board: ref.board, selection: intent }]);
  expect(await ui.find({ key: "team-slug" })).toBeDefined();
  await ui.unmount();
});

test("Team warns near capacity and leaves acknowledgment available when full", async ($, on) => {
  const { ui, data, click } = await setup($, on);
  data.current!.remaining = 30;
  await click("refresh");
  expect(await ui.find({ type: "Text", text: /30 events left/ })).toBeDefined();
  data.current!.remaining = 0;
  await click("refresh");
  expect(await ui.find({ type: "Text", text: /Journal full/ })).toBeDefined();
  expect(await ui.find({ key: "team-new" })).toBeUndefined();
  await click("tab:inbox");
  expect(await ui.find({ key: "team-message" })).toBeUndefined();
  expect(await ui.find({ key: "team-reply:9" })).toBeUndefined();
  expect(await ui.find({ key: "team-ack:9" })).toBeDefined();
  await ui.unmount();
});

test("Team readers and incompatible snapshots expose no writes", async ($, on) => {
  const { ui, state, click } = await setup($, on, "reader");
  await click("task:4");
  expect(await ui.find({ key: "team-watch" })).toBeUndefined();
  await click("tab:inbox");
  expect(await ui.find({ key: "team-ack:9" })).toBeUndefined();
  expect(await ui.find({ key: "team-message" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /● Unread/ })).toBeUndefined();
  state.invalid = true;
  await click("refresh");
  expect(await ui.find({ type: "Text", text: /Stale/ })).toBeDefined();
  expect(state.controls).toHaveLength(0);
  await ui.unmount();
});

test("Team failed verification and stale writes leave drafts intact and never auto-replay", async ($, on) => {
  const { ui, state, click, type, data } = await setup($, on);
  await click("task:4");
  await click("block");
  await type("text", "Waiting for approval");
  state.badProof = true;
  await click("confirm-block");
  expect(state.controls).toHaveLength(0);
  state.badProof = false;
  state.error = "STALE: board changed";
  data.tasks[0]!.revision++;
  data.current!.revision++;
  await click("confirm-block");
  expect((await ui.find({ key: "team-text" }))?.props.value).toBe("Waiting for approval");
  expect(await ui.find({ key: "team-confirm-block" })).toBeUndefined();
  expect(state.controls).toHaveLength(1);
  await ui.unmount();
});

test("timed out refreshes stay bounded until the host settles", async ($, on) => {
  const { ui, state, data, click, clock } = await setup($, on);
  const { started, release } = stallRead(state);
  data.current!.latest++;
  const read = click("refresh");
  await started;
  try {
    await clock.advance(9000);
    await read;
    await clock.advance(120_000);
    expect(state.queries).toHaveLength(2);
    expect(await ui.find({ type: "Text", text: /Waiting for the previous Team read/ })).toBeDefined();
  } finally { state.stall = undefined; release(); }
  await clock.advance(5000);
  expect(state.queries).toHaveLength(3);
  expect(await ui.find({ key: "team-new" })).toBeDefined();
  await ui.unmount();
});

test("manual Refresh can restore periodic updates before a timed-out host call settles", async ($, on) => {
  const { ui, state, data, click, clock } = await setup($, on);
  const { started, release } = stallRead(state);
  const old = click("refresh");
  await started;
  try {
    await clock.advance(9000);
    await old;
    state.stall = undefined;
    await click("refresh");
    expect(state.queries).toHaveLength(3);
    data.current!.latest++;
    await clock.advance(5000);
    expect(state.queries).toHaveLength(4);
    expect(await ui.find({ key: "team-new" })).toBeDefined();
  } finally { release(); }
  await ui.unmount();
});

test("Team ignores the prior tab’s late snapshot, even when its board binding differs", async ($, on) => {
  const { ui, state, data, click } = await setup($, on);
  const { started, release } = stallRead(state);
  data.current = undefined;
  const late = click("refresh");
  await started;
  try {
    data.current = { ...owner };
    state.stall = undefined;
    await click("tab:inbox");
  } finally { release(); await late; }
  expect(await ui.find({ key: "team-ack:9" })).toBeDefined();
  expect(await ui.find({ key: "team-slug" })).toBeUndefined();
  expect(state.controls).toHaveLength(0);
  await ui.unmount();
});

test("an uncertain creation survives server loss and takeover as a warning without the draft", async ($, on) => {
  const { ui, data, clock, state, click, type, actions } = await setup($, on);
  await click("new");
  await type("title", "Do not duplicate");
  state.dropped = true;
  await click("confirm-plan");
  const original = state.controls[0];
  if (original?.op !== "apply") throw new Error("missing request");
  data.current = undefined;
  await clock.advance(5000);
  expect(await ui.find({ type: "Text", text: /Task creation outcome unknown/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: "Request " + original.requestId })).toBeDefined();
  expect(await ui.find({ key: "team-receipt" })).toBeUndefined();
  expect(await ui.find({ key: "team-find-original" })).toBeUndefined();
  await type("slug", ref.board);
  await click("open");
  await click("takeover");
  await click("tab:feed");
  await click("tab:board");
  expect(await ui.find({ key: "team-new" })).toBeUndefined();
  expect(await ui.find({ key: "team-title" })).toBeUndefined();
  await click("find-original");
  expect(state.lookups).toEqual([{ board: ref.board, epoch: ref.epoch, requestId: original.requestId, kind: "plan" }]);
  expect(await ui.find({ type: "Text", text: /No confirmed match/ })).toBeDefined();
  expect(await ui.find({ key: "team-new" })).toBeUndefined();
  state.history = { found: true, seq: 10, task: 5 };
  await click("find-original");
  expect(await ui.find({ type: "Text", text: /Task #5 created · event #10/ })).toBeDefined();
  expect(await ui.find({ key: "team-new" })).toBeUndefined();
  await click("dismiss-unknown");
  await click("new");
  expect((await ui.find({ key: "team-title" }))?.props.value).toBe("");
  expect(actions()).toHaveLength(1);
  await ui.unmount();
});

test("an uncertain reply survives a direct epoch change without transferring its body or target", async ($, on) => {
  const { ui, data, state, click, type, actions } = await setup($, on);
  await click("tab:inbox");
  await click("reply:9");
  await type("text", "private draft");
  state.dropped = true;
  await click("confirm-message");
  data.current!.epoch++;
  await ui.press({ key: "agents" });
  await openBoard(ui);
  await click("tab:inbox");
  expect(await ui.find({ type: "Text", text: /Message outcome unknown/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /private draft/ })).toBeUndefined();
  expect(await ui.find({ key: "team-message" })).toBeUndefined();
  expect(await ui.find({ key: "team-reply:9" })).toBeUndefined();
  state.history = { enabled: true, unread: 1 };
  await click("find-original");
  expect(await ui.find({ type: "Text", text: /No confirmed match/ })).toBeDefined();
  state.history = { found: true, seq: 12 };
  await click("find-original");
  expect(await ui.find({ type: "Text", text: /Message stored · event #12/ })).toBeDefined();
  const original = state.controls[0];
  if (original?.op !== "apply") throw new Error("missing message");
  expect(state.lookups[1]).toEqual({ board: ref.board, epoch: ref.epoch, requestId: original.requestId, kind: "message" });
  expect(await ui.find({ key: "team-message" })).toBeUndefined();
  await click("dismiss-unknown");
  await click("message");
  expect((await ui.find({ key: "team-text" }))?.props.value).toBe("");
  expect(actions()).toHaveLength(1);
  await ui.unmount();
});

test("Team never carries a message or reply target into a replacement owner epoch", async ($, on) => {
  const { ui, state, data, click, type } = await setup($, on);
  await click("tab:inbox");
  await click("reply:9");
  await type("text", "Do not transfer");
  data.current!.epoch++;
  await click("refresh");
  expect(await ui.find({ key: "team-text" })).toBeUndefined();
  await click("tab:inbox");
  await click("message");
  expect((await ui.find({ key: "team-text" }))?.props.value).toBe("");
  expect(state.controls).toHaveLength(0);
  await ui.unmount();
});

test("Team reject records the reason, retry resets manually, history reads only that task", async ($, on) => {
  const { ui, state, data, click, type, actions } = await setup($, on);
  data.tasks = [{ ...task, state: "in_review", missing: [], evidence: "Report", submittedBy: "claude" }];
  await type("lookup", "#4");
  await click("find");
  await click("reject");
  await type("text", "Missing checks");
  data.tasks = [{ ...data.tasks[0]!, state: "needs_changes", reason: "Missing checks" }];
  await click("confirm-reject");
  await click("retry");
  await click("timeline");
  expect(state.queries.at(-1)).toEqual({ tab: "feed", id: 4 });
  expect(actions()).toEqual([{ op: "reject", id: 4, reason: "Missing checks" }, { op: "retry", id: 4 }]);
  await ui.unmount();
});
