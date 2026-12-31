import { expect, mock, test, type Engine } from "claude-code/testing";
import type { On } from "claude-code";
import { dockRows, paneAt } from "./dock-rows";
import { installChecked } from "./installed";

const sessionId = "00000000-0000-4000-8000-000000000001";
const offer = { alias: "review", app: "dashboard", code: "0123456789abcdef01234567", expires: 300000, pid: 1 };
const pane = paneAt(46, 17);

function setup(on: On, automatic = false) {
  const clock = mock.clock(on);
  mock.store(on, automatic ? { ...installChecked, "local-terminal-v2": sessionId } : installChecked);
  const state = { offers: [offer], calls: 0, register: 0, sessionId, tools: [] as string[], served: [] as unknown[], toasts: [] as string[] };
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [] }));
  on("ui.toast", (_, e) => { state.toasts.push(e.text); return { value: undefined }; });
  on("tool.call", { tool: "ListAgents" }, () => ({ result: { listing: "", sections: [] } }));
  on("session.id", () => ({ value: state.sessionId }));
  on("env.get", () => ({ value: "uds:/fixture.sock" }));
  on("process.run", (_, e) => {
    if (e.argv[2] === "running") return { value: { exitCode: 0, stdout: JSON.stringify({ sessions: [], unavailable: [] }), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } };
    if (e.argv[2] === "local-epoch") return { value: { exitCode: 0, stdout: JSON.stringify(sessionId), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } };
    if (e.argv[2] === "control") {
      return { value: { exitCode: 0, stdout: JSON.stringify({ ok: true, apps: [] }), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } };
    }
    expect(e.argv[2]).toBe("discover");
    state.calls++;
    return { value: { exitCode: 0, stdout: JSON.stringify({ offers: state.offers }), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } };
  });
  on("process.spawn", async function* (_, e) {
    expect(e.argv.slice(1)).toEqual([e.cwd + "/dist/channel.mjs", "serve"]);
    state.served.push(JSON.parse(String(e.input)));
    yield { stream: "stdout", text: JSON.stringify({ identity: "1.2" }) + "\n" };
    await new Promise(() => {});
  });
  on("tool.list", () => ({ value: state.tools.map(name =>
    ({ name, mcp: true, registeredBy: { plugin: "shipgang" } })) as never }));
  on("tool.register", (_, e) => { state.register++; return { value: { tool: "mcp__shipgang__" + e.name } }; });
  return { state, clock };
}

