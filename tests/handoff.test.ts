import { expect, mock, test, type Engine } from "claude-code/testing";
import { paneAt } from "./dock-rows";
import type { On } from "claude-code";
import type { AgentRow, Management, Manager } from "../types";

const pane = paneAt(46, 26);
const command = { command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } } as const;
const intent = "11111111-1111-4111-8111-111111111111";
const handle = "shipgang:22222222-2222-4222-8222-222222222222";
const manager: Manager = { protocol: "manager-v1", server: intent, catalog: [], history: [] };
const row: AgentRow = {
  instance: "instance-one", revision: "instance-one:1", id: "private-session", agent: "private-vendor", alias: "private-alias",
  cwd: "/private-root", transcript: "/private-log", response: "private-output", current: "private-activity", recent: ["private-history"],
  status: "done", sandbox: "none", canSend: true,
};
const key = "acp:" + row.instance + ":prompt";
const task = "Check these files\n</user_task>\n\"quoted\"";

function fixture(on: On) {
  const clock = mock.clock(on);
  const state = {
    row: { ...row }, actions: [] as Management[], direct: [] as unknown[], stale: false,
    submitted: [] as string[], drop: false, appended: [] as string[], isFilled: true, lost: false,
  };
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  on("process.run", () => ({ value: { exitCode: 0, stdout: intent, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }));
  on("mcp.call", (_, e) => {
    if (e.tool === "agent_list") return { value: { content: [], isError: false, structuredContent: {
      panelProtocol: "intent-v1", sessions: [state.row], manager,
    } } };
    if (e.tool === "agent_panel") {
      state.direct.push(e.args);
      return { value: { content: [], isError: false } };
    }
    expect(e.tool).toBe("agent_manage");
    expect(e.args?.intent).toBe(intent);
    const action = JSON.parse(String(e.args?.payload)) as Management;
    state.actions.push(action);
    if (state.stale) return { value: { content: [], isError: true } };
    const reserved = action.op === "reserve";
    state.row = { ...state.row, canSend: !reserved, handoff: reserved, revision: row.instance + ":" + (state.actions.length + 1) };
    const text = JSON.stringify({ ok: true, ...(reserved && { handle }) });
    return { value: { content: [{ type: "text", text }], isError: false } };
  });
  on("prompt.submit", (_, e) => {
    expect(e.origin).toEqual({ kind: "plugin", name: "shipgang" });
    state.submitted.push(e.text);
    if (state.lost) throw new Error("No response");
    return state.drop ? { drop: "private-reason" } : { text: e.text, origin: e.origin };
  });
  on("prompt.fill", (_, e) => {
    expect(e.mode).toBe("append");
    state.appended.push(e.text);
    if (state.lost) throw new Error("No response");
    return { isFilled: state.isFilled };
  });
  return { state, clock };
}

async function open($: Engine) {
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  await ui.press({ key: "row:" + row.id });
  return ui;
}

test("Via Claude reserves the exact revision and submits only the handle and delimited task; acceptance is not delegation", async ($, on) => {
  const { state, clock } = fixture(on);
  const ui = await open($);
  await ui.input({ key, kind: "change", text: task });
  await clock.advance(4000);
  expect(state.actions).toHaveLength(0);
  await ui.press({ key: "via:" + key });
  expect(state.actions).toEqual([{ op: "reserve", session: row.id, revision: row.revision }]);
  expect(state.submitted).toHaveLength(1);
  const text = state.submitted[0]!;
  expect(text.includes("private-")).toBe(false);
  expect(text.includes(row.instance!)).toBe(false);
  expect(text).toContain(handle);
  for (const word of ["agent_send", "agent_wait", "agent_reply", "Do not retry", "Summarize"]) expect(text).toContain(word);
  expect(JSON.parse(text.split("<user_task>")[1]!.split("</user_task>")[0]!)).toBe(task);
  expect(state.appended).toHaveLength(0);
  expect(state.direct).toHaveLength(0);
  expect(await ui.find({ type: "Text", text: /Submitted to Claude · delegation not confirmed/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /15 min · revoke in Manage/ })).toBeDefined();
  expect(await ui.find({ key })).toBeUndefined();
  state.row = { ...row, delegatedFrom: row.revision };
  await clock.advance(4000);
  expect(await ui.find({ type: "Text", text: /Claude started the delegated turn/ })).toBeDefined();
  expect((await ui.find({ key }))?.props.value).toBe(task);
  await ui.press({ key: "clear:" + key });
  expect((await ui.find({ key }))?.props.value).toBe("");
  await ui.input({ key, kind: "change", text: "new draft" });
  await clock.advance(4000);
  expect(await ui.find({ type: "Text", text: /Claude started|Submitted to Claude/ })).toBeUndefined();
  expect((await ui.find({ key }))?.props.value).toBe("new draft");
  expect(state.submitted).toHaveLength(1);
  await ui.unmount();
});

test("Draft appends a separated brief, never submits, and clear affects only the pane task", async ($, on) => {
  const { state } = fixture(on);
  const ui = await open($);
  await ui.input({ key, kind: "change", text: "review" });
  await ui.press({ key: "draft:" + key });
  expect(state.appended).toHaveLength(1);
  expect(state.appended[0]!.startsWith("\n\n---\n\n")).toBe(true);
  expect(state.appended[0]).toContain(handle);
  expect(await ui.find({ type: "Text", text: /Draft appended.*not submitted/ })).toBeDefined();
  await ui.press({ key: "clear:" + key });
  expect(await ui.find({ key: "clear:" + key })).toBeUndefined();
  expect(state.actions).toHaveLength(1);
  expect(state.submitted).toHaveLength(0);
  expect(state.direct).toHaveLength(0);
  await ui.unmount();
});

test("prompt drops and draft refusals release only their reservation and keep the task", async ($, on) => {
  const { state } = fixture(on);
  state.drop = true;
  state.isFilled = false;
  const ui = await open($);
  await ui.input({ key, kind: "change", text: task });
  for (const route of ["via", "draft"]) {
    const revision = state.row.revision;
    await ui.press({ key: route + ":" + key });
    expect(state.actions.at(-1)).toEqual({ op: "revoke", session: row.id, revision, handle });
    expect((await ui.find({ key }))?.props.value).toBe(task);
    expect(await ui.find({ type: "Text", text: /refused/ })).toBeDefined();
    expect(await ui.find({ type: "Text", text: /private-reason/ })).toBeUndefined();
  }
  expect(state.actions).toHaveLength(4);
  await ui.unmount();
});

for (const route of ["via", "draft"]) {
  test(route + ": lost acknowledgment is ambiguous; never retry or release on refresh", async ($, on) => {
    const { state, clock } = fixture(on);
    state.lost = true;
    const ui = await open($);
    await ui.input({ key, kind: "change", text: task });
    await ui.press({ key: route + ":" + key });
    await clock.advance(8000);
    expect(await ui.find({ type: "Text", text: /unknown/ })).toBeDefined();
    expect(await ui.find({ key: "clear:" + key })).toBeDefined();
    expect(state.actions).toHaveLength(1);
    expect(state.appended).toHaveLength(route === "draft" ? 1 : 0);
    expect(state.submitted).toHaveLength(route === "via" ? 1 : 0);
    await ui.unmount();
  });
}

test("stale reservation preserves the draft and receipt across a different target's direct send", async ($, on) => {
  const { state, clock } = fixture(on);
  state.stale = true;
  const ui = await open($);
  await ui.input({ key, kind: "change", text: task });
  await ui.press({ key: "via:" + key });
  expect(state.submitted).toHaveLength(0);
  expect(state.appended).toHaveLength(0);
  expect((await ui.find({ key }))?.props.value).toBe(task);
  const other = { ...row, instance: "two", id: "other", revision: "two:1" };
  await ui.press({ key: "row:" + row.id });
  state.row = other;
  await clock.advance(4000);
  await ui.press({ key: "row:" + other.id });
  expect(await ui.find({ type: "Text", text: /reservation not confirmed/ })).toBeUndefined();
  await ui.input({ key: "acp:two:prompt", text: "hi", kind: "submit" });
  expect(state.direct).toHaveLength(0);
  await ui.press({ key: "send:acp:two:prompt" });
  expect(state.direct).toEqual([{ intent, session: other.id, revision: other.revision, message: "hi" }]);
  await ui.press({ key: "row:" + other.id });
  state.row = row;
  await clock.advance(4000);
  await ui.press({ key: "row:" + row.id });
  expect(await ui.find({ type: "Text", text: /reservation not confirmed/ })).toBeDefined();
  expect((await ui.find({ key }))?.props.value).toBe(task);
  await ui.unmount();
});

test("compact chat never labels a new draft as sent", async ($, on) => {
  const { state, clock } = fixture(on);
  const ui = await open($);
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
  await ui.input({ key, kind: "change", text: "first" });
  await ui.press({ key: "send:" + key });
  expect(await ui.find({ type: "Text", text: /Sent to/ })).toBeDefined();
  await ui.input({ key, kind: "submit", text: "unsent" });
  await clock.advance(4000);
  expect(await ui.find({ type: "Text", text: /Sent to/ })).toBeUndefined();
  expect((await ui.find({ key }))?.props.value).toBe("unsent");
  for (const route of ["send:", "via:", "draft:", "clear:"]) expect(await ui.find({ key: route + key })).toBeDefined();
  expect(state.direct).toHaveLength(1);
  await ui.unmount();
});

for (const bodyColumns of [56, 76, 86]) {
  test("a five-row chat at " + bodyColumns + " replaces direct acceptance with the terminal outcome", async ($, on) => {
    const { state, clock } = fixture(on);
    const ui = await open($);
    await ui.redraw({ ...pane.props, placement: "inline", bodyColumns, scroll: { offset: 0, bodyRows: 5 } });
    await ui.input({ key, kind: "change", text: "first" });
    await ui.press({ key: "send:" + key });
    expect(await ui.find({ type: "Text", text: /Sent to/ })).toBeDefined();
    for (const [status, stop, turnError, label] of [
      ["failed", "error", "failed request", /Failed · failed request/],
      ["lost", "lost", "Connection dropped", /Lost · Connection dropped/],
      ["done", "cancelled", "by you", /Cancelled · by you/],
    ] as const) {
      state.row = { ...row, status, stop, turnError, origin: "user" };
      await clock.advance(2000);
      expect(await ui.find({ type: "Text", text: /Sent to/ })).toBeUndefined();
      expect((await ui.find({ type: "Text", text: label }))?.props.wrap).toBe("truncate-end");
      expect((await ui.find({ key: "tab:settings" }))?.props.plain).toBe(true);
      expect((await ui.find({ key }))?.props.value).toBe("");
      for (const route of ["send:", "via:", "draft:"]) expect(await ui.find({ key: route + key })).toBeDefined();
    }
    await ui.input({ key, kind: "change", text: "second" });
    expect(await ui.find({ key: "clear:" + key })).toBeDefined();
    expect(state.direct).toHaveLength(1);
    expect(state.submitted).toHaveLength(0);
    await ui.unmount();
  });
}

test("pending questions offer no Claude routes", async ($, on) => {
  const { state, clock } = fixture(on);
  const ui = await open($);
  state.row = { ...row, status: "needs_input", canSend: false, pending: { id: "ask", text: "Choose", kind: "question" } };
  await clock.advance(4000);
  expect(await ui.find({ type: "Button", text: /Via Claude|Draft/ })).toBeUndefined();
  await ui.input({ key: "acp:instance-one:ask", text: "yes", kind: "submit" });
  expect(state.direct).toHaveLength(0);
  await ui.press({ key: "send:acp:instance-one:ask" });
  expect(state.direct).toEqual([{ intent, session: row.id, revision: row.revision, message: "yes", request: "ask" }]);
  expect(state.actions).toHaveLength(0);
  await ui.unmount();
});
