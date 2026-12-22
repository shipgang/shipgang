import { expect, mock, test, type Engine } from "claude-code/testing";
import type { On } from "claude-code";
import { dockRows, paneAt } from "./dock-rows";
import { installChecked } from "./installed";

const sessionId = "00000000-0000-4000-8000-000000000001";
const offer = { alias: "review", app: "dashboard", code: "0123456789abcdef01234567", expires: 300000, pid: 1 };
const pane = paneAt(46, 17);

function setup(on: On, automatic = false) {
  const clock = mock.clock(on);
  mock.store(on, automatic ? { ...installChecked, "local-terminal-v1": sessionId } : installChecked);
  const state = { offers: [offer], calls: 0, register: 0, sessionId, tools: [] as string[], auto: [] as boolean[] };
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [] }));
  on("tool.call", { tool: "ListAgents" }, () => ({ result: { listing: "", sections: [] } }));
  on("session.id", () => ({ value: state.sessionId }));
  on("env.get", () => ({ value: "uds:/fixture.sock" }));
  on("process.run", (_, e) => {
    if (e.argv[2] === "running") return { value: { exitCode: 0, stdout: JSON.stringify({ sessions: [], unavailable: [] }), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } };
    if (e.argv[2] === "local-epoch") return { value: { exitCode: 0, stdout: JSON.stringify(sessionId), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } };
    if (e.argv[2] === "control") {
      const { data } = JSON.parse(String(e.init?.stdin));
      if (data.op === "auto") state.auto.push(data.on);
      return { value: { exitCode: 0, stdout: JSON.stringify({ ok: true, apps: [] }), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } };
    }
    expect(e.argv[2]).toBe("discover");
    state.calls++;
    return { value: { exitCode: 0, stdout: JSON.stringify({ offers: state.offers }), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } };
  });
  on("tool.list", () => ({ value: state.tools.map(name =>
    ({ name, mcp: name !== "AskUserQuestion", registeredBy: { plugin: "shipgang" } })) as never }));
  on("tool.register", (_, e) => { state.register++; return { value: { tool: "mcp__shipgang__" + e.name } }; });
  return { state, clock };
}