async function mount($: Engine, interactive = true) {
  await $.session.start({ isInteractive: interactive, surface: "terminal", cwd: "/" });
  await $.command.run({ command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  const ui = await $.ui.mount(pane);
  await ui.press({ key: "settings" });
  return ui;
}


test("Pair one app precedes account-wide access; choosing the audience neither scans again nor shares", async ($, on) => {
  const { state, clock } = setup(on);
  state.offers = [];
  const ui = await mount($);
  await ui.press({ key: "settings-apps" });
  expect(state.calls).toBe(1);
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
  for (const part of ["@review", "OS account", "paid turns", "project work or files", "tool permissions", "straight to the app"]) expect(text).toContain(part);
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(17);
  expect(state.register).toBe(0);
  await ui.press({ key: "apps-cancel" });
  await ui.press({ key: "local-review" });
  expect(await ui.find({ type: "Text", text: /@review/ })).toBeDefined();
  await clock.advance(500);
  await ui.press({ key: "local-share" });
  expect(state.register).toBe(2);
  expect(state.calls).toBe(1);
  expect(await ui.find({ type: "Text", text: /not listed/ })).toBeDefined();
  await ui.unmount();
});

test("Local inline: complete policy and exact name before consent", async ($, on) => {
  const { state } = setup(on);
  state.offers = [];
  const ui = await mount($);
  await ui.press({ key: "settings-apps" });
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await ui.press({ key: "apps-local" });
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await ui.press({ key: "local-review" });
  expect(await ui.find({ type: "Text", text: /Any app on your OS/ })).toBeDefined();
  for (let i = 0; i < 8 && await ui.find({ key: "apps-more" }); i++) {
    expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
    await ui.press({ key: "apps-more" });
    if (i === 0) expect(await ui.find({ type: "Text", text: /@session-00000000/ })).toBeDefined();
  }
  expect(await ui.find({ key: "local-share" })).toBeDefined();
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await ui.press({ key: "apps-cancel" });
  expect(state.register).toBe(0);
  expect(state.calls).toBe(1);
  await ui.unmount();
});

test("Apps: App access opens on a waiting request; review app, alias, code, cost, session and reply rights before pairing", async ($, on) => {
  const { state, clock } = setup(on);
  const ui = await mount($);
  expect(state.calls).toBe(0);
  await ui.press({ key: "settings-apps" });
  expect((await ui.find({ key: "app:0" }))?.text).toContain("dashboard");
  await ui.press({ key: "app:0" });
  const text = (await ui.findAll({ type: "Text" })).map(x => x.text).join(" ");
  for (const part of ["dashboard", "@review", "0123-4567-89AB", "00000000", "paid turns", "project work or files", "straight to the app", "restart"]) expect(text).toContain(part);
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

test("Apps: inline review shows the full target and match before consent, resize resets consent", async ($, on) => {
  const { state, clock } = setup(on);
  state.offers = Array.from({ length: 8 }, (_, i) => ({ ...offer, code: String(i) + offer.code.slice(1), app: "d".repeat(31) + i }));
  const ui = await mount($);
  await ui.press({ key: "settings-apps" });
  await ui.press({ key: "apps-back" });
  expect(await ui.find({ key: "apps-local" })).toBeDefined();
  await ui.press({ key: "apps-paired" });
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await ui.press({ key: "apps-next" });
  await ui.press({ key: "app:2" });
  expect(await ui.find({ key: "apps-pair" })).toBeUndefined();
  const seen: string[] = [];
  for (let i = 0; i < 8 && await ui.find({ key: "apps-more" }); i++) {
    expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
    seen.push(...(await ui.findAll({ type: "Text" })).map(x => x.text ?? ""));
    await ui.press({ key: "apps-more" });
  }
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  expect(await ui.find({ key: "apps-pair" })).toBeDefined();
  expect(seen.some(t => /2123-4567-89AB/.test(t)) && seen.some(t => /ddddddd2/.test(t))).toBe(true);
  await ui.press({ key: "apps-previous" });
  await clock.advance(1000);
  await ui.redraw(pane.props);
  expect(await ui.find({ type: "Text", text: /^Page 1 of/ })).toBeDefined();
  await ui.press({ key: "apps-pair" });
  expect(state.register).toBe(0);
  expect(await ui.find({ key: "apps-more" })).toBeDefined();
  await ui.redraw({ ...pane.props, bodyColumns: 66, scroll: { offset: 0, bodyRows: 25 } });
  await ui.press({ key: "apps-pair" });
  expect(state.register).toBe(0);
  await ui.redraw(pane.props);
  await clock.advance(1000);
  expect(await ui.find({ type: "Text", text: /^Page 1 of/ })).toBeDefined();
  state.tools = ["submit_answer", "search_project"].map(name => "mcp__shipgang__" + name);
  await ui.press({ key: "apps-pair" });
  const chosen = state.offers[2]!;
  expect(state.served).toEqual([expect.objectContaining({ app: chosen.app, alias: chosen.alias, code: chosen.code, sessionId })]);
  expect(state.toasts.at(-1)).toBe("Paired · return to " + chosen.app);
  await ui.unmount();
});

test("Apps: noninteractive hosts do not expose app discovery or pairing", async ($, on) => {
  const { state } = setup(on);
  const ui = await mount($, false);
  expect(await ui.find({ key: "settings-apps" })).toBeUndefined();
  expect(state.calls).toBe(0);
  await ui.unmount();
});

test("Apps: invalid discovery data and a changed session never reach registration", async ($, on) => {
  const { state, clock } = setup(on);
  state.offers = [{ ...offer, app: "wrong name" }, Object.assign({ ...offer }, { kind: "local" })];
  const ui = await mount($);
  await ui.press({ key: "settings-apps" });
  expect(await ui.find({ type: "Text", text: /Scan failed/ })).toBeDefined();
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
  state.offers = [];
  const ui = await mount($);
  await ui.press({ key: "settings-apps" });
  await ui.press({ key: "apps-local" });
  await ui.press({ key: "local-always" });
  const text = (await ui.findAll({ type: "Text" })).map(x => x.text).join(" ");
  for (const part of ["This & future sessions", "resumed", "across projects", "paid turns", "straight to the app"]) expect(text).toContain(part);
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(17);
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
  expect(await ui.find({ type: "Text", text: /This & future/ })).toBeDefined();
  for (let i = 0; i < 10 && await ui.find({ key: "apps-more" }); i++) {
    expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
    await ui.press({ key: "apps-more" });
  }
  await ui.press({ key: "local-save" });
  expect(state.register).toBe(0);
  await clock.advance(500);
  await ui.press({ key: "local-save" });
  expect(state.register).toBe(2);
  await ui.redraw(pane.props);
  await ui.press({ key: "apps-refresh" });
  expect(await ui.find({ type: "Text", text: /Sharing is off here and by default/ })).toBeDefined();
  await ui.unmount();
});

test("Stopped here shows the default; global stop is reachable from compact pairing", async ($, on) => {
  const { state } = setup(on, true);
  state.offers = [];
  const ui = await mount($);
  await ui.press({ key: "settings-apps" });
  expect(await ui.find({ type: "Text", text: /Sharing is off here, on by default/ })).toBeDefined();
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
  expect(await ui.find({ type: "Text", text: /All Local sessions/ })).toBeDefined();
  for (let i = 0; i < 8 && await ui.find({ key: "apps-more" }); i++) await ui.press({ key: "apps-more" });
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
