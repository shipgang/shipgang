import { expect, mock, test, type Engine } from "claude-code/testing";
import type { On } from "claude-code";
import { dockRows, fieldInsets, paneAt } from "./dock-rows";
import type { Planner } from "../types";

const pane = paneAt(46, 17);
const compact = { ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } } as const;
const server = "11111111-1111-4111-8111-111111111111";

async function setup($: Engine, on: On) {
  mock.clock(on);
  const writes: string[] = [];
  const notices: string[] = [];
  const catalog = ["codex", "grok"].map(agent => ({ agent, policy: "fixture", sandboxes: [] }));
  const checks = Object.entries({ codex: "found", grok: "found", agy: "found", pi: "npx-only", opencode: "attached", muse: "custom" })
    .map(([agent, status]) => ({ agent, status }));
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.toast", (_, e) => { notices.push(e.text); return { value: undefined }; });
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  on("session.cwd", () => ({ value: "/work" }));
  on("session.model", () => ({ value: "fixture" }));
  on("state.get", { plugin: "engine", key: "mode" }, () => ({ value: { version: 1, value: "acceptEdits" } }));
  on("agent.limits", () => ({ value: { concurrent: 20, depth: 3, isBackgroundEnabled: true } }));
  on("agent.list", () => ({ value: [] }));
  on("agent.spawn", () => { writes.push("spawn"); return { deny: "unexpected launch" }; });
  on("process.run", () => { writes.push("process"); throw new Error("unexpected process"); });
  on("mcp.call", (_, e) => {
    if (e.tool === "agent_list") return { value: { isError: false, content: [], structuredContent: { panelProtocol: "intent-v1", sessions: [],
      manager: { protocol: "manager-v1", server, catalog, history: [] } } } };
    if (e.tool === "agent_check") return { value: { content: [{ type: "text", text: JSON.stringify({ checks }) }], isError: false } };
    writes.push(e.tool);
    return { value: { content: [], isError: true } };
  });
  await $.command.run({ command: "shipgang", args: "suggest", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  const ui = await $.ui.mount(pane);
  const press = (key: string) => ui.press({ key });
  const find = async (key: string) => key === "role-brief"
    ? (await ui.findAll({ type: "Input" })).find(field => field.key?.startsWith("role-brief:")) : ui.find({ key });
  const input = async (key: string, text: string) => ui.input({ key: (await find(key))?.key ?? key, kind: "change", text });
  const fits = async (rows = 17) => expect(dockRows(await ui.drawn()) <= rows).toBe(true);
  await input("map-goal", "Review checkout");
  await press("template:trial");
  return { ui, press, input, find, fits, writes, notices };
}

test("Template cards keep actions visible at intermediate dock heights and never start a turn", async ($, on) => {
  const { ui, press, find, fits, writes } = await setup($, on);
  await press("map-back");
  await press("reset-plan");
  for (const bodyColumns of [46, 48, 66, 82]) for (const bodyRows of [17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28]) {
    await ui.redraw({ ...pane.props, bodyColumns, scroll: { offset: 0, bodyRows } });
    await fits(bodyRows);
    expect(fieldInsets(await ui.drawn())).toEqual([0]);
    expect((await find("map-goal"))?.props.label).toBe(" Goal");
    expect(await find("lineup:qa")).toBeDefined();
    expect(await find("open-board")).toBeDefined();
  }
  await press("source:trial");
  expect(await find("sources-back")).toBeDefined();
  await press("sources-back");
  await press("lineup:trial");
  expect(await find("use-template")).toBeDefined();
  expect(writes).toHaveLength(0);
  await ui.unmount();
});

test("Team selection explains the manual run order and jumps to a role without launching", async ($, on) => {
  const { ui, press, find, input, fits, writes } = await setup($, on);
  expect(await ui.find({ type: "Text", text: /Draft · 0 started/ })).toBeDefined();
  expect((await find("include-role"))?.text).toContain("Enable Variant A");
  await press("run-guide");
  await fits();
  expect(await ui.find({ type: "Text", text: /Paste both results/ })).toBeDefined();
  await press("guide-role:1");
  expect((await find("include-role"))?.text).toContain("Enable Variant B");
  await press("include-role");
  expect((await find("review-role"))?.text).toContain("Review Variant B");
  expect(await find("member-confirm")).toBeUndefined();
  await ui.redraw({ ...pane.props, bodyColumns: 81, scroll: { offset: 0, bodyRows: 39 } });
  await fits(39);
  expect(await ui.find({ type: "Text", text: /no auto-run/ })).toBeDefined();
  await press("summary:2");
  expect((await find("review-role"))?.text).toContain("Review Judge");
  await press("rename-role");
  await input("role-name", "New reviewer");
  await press("role-done");
  expect(await ui.find({ type: "Text", text: /Paste both results/ })).toBeUndefined();
  await press("run-guide");
  expect(await ui.find({ type: "Text", text: /next role yourself/ })).toBeDefined();
  await press("guide-back");
  await ui.redraw(compact);
  await press("run-guide");
  await fits(5);
  expect(await ui.find({ type: "Text", text: /One role/ })).toBeDefined();
  await press("guide-back");
  expect((await find("seat:2"))?.text).toContain("New");
  expect(writes).toHaveLength(0);
  await ui.unmount();
});

test("Selected teams show parallel joins or serial handoffs and every role in the draft", async ($, on) => {
  const { ui, press, find, input, fits, writes } = await setup($, on);
  for (const [id, order] of [["trial", /Parallel: Variant A \+ Variant B → Judge/], ["sprint", /Parallel: Core \+ UI → Reviewer/], ["qa", /In order: QA → Fix → Verify/]] as const) {
    await press("map-back");
    await press("reset-plan");
    await input("map-goal", "Check the new checkout flow");
    await press("template:" + id);
    for (const bodyRows of [17, 18, 19, 20, 22, 23, 24, 25, 26, 27, 29, 31, 32, 39]) {
      await ui.redraw({ ...pane.props, scroll: { offset: 0, bodyRows } });
      await fits(bodyRows);
      expect(await ui.find({ type: "Text", text: order })).toBeDefined();
      for (const n of [0, 1, 2]) {
        expect(await find("seat:" + n)).toBeDefined();
        expect(await find("summary:" + n)).toBeDefined();
      }
      expect(await find("run-guide")).toBeDefined();
      expect(await find(id === "qa" ? "review-role" : "include-role")).toBeDefined();
    }
    expect(await ui.find({ type: "Text", text: id === "qa" ? /select Fix's worktree/ : id === "sprint" ? /pass both diffs/ : /Paste both results in Judge/ })).toBeDefined();
    await ui.redraw({ ...pane.props, bodyColumns: 42, scroll: { offset: 0, bodyRows: 26 } });
    await fits(26);
    if (id === "trial") {
      expect((await find("seat:0"))?.text).toContain("Alt A");
      expect((await find("seat:1"))?.text).toContain("Alt B");
    }
    await ui.redraw(compact);
    await fits(5);
    if (id === "qa") expect((await find("draft-info"))?.text).toContain("Write repro steps");
    expect(await ui.find({ type: "Text", text: id === "qa" ? /QA→Fix→Verify/ : id === "sprint" ? /Core\+UI→Review/ : /A\+B→Judge/ })).toBeDefined();
    await ui.redraw(pane.props);
  }
  expect(writes).toHaveLength(0);
  await ui.unmount();
});

test("A template chosen before the goal explains all jobs; edits replace summaries and structural changes retire the route", async ($, on) => {
  const { ui, press, input, find, fits, writes } = await setup($, on);
  await press("map-back");
  await press("reset-plan");
  await press("template:qa");
  await fits();
  expect(await find("template:trial")).toBeUndefined();
  for (const text of [/QA → Fix → Verify/, /Write repro steps/, /Patch the defect/, /Check the patch/, /select Fix's worktree/]) {
    expect(await ui.find({ type: "Text", text })).toBeDefined();
  }
  await input("map-goal", "Fix the checkout");
  await press("use-template");
  expect((await find("summary:1"))?.text).toContain("Patch the defect");
  await press("summary:1");
  await input("role-brief", "Change one file");
  expect((await find("summary:1"))?.text).toContain("Change one file");
  await press("include-role");
  expect(await ui.find({ type: "Text", text: /QA → Fix → Verify/ })).toBeDefined();
  await press("remove-role");
  expect(await ui.find({ type: "Text", text: /QA → Fix → Verify/ })).toBeUndefined();
  expect(writes).toHaveLength(0);
  await ui.unmount();
});

test("Report review stays above wrapped access text without skipping confirmation", async ($, on) => {
  const { ui, press, find, writes } = await setup($, on);
  await press("seat:2");
  expect(await find("board-shortcut")).toBeDefined();
  expect(await find("open-board")).toBeUndefined();
  await press("role-output");
  await press("output:report");
  await press("review-role");
  const controls = (await ui.findAll({})).map(element => element.key);
  expect(controls.indexOf("member-start")).toBeGreaterThan(controls.indexOf("offer-back"));
  expect(controls.indexOf("member-start")).toBeLessThan(controls.indexOf("member-brief"));
  expect(await ui.find({ type: "Text", text: /ShipGang saves/ })).toBeDefined();
  expect(await find("member-confirm")).toBeUndefined();
  await press("member-start");
  expect(await find("member-next")).toBeDefined();
  expect(await find("member-confirm")).toBeUndefined();
  expect(writes).toHaveLength(0);
  await ui.unmount();
});

test("Lineup edits only the clicked seat, preserves separate native models and never launches", async ($, on) => {
  const { ui, press, find, fits, writes } = await setup($, on);
  await fits();
  expect(fieldInsets(await ui.drawn())).toEqual([0]);
  expect((await find("role-brief"))?.props.label).toBe(" Brief");
  for (const i of [0, 1]) {
    expect((await find("toggle:" + i))?.text).toBe("[ ]");
    expect(await find("vendor:" + i)).toBeUndefined();
  }
  expect((await find("vendor:2"))?.text).toContain("Codex");
  await press("toggle:0");
  expect(await ui.find({ type: "Text", text: /! Elevated/ })).toBeDefined();
  expect(await find("role-output")).toBeUndefined();
  await press("role-model");
  await fits();
  await press("model:sonnet");
  await press("vendor:2");
  await fits();
  expect(await find("pick:claude")).toBeDefined();
  await press("pick:grok");
  expect((await find("vendor:2"))?.text).toContain("Grok");
  expect(await ui.find({ type: "Text", text: /network allowed/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /CLI default/ })).toBeDefined();
  expect(await find("role-model")).toBeUndefined();
  await press("role-output");
  await press("output:reply");
  expect((await find("role-output"))?.text).toContain("Reply");
  await press("role-output");
  await press("output:report");
  expect((await find("role-output"))?.text).toContain("Report");
  await press("vendor:2");
  await press("pick:claude");
  expect((await find("role-output"))?.text).toContain("Reply");
  await press("role-output");
  await press("output:report");
  expect((await find("role-output"))?.text).toContain("Report");
  expect((await find("role-model"))?.text).toContain("inherit");
  await press("review-role");
  expect((await find("member-brief"))?.props.value).toContain("Goal: Review checkout");
  expect((await find("member-brief"))?.props.label).toBe(" Brief");
  expect(fieldInsets(await ui.drawn())).toEqual([0]);
  expect(await ui.find({ type: "Text", text: /ShipGang saves/ })).toBeDefined();
  expect(await find("member-confirm")).toBeUndefined();
  await press("offer-back");
  await press("seat:0");
  expect((await find("role-model"))?.text).toContain("sonnet");
  await press("seat:1");
  expect(await find("review-role")).toBeUndefined();
  expect((await find("role-model"))?.text).toContain("inherit");
  expect(writes).toHaveLength(0);
  await ui.unmount();
});

test("Lineup keeps edited briefs through goal changes, copies and renames; reset needs confirmation", async ($, on) => {
  const { ui, press, input, find, fits, writes } = await setup($, on);
  await press("seat:2");
  for (const invalid of ["", " ", "invalid\u202e", "x".repeat(16385), "x".repeat(16380)]) {
    await input("role-brief", invalid);
    expect(await find("review-role")).toBeUndefined();
  }
  const brief = "Compare changes\nCite failing cases";
  await input("role-brief", brief);
  expect(await find("review-role")).toBeDefined();
  await press("edit-goal");
  await input("map-goal", "Review amended checkout");
  await press("goal-done");
  expect((await find("role-brief"))?.props.value).toBe(brief);
  await press("duplicate-role");
  await fits();
  expect((await find("role-brief"))?.props.value).toBe(brief);
  await press("rename-role");
  await input("role-name", "A11y");
  await press("role-done");
  expect((await find("seat:3"))?.text).toContain("A11y");
  await input("role-brief", "Independent copy");
  await press("seat:2");
  expect((await find("role-brief"))?.props.value).toBe(brief);
  await press("seat:3");
  await press("remove-role");
  expect(await find("seat:3")).toBeUndefined();
  await press("map-back");
  await press("keep-plan");
  expect(await find("seat:2")).toBeDefined();
  await press("map-back");
  await press("reset-plan");
  expect(await find("template:trial")).toBeDefined();
  expect(await find("seat:2")).toBeUndefined();
  await input("map-goal", "Manual fixture");
  await press("manual-team");
  expect(await find("review-role")).toBeUndefined();
  expect(await find("add-role")).toBeDefined();
  expect(writes).toHaveLength(0);
  await ui.unmount();
});

test("An unavailable focus API leaves a clickable task, without retrying on refresh", async ($, on) => {
  const { ui, press, input, find, notices, writes, fits } = await setup($, on);
  await press("seat:2");
  const key = (await find("role-brief"))?.key;
  await press("duplicate-role");
  await ui.redraw({ ...pane.props, isFocused: false });
  expect((await find("role-brief"))?.props.label).toBe(" Click Brief");
  expect((await find("role-brief"))?.key).not.toBe(key);
  expect(notices).toEqual(["Click the task text to type"]);
  await fits();
  await ui.redraw(pane.props);
  await input("role-brief", "Only the copy");
  await press("seat:2");
  expect((await find("role-brief"))?.props.value).not.toBe("Only the copy");
  expect(notices).toHaveLength(1);
  await press("add-role");
  await press("add:Reviewer");
  expect(notices).toHaveLength(2);
  expect(writes).toHaveLength(0);
  await ui.unmount();
});

test("Goal edits keep trailing task notes in place and require a choice for ambiguous overrides", async ($, on) => {
  const { ui, press, input, find, writes } = await setup($, on);
  await press("seat:2");
  await press("review-role");
  await input("member-brief", "Check\n\nGoal: Review checkout\nOnly analyze B.\n");
  const change = async (goal: string) => {
    await press("offer-back");
    await press("edit-goal");
    for (const value of ["", "New", goal]) await input("map-goal", value);
    await press("goal-done");
    await press("review-role");
  };
  await change("New goal");
  expect((await find("member-brief"))?.props.value).toBe("Check\n\nGoal: New goal\nOnly analyze B.\n");
  const ambiguous = "Check\n\nGoal: New goal manually edited\nOnly analyze B.";
  await input("member-brief", ambiguous);
  await change("New goal again");
  expect((await find("member-brief"))?.props.value).toBe(ambiguous);
  expect(await find("member-start")).toBeUndefined();
  await input("member-brief", "Resolved task");
  await press("keep-task");
  expect((await find("member-brief"))?.props.value).toBe("Resolved task");
  expect(await find("member-start")).toBeDefined();
  expect(writes).toHaveLength(0);
  await ui.unmount();
});

test("Lineup empty draft supports a custom profile and compact editing in 24×5", async ($, on) => {
  const { ui, press, input, find, fits, writes } = await setup($, on);
  for (let i = 0; i < 3; i++) await press("remove-role");
  expect(await find("review-role")).toBeUndefined();
  await press("add-role");
  await press("profile:Reviewer");
  expect(await find("add:custom")).toBeUndefined();
  await input("custom-name", "検証チーム");
  await press("add:custom");
  expect((await find("vendor:0"))?.text).toContain("Codex");
  await ui.redraw(compact);
  await fits(5);
  expect(await find("plan-tabs")).toBeDefined();
  await press("vendor:0");
  await fits(5);
  await press("pick:claude");
  await press("role-model");
  await fits(5);
  await press("model:haiku");
  await press("rename-role");
  await fits(5);
  await input("role-brief", "Verify accessible labels");
  await press("role-done");
  expect(await find("review-role")).toBeDefined();
  await press("add-role");
  await fits(5);
  await press("add:Builder");
  expect(await find("include-role")).toBeDefined();
  expect(await find("review-role")).toBeUndefined();
  await press("next-seat");
  await press("plan-tabs");
  await fits(5);
  expect(await find("agents")).toBeDefined();
  await press("team");
  await ui.redraw(pane.props);
  expect((await find("role-model"))?.text).toContain("haiku");
  expect((await find("role-brief"))?.props.value).toBe("Verify accessible labels");
  expect(writes).toHaveLength(0);
  await ui.unmount();
});

test("A started role cannot be changed or offered for review after a redraw", async ($, on) => {
  let saved: { shape: string; value: Planner } | undefined;
  on("state.set", { key: "planner" }, (_, e, next) => { saved = e.value; return next(e); });
  const instance = "22222222-2222-4222-8222-222222222222";
  let launched: { shape: string; value: Planner } | undefined;
  on("state.get", { key: "planner" }, (_, e, next) => launched ? { value: { version: 100, value: launched } } : next(e));
  let failed = false;
  const agent = { id: "agent", instance, agent: "codex", status: "idle", specialist: true, cwd: "/work", sandbox: "read-only", transcript: "/local" };
  on("state.get", { key: "view" }, (_, e, next) => {
    if (!launched) return next(e);
    const rows = [{ ...agent, instance: "other", report: "/private/unrelated.md" },
      { ...agent, ...(failed ? { reportFailed: true as const } : { report: "/reports/output.md" }) }];
    return { value: { version: 100, value: { shape: "agents-3", value: { shown: true, rows } } } };
  });
  const { ui, find, press, writes } = await setup($, on);
  await press("seat:2");
  const id = saved?.value.selected;
  if (!saved || !id) throw new Error("No selected reviewer");
  launched = { ...saved, value: { ...saved.value, attempts: { [id]: { agent: "codex", result: "Sent", started: true, instance } } } };
  for (const props of [pane.props, compact]) {
    await ui.redraw(props);
    expect(await find("seat:2")).toBeDefined();
    if (props.placement === "dock") expect(await ui.find({ type: "Text", text: /1 started/ })).toBeDefined();
    expect(JSON.stringify(await ui.drawn())).not.toContain("unrelated.md");
    if (failed) expect((await find("draft-info"))?.text).toContain("Report failed");
    else expect(await ui.find({ type: "Text", text: /reports\/output.md/ })).toBeDefined();
    failed = true;
    for (const key of ["review-role", "role-brief", "rename-role", "remove-role", "toggle:2", "vendor:2", "role-output", "edit-goal"]) {
      expect(await find(key)).toBeUndefined();
    }
  }
  expect(writes).toHaveLength(0);
  await ui.unmount();
});