async function mount($: Engine, interactive = true) {
  await $.session.start({ isInteractive: interactive, surface: "terminal", cwd: "/" });
  await $.command.run({ command: "shipgang", args: "peers", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  return $.ui.mount(pane);
}


test("Pair one app precedes account-wide access; choosing the audience neither scans nor shares", async ($, on) => {
  const { state, clock } = setup(on);
  const ui = await mount($);
  await ui.press({ key: "apps" });
  expect(state.calls).toBe(0);
  const choices = await ui.findAll({ type: "Button" });
  expect(choices.findIndex(b => b.key === "apps-paired")).toBeLessThan(choices.findIndex(b => b.key === "apps-local"));
  expect((await ui.find({ key: "apps-local" }))?.text).toContain("Any app on this account");
  expect(await ui.find({ key: "local-review" })).toBeUndefined();
  expect(await ui.find({ key: "local-always" })).toBeUndefined();
  await ui.press({ key: "apps-local" });
  expect(state.register).toBe(0);
  expect(await ui.find({ key: "local-review" })).toBeDefined();
  expect(await ui.find({ key: "app:0" })).toBeUndefined();
  await ui.input({ key: "local-name", kind: "change", text: "bad name" });
  expect(await ui.find({ key: "local-review" })).toBeUndefined();
  await ui.input({ key: "local-name", kind: "change", text: "review" });
  await ui.press({ key: "local-review" });
  const text = (await ui.findAll({ type: "Text" })).map(x => x.text).join(" ");
  for (const part of ["@review", "OS account", "paid turns", "read and draft automatically", "tool permissions", "review every reply"]) expect(text).toContain(part);
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(17);
  expect(state.register).toBe(0);
  await ui.press({ key: "apps-cancel" });
  await ui.press({ key: "local-review" });
  expect(await ui.find({ type: "Text", text: /@review/ })).toBeDefined();
  await clock.advance(500);
  await ui.press({ key: "local-share" });
  expect(state.register).toBe(2);
  expect(state.calls).toBe(0);
  expect(await ui.find({ type: "Text", text: /not listed/ })).toBeDefined();
  await ui.unmount();
});

test("Local inline: complete policy and exact name before consent", async ($, on) => {
  const { state } = setup(on);
  const ui = await mount($);
  await ui.press({ key: "apps" });
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await ui.press({ key: "apps-local" });
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await ui.press({ key: "local-review" });
  for (let i = 0; i < 8 && await ui.find({ key: "apps-more" }); i++) {
    expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
    await ui.press({ key: "apps-more" });
  }
  expect(await ui.find({ key: "local-share" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: "Any app on this account" })).toBeDefined();
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  expect(await ui.find({ type: "Text", text: /@session-00000000/ })).toBeDefined();
  await ui.press({ key: "apps-cancel" });
  expect(state.register).toBe(0);
  expect(state.calls).toBe(0);
  await ui.unmount();
});

test("Apps: scan only on demand; review app, alias, code, cost, session and reply rights before pairing", async ($, on) => {
  const { state, clock } = setup(on);
  const ui = await mount($);
  expect(state.calls).toBe(0);
  await ui.press({ key: "apps" });
  await ui.press({ key: "apps-paired" });
  expect((await ui.find({ key: "app:0" }))?.text).toContain("dashboard");
  await ui.press({ key: "app:0" });
  const text = (await ui.findAll({ type: "Text" })).map(x => x.text).join(" ");
  for (const part of ["dashboard", "@review", "0123-4567-89AB", "00000000", "paid turns", "read and draft automatically", "review every reply", "restart"]) expect(text).toContain(part);
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(17);
  await ui.press({ key: "apps-pair" });
  expect(state.register).toBe(0);
  await ui.press({ key: "apps-cancel" });
  await ui.press({ key: "app:0" });
  await clock.advance(500);
  expect(state.calls).toBe(1);
  await ui.press({ key: "apps-pair" });
  expect(state.register).toBe(2);
  expect(await ui.find({ type: "Text", text: /Tools not listed/ })).toBeDefined();
  expect(await ui.find({ key: "apps-pair" })).toBeUndefined();
  expect(state.calls).toBe(2);
  await ui.unmount();
});

test("Apps: inline review keeps the full target and match on the final page, resize resets consent", async ($, on) => {
  const { state, clock } = setup(on);
  state.offers = Array.from({ length: 8 }, (_, i) => ({ ...offer, code: String(i) + offer.code.slice(1), app: "d".repeat(31) + i }));
  const ui = await mount($);
  await ui.press({ key: "apps" });
  await ui.press({ key: "apps-paired" });
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await ui.press({ key: "apps-next" });
  await ui.press({ key: "app:2" });
  for (let i = 0; i < 8 && await ui.find({ key: "apps-more" }); i++) {
    expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
    await ui.press({ key: "apps-more" });
  }
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  expect(await ui.find({ key: "apps-pair" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /2123-4567-89AB/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /ddddddd2/ })).toBeDefined();
  await ui.press({ key: "apps-previous" });
  await clock.advance(1000);
  await ui.redraw(pane.props);
  expect(await ui.find({ key: "apps-pair" })).toBeUndefined();
  expect(await ui.find({ key: "apps-more" })).toBeDefined();
  await ui.redraw({ ...pane.props, bodyColumns: 66, scroll: { offset: 0, bodyRows: 25 } });
  await ui.press({ key: "apps-pair" });
  expect(state.register).toBe(0);
  await ui.unmount();
});

test("Apps: noninteractive hosts do not expose app discovery or pairing", async ($, on) => {
  const { state } = setup(on);
  const ui = await mount($, false);
  expect(await ui.find({ key: "apps" })).toBeUndefined();
  expect(state.calls).toBe(0);
  await ui.unmount();
});

test("Apps: invalid discovery data and a changed session never reach registration", async ($, on) => {
  const { state, clock } = setup(on);
  state.offers = [{ ...offer, app: "wrong name" }, Object.assign({ ...offer }, { kind: "local" })];
  const ui = await mount($);
  await ui.press({ key: "apps" });
  await ui.press({ key: "apps-paired" });
  expect(await ui.find({ key: "app:0" })).toBeUndefined();
  state.offers = [offer];
  await ui.press({ key: "apps-refresh" });
  await ui.press({ key: "app:0" });
  await clock.advance(500);
  state.sessionId = sessionId.replace(/1$/, "2");
  await ui.press({ key: "apps-pair" });
  expect(state.register).toBe(0);
  expect(await ui.find({ type: "Text", text: /Apps changed/ })).toBeDefined();
  await ui.unmount();
});

test("Persistent scope survives a compact review and is never saved before tool readiness", async ($, on) => {
  const { clock, state } = setup(on);
  const ui = await mount($);
  await ui.press({ key: "apps" });
  await ui.press({ key: "apps-local" });
  await ui.press({ key: "local-always" });
  const text = (await ui.findAll({ type: "Text" })).map(x => x.text).join(" ");
  for (const part of ["This & future sessions", "resumed", "across projects", "paid turns", "review every reply"]) expect(text).toContain(part);
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(17);
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
  for (let i = 0; i < 10 && await ui.find({ key: "apps-more" }); i++) {
    expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
    await ui.press({ key: "apps-more" });
  }
  expect(await ui.find({ type: "Text", text: /This & future sessions/ })).toBeDefined();
  await ui.press({ key: "local-save" });
  expect(state.register).toBe(0);
  await clock.advance(500);
  await ui.press({ key: "local-save" });
  expect(state.register).toBe(2);
  await ui.redraw(pane.props);
  await ui.press({ key: "apps-refresh" });
  expect(await ui.find({ type: "Text", text: /Here Off · New Off/ })).toBeDefined();
  await ui.unmount();
});

test("Stopped here shows the default; global stop is reachable from compact pairing", async ($, on) => {
  const { state } = setup(on, true);
  const ui = await mount($);
  await ui.press({ key: "apps" });
  expect(await ui.find({ type: "Text", text: /Here Off · New On/ })).toBeDefined();
  await ui.press({ key: "apps-local" });
  await ui.input({ key: "local-name", kind: "change", text: "bad name" });
  await ui.redraw({ ...pane.props, bodyColumns: 24, scroll: { offset: 0, bodyRows: 6 } });
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(6);
  await ui.input({ key: "local-name", kind: "change", text: "good" });
  expect(await ui.find({ key: "local-review" })).toBeDefined();
  state.offers = [];
  await ui.press({ key: "apps-back" });
  await ui.press({ key: "apps-paired" });
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(6);
  state.offers = [offer, { ...offer, app: "app2" }];
  await ui.press({ key: "apps-refresh" });
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(6);
  await ui.press({ key: "apps-next" });
  await ui.press({ key: "local-disable-all" });
  for (let i = 0; i < 8 && await ui.find({ key: "apps-more" }); i++) await ui.press({ key: "apps-more" });
  expect(await ui.find({ type: "Text", text: /All Local sessions/ })).toBeDefined();
  expect(await ui.find({ key: "local-stop-all" })).toBeDefined();
  await ui.unmount();
});

for (const { surface, isInteractive } of [{ surface: "terminal", isInteractive: false }, { surface: null, isInteractive: false },
  { surface: "desktop", isInteractive: true }] as const) test("Local never starts on " + surface + "/" + isInteractive, async ($, on) => {
  const { state, clock } = setup(on, true);
  let reads = 0;
  on("session.info", () => { reads++; return { value: { transcriptPath: "", isHosted: false } }; });
  await $.session.start({ surface, isInteractive, cwd: "/" });
  await clock.advance(2000);
  expect(reads).toBe(0);
  expect(state.register).toBe(0);
});

test("Auto reply: full consent to turn on, one press to turn off, and it fits both sizes", async ($, on) => {
  const { state, clock } = setup(on, true);
  state.tools = ["AskUserQuestion", "mcp__shipgang__read_question", "mcp__shipgang__submit_answer"];
  on("ui.toast", () => ({ value: undefined }));
  on("session.info", () => ({ value: { transcriptPath: "", isHosted: false } }));
  on("process.spawn", async function* () {
    yield { stream: "stdout" as const, text: '{"identity":"1.2"}\n' };
    await new Promise(() => {});
    return { value: { code: 0, signal: null } } as never;
  });
  const ui = await mount($);
  await clock.advance(750);
  await ui.press({ key: "apps" });
  expect((await ui.find({ key: "auto-reply" }))?.text).toContain("Auto reply off");
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(17);
  await ui.press({ key: "auto-reply" });
  const text = (await ui.findAll({ type: "Text" })).map(x => x.text).join(" ");
  for (const part of ["OS account", "marks which ones", "Unmarked questions still ask", "still blocked", "/clear"]) expect(text).toContain(part);
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(17);
  await ui.press({ key: "auto-reply-on" });
  expect(state.auto).toEqual([]);
  await clock.advance(1000);
  await ui.press({ key: "auto-reply-on" });
  expect(state.auto).toEqual([true]);
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  expect((await ui.find({ key: "auto-reply" }))?.text).toContain("Auto on");
  await ui.press({ key: "auto-reply" });
  expect(state.auto).toEqual([true, false]);
  expect((await ui.find({ key: "auto-reply" }))?.text).toContain("Auto off");
  await ui.unmount();
});
