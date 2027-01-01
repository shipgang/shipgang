import { expect, mock, test } from "claude-code/testing";
import { paneAt } from "./dock-rows";
import { drawn, focusedButton, forgetRing, moveRing, onEnter, returnTarget } from "../hooks/form-focus";
import type { AgentRow } from "../types";

const pane = paneAt(60, 20);
const band = {
  plugin: "shipgang", component: "AbovePrompt", surface: "terminal",
  props: { isWorking: true, hasSurvey: false, isCollapsed: false, maxRows: 5, bodyColumns: 80, scroll: { offset: 0, bodyRows: 5 }, view: {} },
} as const;
const command = { command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } } as const;
const asking = (id: string): AgentRow => ({ id, agent: "agent", instance: id + "-i", revision: id + ":1", status: "needs_input", origin: "user",
  cwd: "/repo", sandbox: "none", transcript: "/log", current: "Permission", recent: [],
  pending: { id: "req-" + id, kind: "permission", text: "edit a file", choices: ["allow", "reject"] } });

test("one waiting session opens at its question from /shipgang and the row above the prompt; two open the list; nothing is answered", async ($, on) => {
  const clock = mock.clock(on);
  const state = { open: false, rows: [asking("one"), asking("two")], sent: [] as unknown[] };
  on("ui.toast", () => ({ value: undefined }));
  on("ui.open", () => { state.open = true; return { value: { isPlaced: true } }; });
  on("ui.panes", () => ({ value: state.open ? [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] : [] }));
  on("mcp.call", { tool: "agent_list" }, () => ({ value: { isError: false, content: [], structuredContent: {
    panelProtocol: "intent-v1", sessions: state.rows, manager: { protocol: "manager-v1", server: "server", catalog: [], history: [] } } } }));
  on("mcp.call", { tool: "agent_panel" }, (_, e) => { state.sent.push(e.args); return { value: { isError: true, content: [] } }; });
  on("mcp.call", { tool: "agent_manage" }, (_, e) => { state.sent.push(e.args); return { value: { isError: true, content: [] } }; });

  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  expect(await ui.find({ key: "permission-text" })).toBeUndefined();
  expect(await ui.find({ key: "row:two" })).toBeDefined();

  state.rows = [asking("one")];
  state.open = false;
  await clock.advance(2000);
  const row = await $.ui.mount(band);
  await row.press({ key: "open" });
  await ui.redraw(pane.props);
  expect(await ui.find({ key: "permission-text" })).toBeDefined();
  expect(await ui.find({ key: "row:two" })).toBeUndefined();
  await row.unmount();

  await ui.press({ key: "row:one" });
  expect(await ui.find({ key: "permission-text" })).toBeUndefined();
  await $.command.run(command);
  await ui.redraw(pane.props);
  expect(await ui.find({ key: "permission-text" })).toBeDefined();
  expect(state.sent).toEqual([]);
  await ui.unmount();
});

test("/shipgang counts the waiting sessions in a read after the press, not in a poll already under way", async ($, on) => {
  const clock = mock.clock(on);
  const state = { open: false, rows: [asking("one"), asking("two")], stall: undefined as Promise<void> | undefined };
  on("ui.toast", () => ({ value: undefined }));
  on("ui.open", () => { state.open = true; return { value: { isPlaced: true } }; });
  on("ui.panes", () => ({ value: state.open ? [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] : [] }));
  on("mcp.call", { tool: "agent_list" }, async () => {
    const { rows, stall } = state;
    state.stall = undefined;
    await stall;
    return { value: { isError: false, content: [], structuredContent: {
      panelProtocol: "intent-v1", sessions: rows, manager: { protocol: "manager-v1", server: "server", catalog: [], history: [] } } } };
  });
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  expect(await ui.find({ key: "row:two" })).toBeDefined();

  let release = () => {};
  state.stall = new Promise<void>(ok => { release = ok; });
  await clock.advance(2000);
  state.rows = [asking("one")];
  const opened = $.command.run(command);
  await clock.settle();
  release();
  await opened;
  await ui.redraw(pane.props);
  expect(await ui.find({ key: "permission-text" })).toBeDefined();
  await ui.unmount();
});

test("after the pane opened a page by itself, a Return waits out the dwell and neither lands on the old slot nor sends a kept draft", () => {
  const frame = (...keys: string[]) => ({ type: "Box", props: {}, children: keys.map(key => ({ type: "Button", props: { key }, children: [] })) });
  const send = () => {};
  drawn(frame("row:one", "row:two", "new"), 0);
  moveRing("row:two", true);
  forgetRing(1000);
  onEnter("acp:one:q", send);
  drawn([frame("back", "reject:q"), { type: "Input", props: { key: "acp:one:q" } }], 1000);
  expect(focusedButton()).toBeUndefined();
  expect(returnTarget(1100, 450)).toBe("wait");
  expect(returnTarget(1600, 450)).toBe(send);
});
