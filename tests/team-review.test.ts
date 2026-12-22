import { expect, mock, test, type Engine } from "claude-code/testing";
import type { On } from "claude-code";
import type { TeamQuery, TeamSnapshot, TeamSummary, TeamTask } from "../types";
import { openBoard, reply } from "./board-entry";

const props = { title: "ShipGang", isFocused: true, bodyColumns: 82, placement: "inline", scroll: { offset: 0, bodyRows: 6 }, view: {} } as const;
const done: TeamTask = { id: 1, title: "Shipped", state: "done", depends: [], missing: [], owner: "QA", priority: 1,
  brief: "", criteria: "", evidence: "Checked", revision: 1, generation: 0, attempt: 1, reason: "" };
const review: TeamTask = { ...done, id: 22, title: "Inspect", state: "in_review" };

async function setup($: Engine, on: On, empty = false) {
  const clock = mock.clock(on);
  const row = { ...review };
  const current: TeamSummary = { board: "project", mode: "owner", epoch: 1, revision: 3, cwd: "/repo", latest: 50,
    unread: 8, attention: 4, reviews: 2 };
  const state = { queries: [] as TeamQuery[], writes: 0, failed: false, stale: false };
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("session.cwd", () => ({ value: "/repo" }));
  on("mcp.call", (_, e) => {
    if (e.tool === "agent_list") return { value: { isError: false, content: [], structuredContent: { panelProtocol: "intent-v1", sessions: [] } } };
    if (e.tool === "agent_check") return reply('{"checks":[]}');
    if (e.tool === "team_status") return state.failed ? reply("offline", true) : reply(JSON.stringify({ ...current, enabled: true }));
    if (e.tool !== "team_view") { state.writes++; return reply("unexpected", true); }
    const query = e.args as TeamQuery;
    state.queries.push(query);
    const filtered = query.state === "in_review";
    const tasks = query.id ? [row] : filtered ? [query.offset ? { ...row, id: 23 } : row] : [done, row];
    const page: TeamSnapshot = { current: empty ? undefined : current, tasks: empty ? [] : tasks, more: !empty && !query.id && !query.offset,
      next: tasks.length, events: [], watches: [], dependents: [24, 25], impact: [] };
    return reply(state.stale ? "{}" : JSON.stringify(page));
  });
  await $.command.run({ command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 86, isFullscreen: true } });
  const ui = await $.ui.mount({ plugin: "shipgang", component: "Pane", requestId: "shipgang", surface: "terminal", props });
  await openBoard(ui);
  const press = (key: string) => ui.press({ key });
  const find = (key: string) => ui.find({ key });
  return { current, state, ui, press, find, clock, row };
}

test("Plan roles is independent of opening or claiming a board", async ($, on) => {
  const { state, ui, press, find } = await setup($, on, true);
  expect(await find("team-slug")).toBeDefined();
  expect(await ui.findAll({ key: "plan-roles" })).toHaveLength(1);
  await press("plan-roles");
  expect(await find("map-goal")).toBeDefined();
  await press("board-shortcut");
  expect(await find("team-slug")).toBeDefined();
  expect(state.writes).toBe(0);
  await ui.unmount();
});

test("Board puts review first, opens a server-wide review filter and restores the exact page", async ($, on) => {
  const { state, ui, press, find } = await setup($, on);
  for (const layout of [props, { ...props, placement: "dock" as const, bodyColumns: 48, scroll: { offset: 0, bodyRows: 26 } }]) {
    await ui.redraw(layout);
    const keys = (await ui.findAll({ type: "Button" })).map(b => b.key).filter(k => k?.startsWith("team-task:"));
    expect(keys).toEqual(["team-task:22", "team-task:1"]);
    expect((await find("team-filter:in_review"))?.text).toContain("Review 2");
    expect((await find("team-tab:inbox"))?.text).toContain("Inbox 8");
  }
  await press("team-filter:in_review");
  expect(state.queries.at(-1)).toEqual({ tab: "board", state: "in_review" });
  expect(await ui.findAll({ key: "team-filter:all" })).toHaveLength(1);
  await press("team-task:22");
  await press("team-accept");
  expect(await ui.find({ type: "Text", text: /2 direct dependents: #24, #25/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /does not start another task/ })).toBeDefined();
  await press("team-discard");
  await press("team-back");
  await press("team-next");
  expect(state.queries.at(-1)).toEqual({ tab: "board", state: "in_review", offset: 1 });
  expect(await find("team-task:23")).toBeDefined();
  await press("team-filter:all");
  expect(state.queries.at(-1)).toEqual({ tab: "board" });
  expect(state.writes).toBe(0);
  await ui.unmount();
});

test("Accept stays closed on missing evidence or prerequisites, including after refreshing an open review", async ($, on) => {
  const { ui, press, find, state, row } = await setup($, on);
  await press("team-task:22");
  await press("team-accept");
  expect(await find("team-confirm-accept")).toBeDefined();
  row.missing = [3];
  await press("team-refresh");
  expect(await find("team-confirm-accept")).toBeUndefined();
  await press("team-discard");
  expect(await find("team-accept")).toBeUndefined();
  row.missing = [];
  row.evidence = "   ";
  await press("team-refresh");
  expect(await find("team-accept")).toBeUndefined();
  expect(await find("team-reject")).toBeDefined();
  expect(state.writes).toBe(0);
  await ui.unmount();
});

test("Lost status, reader and legacy snapshots never borrow the page or attention count", async ($, on) => {
  const { current, state, ui, press, find, clock } = await setup($, on);
  const label = async () => (await find("team-filter:in_review"))?.text;
  expect(await label()).toContain("Review 2");
  state.failed = true;
  await clock.advance(5000);
  expect(await label()).toBe("Review ›");
  state.failed = false;
  current.mode = "reader";
  await press("team-refresh");
  expect(await label()).toBe("Review ›");
  current.mode = "owner";
  current.reviews = undefined;
  await press("team-refresh");
  expect(await label()).toBe("Review ›");
  state.stale = true;
  await press("team-refresh");
  expect(await find("team-filter:in_review")).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Stale/ })).toBeDefined();
  expect(state.writes).toBe(0);
  await ui.unmount();
});
