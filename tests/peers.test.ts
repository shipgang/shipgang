import { expect, mock, test } from "claude-code/testing";
import { paneAt } from "./dock-rows";
import type { On } from "claude-code";

const pane = paneAt(46, 26);
const command = { command: "shipgang", args: "peers", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } } as const;
const busy = { name: "review", ref: "aabb11", status: "busy" };
const idle = { ...busy, ref: "aaccee", status: "idle" };
const key = "peer:review [aabb11]";

function setup(on: On) {
  const clock = mock.clock(on);
  const state = { rows: [busy, idle], calls: 0, refused: false, lost: false, pause: undefined as undefined | (() => Promise<void>), sent: [] as string[] };
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [] }));
  on("mcp.call", () => ({ value: { content: [], structuredContent: { panelProtocol: "intent-v1", sessions: [] }, isError: false } }));
  on("tool.call", { tool: "ListAgents" }, async () => {
    state.calls++;
    if (state.pause) await state.pause();
    return { result: { listing: "", sections: [
      { kind: "remote", total: 1, rows: [{ ...idle, name: "cloud", ref: "000000" }] },
      { kind: "subagents", total: 1, rows: [{ ...busy, name: "child", ref: "111111" }] },
      { kind: "sessions", total: state.rows.length, rows: state.rows },
    ] } };
  });
  on("session.send", (_, e) => {
    state.sent.push(e.to + ":" + e.text);
    if (state.lost) throw new Error("lost receipt");
    return state.refused ? { isDelivered: false, reason: "blocked" } : { isDelivered: true };
  });
  return { state, clock };
}

test("compact peer labels preserve full graphemes and leave the address untouched", async ($, on) => {
  const { state } = setup(on);
  const name = "研究員甲乙丙👩‍💻";
  state.rows = [{ ...busy, name }];
  await $.command.run(command);
  const ui = await $.ui.mount({ ...pane, props: { ...pane.props, bodyColumns: 24, placement: "inline", scroll: { offset: 0, bodyRows: 5 } } });
  expect((await ui.find({ key: "choose:aabb11" }))?.text).toMatch(/^研究員… +\[aabb11\] +busy$/);
  await ui.press({ key: "choose:aabb11" });
  expect(await ui.find({ key: "peer:" + name + " [aabb11]" })).toBeDefined();
  await ui.unmount();
});

test("hover cards keep stable refs and the recipient survives resizing without sending", async ($, on) => {
  const { state } = setup(on);
  const name = "r".repeat(247);
  state.rows = [{ ...busy, name }, { ...idle, name }];
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  expect(await ui.find({ key: "filter" })).toBeDefined();
  expect((await ui.find({ key: "choose:aabb11" }))?.text).toMatch(/^r+… busy Claude · Native · \[aabb11\] +Message/);
  expect((await ui.find({ key: "choose:aaccee" }))?.text).toMatch(/idle Claude · Native · \[aaccee\] /);
  await ui.press({ key: "choose:aabb11" });
  expect(await ui.find({ type: "Text", text: /May start a paid Claude turn/ })).toBeDefined();
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
  expect((await ui.findAll({ type: "Box" })).some(b => b.props.borderStyle)).toBe(false);
  expect((await ui.find({ key: "peer-address" }))?.text).toContain("[aabb11]");
  await ui.press({ key: "peer-address" });
  let full = "";
  for (;;) {
    full += (await ui.findAll({ type: "Text" })).filter(t => /^r|^ *\[/.test(t.text)).map(t => t.text).join("");
    if (!await ui.find({ key: "address-next" })) break;
    await ui.press({ key: "address-next" });
  }
  expect(full).toBe(name + " [aabb11]");
  await ui.press({ key: "peer-compose" });
  expect(state.sent).toHaveLength(0);
  await ui.unmount();
});

test("discovery is explicit; namesakes use different refs, drafts and receipts", async ($, on) => {
  const { state } = setup(on);
  await $.command.run({ ...command, args: "" });
  const ui = await $.ui.mount(pane);
  expect(state.calls).toBe(0);
  state.rows.push({ ...busy, name: "spoof [112233]", ref: "aabb22" }, { ...idle, name: "no-ref", ref: "" });
  await ui.press({ key: "peers" });
  expect((await ui.findAll({ type: "Button" })).filter(b => b.key?.startsWith("choose:"))).toHaveLength(2);
  await ui.input({ key: "filter", text: "aabb", kind: "change" });
  expect(await ui.find({ key: "choose:aaccee" })).toBeUndefined();
  await ui.input({ key: "filter", text: "", kind: "change" });
  await ui.press({ key: "choose:aabb11" });
  await ui.input({ key, text: "draft", kind: "change" });
  await ui.press({ key: "back" });
  await ui.press({ key: "choose:aaccee" });
  expect(await ui.find({ key })).toBeUndefined();
  await ui.input({ key: "peer:review [aaccee]", text: "hello", kind: "submit" });
  expect(state.sent).toHaveLength(0);
  await ui.press({ key: "send:peer:review [aaccee]" });
  expect(await ui.find({ type: "Text", text: /Queued · receiver may hold or drop/ })).toBeDefined();
  await ui.press({ key: "back" });
  await ui.press({ key: "choose:aabb11" });
  expect(await ui.find({ type: "Text", text: /Queued/ })).toBeUndefined();
  state.rows.reverse();
  await ui.input({ key, text: "draft", kind: "submit" });
  await ui.press({ key: "send:" + key });
  expect(state.sent).toEqual(["review [aaccee]:hello", "review [aabb11]:draft"]);
  expect(state.calls).toBe(3);
  await ui.unmount();
});

test("peer names keep meaningful joiners and omit hidden controls", async ($, on) => {
  const { state } = setup(on);
  const names = ["👩‍💻", "می‌روم", "क्‍ष", "abc͏", "abc️", "ab‍c", "abㅤ"];
  state.rows = names.map((name, i) => ({ ...busy, name, ref: "ada00" + i }));
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  const buttons = (await ui.findAll({ type: "Button" })).filter(b => b.key?.startsWith("choose:"));
  expect(buttons.map(b => b.key)).toEqual(["choose:ada000", "choose:ada001", "choose:ada002"]);
  await ui.unmount();
});

test("unique bare names and oversized targets cannot replace a precise local ref", async ($, on) => {
  const { state } = setup(on);
  state.rows = [{ ...busy, ref: "" }, { ...idle, name: "x".repeat(300) }];
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  expect(await ui.find({ type: "Text", text: /only unique local refs/ })).toBeDefined();
  expect((await ui.findAll({ type: "Button" })).filter(b => b.key?.startsWith("choose:"))).toHaveLength(0);
  expect(state.sent).toHaveLength(0);
  await ui.unmount();
});

test("hidden peer text is refused before dispatch, visible joiners retain identity", async ($, on) => {
  const { state } = setup(on);
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  await ui.press({ key: "choose:aabb11" });
  await ui.input({ key, text: "test​hidden", kind: "submit" });
  await ui.press({ key: "send:" + key });
  expect(await ui.find({ type: "Text", text: /remove hidden/ })).toBeDefined();
  expect(state.sent).toHaveLength(0);
  await ui.input({ key, text: "hello 👩‍💻", kind: "submit" });
  await ui.press({ key: "send:" + key });
  expect(state.sent).toEqual(["review [aabb11]:hello 👩‍💻"]);
  await ui.unmount();
});

test("reject missing, stale, duplicate or renamed refs; never retry a refusal", async ($, on) => {
  const { state, clock } = setup(on);
  await $.command.run(command);
  const ui = await $.ui.mount({ ...pane, props: { ...pane.props, placement: "inline", scroll: { offset: 0, bodyRows: 5 } } });
  await ui.press({ key: "choose:aabb11" });
  for (const rows of [[], [idle], [busy, busy], [{ ...busy, name: "review [001122]" }], [{ ...busy, name: "other" }], [{ ...busy, ref: "" }]]) {
    state.rows = rows;
    await ui.input({ key, text: "once", kind: "submit" });
    await ui.press({ key: "send:" + key });
    expect(await ui.find({ type: "Text", text: /Recipient unavailable/ })).toBeDefined();
  }
  expect(state.sent).toHaveLength(0);
  state.rows = [busy];
  state.refused = true;
  await ui.input({ key, text: "once", kind: "submit" });
  await ui.press({ key: "send:" + key });
  await clock.advance(8000);
  expect(await ui.find({ type: "Text", text: /Not delivered/ })).toBeDefined();
  expect(state.sent).toHaveLength(1);
  await ui.unmount();
});

test("Unconfirmed native delivery keeps the target locked across Back; the same click cannot replay it", async ($, on) => {
  const { state } = setup(on);
  state.lost = true;
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  await ui.press({ key: "choose:aabb11" });
  await ui.input({ key, text: "once", kind: "change" });
  await Promise.all([ui.press({ key: "send:" + key }), ui.press({ key: "send:" + key })]);
  await ui.press({ key: "back" });
  await ui.press({ key: "choose:aabb11" });
  expect(await ui.find({ type: "Text", text: /do not resend/ })).toBeDefined();
  expect(await ui.find({ key: "send:" + key })).toBeUndefined();
  state.rows = [{ ...busy, name: "renamed" }];
  await ui.press({ key: "back" });
  await ui.press({ key: "refresh" });
  expect((await ui.find({ key: "choose:aabb11" }))?.text).toContain("Check");
  await ui.press({ key: "choose:aabb11" });
  expect(await ui.find({ type: "Text", text: /do not resend/ })).toBeDefined();
  expect(await ui.find({ type: "Input" })).toBeUndefined();
  expect(state.sent).toEqual(["review [aabb11]:once"]);
  await ui.unmount();
});

test("Native rediscovery cannot dispatch after leaving and reopening the same address", async ($, on) => {
  const { state } = setup(on);
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  await ui.press({ key: "choose:aabb11" });
  await ui.input({ key, text: "stale draft", kind: "change" });
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const pending = new Promise<void>(resolve => { entered = resolve; });
  state.pause = () => { entered(); return wait; };
  const click = ui.press({ key: "send:" + key });
  await pending;
  await ui.press({ key: "back" });
  await ui.press({ key: "choose:aabb11" });
  release();
  await click;
  expect(state.sent).toHaveLength(0);
  expect((await ui.find({ key }))?.props.value).toBe("stale draft");
  await ui.unmount();
});
