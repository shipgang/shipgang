import { expect, mock, test, type Engine } from "claude-code/testing";
import type { On } from "claude-code";
import { dockRows, paneAt } from "./dock-rows";
import { installChecked } from "./installed";

const sessionId = "00000000-0000-4000-8000-000000000001";
const request = { id: "00000000-0000-4000-8000-0000000000aa", app: "dashboard", code: "0123-4567-89AB", expires: 300000 };
const pane = paneAt(46, 17);
const STORE = "app-pairings-v1";
const remembered = (held = false) => ({ [STORE]: { "/project": { lead: { receiver: "a".repeat(32), keys: [{ keyHash: "b".repeat(64), name: "demo" }] } } }, held });
const HUB = "/fixture/hub.sock";
type Op = Record<string, unknown> & { op?: string };
const ROW = /^(request|paired|listen|kept):/;
const PAIRED_DEMO = 'paired:["lead","demo"]', PAIRED_DASHBOARD = 'paired:["review","dashboard"]';

// The background process tells of each request; the page shows it with no press.
async function asks(state: ReturnType<typeof setup>["state"], clock: ReturnType<typeof setup>["clock"], requests: unknown[]) {
  state.requests = requests;
  const last = requests.at(-1) as typeof request;
  state.lines.push(JSON.stringify({ asks: { app: last.app, code: last.code } }) + "\n");
  state.wake();
  for (let i = 0; i < 5; i++) await clock.advance(0);
}

function setup(on: On, automatic = false, seed: { [STORE]?: unknown; held?: boolean } = {}, env: Record<string, string> = {}) {
  const clock = mock.clock(on);
  const { held = false, ...stored } = seed;
  mock.store(on, { ...automatic ? { ...installChecked, "local-terminal-v2": sessionId } : installChecked, ...stored });
  const state = { requests: [] as unknown[], apps: [] as string[], register: 0, sessionId, held, tools: [] as string[], served: [] as Record<string, unknown>[],
    ops: [] as Op[], toasts: [] as string[], lines: [] as string[], wake: () => {}, opened: 0, closed: 0 };
  const out = (value: unknown) => ({ value: { exitCode: 0, stdout: JSON.stringify(value), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } });
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("session.cwd", () => ({ value: "/project" }));
  on("session.repo", () => ({ value: null }));
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("ui.open", () => { state.opened++; return { value: { isPlaced: true } }; });
  on("ui.panes", () => ({ value: [] }));
  on("ui.toast", (_, e) => { state.toasts.push(e.text); return { value: undefined }; });
  on("tool.call", { tool: "ListAgents" }, () => ({ result: { listing: "", sections: [] } }));
  on("session.id", () => ({ value: state.sessionId }));
  on("env.get", (_, e) => ({ value: env[e.name] ?? "uds:/fixture.sock" }));
  on("process.run", (_, e) => {
    if (e.argv[2] === "running") return out({ sessions: [], unavailable: [] });
    if (e.argv[2] === "local-epoch") return out(sessionId);
    if (e.argv[2] === "held") return out({ held: state.held ? JSON.parse(String(e.init?.stdin)).names : [] });
    if (e.argv[2] === "taken") return out({ taken: [] });
    expect(e.argv.slice(1)).toEqual([e.init?.cwd + "/dist/hub.mjs", "start"]);
    return out({ socket: HUB });
  });
  let told = 0;
  on("http.fetch", async (_, e) => {
    expect(e.init?.socketPath).toBe(HUB);
    const out = (value: unknown) => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify(value) } });
    const path = new URL(e.url).pathname, asked = JSON.parse(String(e.init?.body));
    if (path === "/listen/open") {
      state.served.push(asked);
      // Local takes the first of its names under the id it was given; a paired name is told once it is held.
      const local = asked.access === "local";
      return out({ locked: !local && !state.held, name: local ? asked.names[0] : asked.name, receiver: local ? asked.receiver : undefined });
    }
    if (path === "/listen/next") {
      while (!state.lines.length) await new Promise<void>(resolve => { state.wake = resolve; });
      const events = state.lines.splice(0).map(line => JSON.parse(line));
      return out({ events, at: told += events.length });
    }
    if (path === "/listen/close") { state.closed++; return out({ ok: true }); }
    expect(path).toBe("/listen/control");
    const body = asked.data as Op;
    state.ops.push(body);
    if (body.op === "state") return out({ listening: !state.held, held: state.held, apps: state.apps, requests: state.requests });
    if (body.op === "decline") {
      state.requests = state.requests.filter(r => (r as typeof request).id !== body.id);
      return out({ ok: true });
    }
    if (body.op === "allow") {
      const chosen = state.requests.find(r => (r as typeof request).id === body.id) as typeof request;
      state.apps.push(chosen.app);
      state.requests = state.requests.filter(r => r !== chosen);
      return out({ ok: true, pairings: { receiver: "c".repeat(32), keys: [{ keyHash: "d".repeat(64), name: chosen.app }] } });
    }
    if (body.op === "revoke") {
      state.apps = state.apps.filter(name => name !== body.app);
      return out({ ok: true, empty: !state.apps.length, pairings: { receiver: "c".repeat(32), keys: [] } });
    }
    return out({ ok: true, apps: [] });
  });
  on("process.spawn", async function* (_, e) {
    if (e.argv[2] === "hold") {
      yield { stream: "stdout", text: JSON.stringify({ held: !state.held }) + "\n" };
      await new Promise(() => {});
    }
    throw new Error("unexpected process");
  });
  on("tool.list", () => ({ value: state.tools.map(name =>
    ({ name, mcp: true, registeredBy: { plugin: "shipgang" } })) as never }));
  on("tool.register", (_, e) => { state.register++; return { value: { tool: "mcp__shipgang__" + e.name } }; });
  return { state, clock };
}

const listed = (state: { tools: string[] }) => { state.tools = ["submit_answer", "search_project"].map(name => "mcp__shipgang__" + name); };
const allowed = (state: { ops: Op[] }) => state.ops.filter(o => o.op === "allow");

// Listens as @review from the pairing list, the way a person starts pairing one app.
// The review pages until the last line that needs reading; Pair appears there.
async function readAll(ui: Awaited<ReturnType<typeof mount>>) {
  const seen: string[] = [];
  for (let i = 0; i < 10; i++) {
    seen.push(...(await ui.findAll({ type: "Text" })).map(x => x.text ?? ""));
    if (!await ui.find({ key: "apps-more" })) break;
    await ui.press({ key: "apps-more" });
  }
  return seen.join(" ");
}

async function listen(ui: Awaited<ReturnType<typeof mount>>, state: { tools: string[] }) {
  listed(state);
  await ui.press({ key: "settings-apps" });
  await ui.press({ key: "apps-paired" });
  await ui.input({ key: "pair-name", kind: "change", text: "review" });
  await ui.press({ key: "pair-listen" });
}

test("a name with @ is refused at the field, with why, before any listening", async ($, on) => {
  const { state } = setup(on);
  const ui = await mount($);
  listed(state);
  await ui.press({ key: "settings-apps" });
  await ui.press({ key: "apps-paired" });
  await ui.input({ key: "pair-name", kind: "change", text: "re@view" });
  expect(await ui.find({ key: "pair-listen" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: "No @ in a name: other machines see it as name@machine" })).toBeDefined();
  await ui.input({ key: "pair-name", kind: "change", text: "review" });
  expect(await ui.find({ key: "pair-listen" })).toBeDefined();
});

async function mount($: Engine, interactive = true) {
  await $.session.start({ isInteractive: interactive, surface: "terminal", cwd: "/" });
  await $.command.run({ command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  const ui = await $.ui.mount(pane);
  await ui.press({ key: "settings" });
  return ui;
}


test("Pair one app precedes account-wide access; choosing the audience neither scans again nor shares", async ($, on) => {
  const { state, clock } = setup(on);
  const ui = await mount($);
  await ui.press({ key: "settings-apps" });
  const choices = await ui.findAll({ type: "Button" });
  expect(choices.findIndex(b => b.key === "apps-paired")).toBeLessThan(choices.findIndex(b => b.key === "apps-local"));
  expect((await ui.find({ key: "apps-local" }))?.text).toContain("Any app on this account");
  expect(await ui.find({ key: "local-review" })).toBeUndefined();
  expect(await ui.find({ key: "local-always" })).toBeUndefined();
  await ui.press({ key: "apps-local" });
  expect(state.register).toBe(0);
  expect(await ui.find({ key: "local-review" })).toBeDefined();
  expect(await ui.find({ key: `request:${request.id}` })).toBeUndefined();
  await ui.input({ key: "local-name", kind: "change", text: "   " });
  expect(await ui.find({ key: "local-review" })).toBeUndefined();
  await ui.input({ key: "local-name", kind: "change", text: "re@view" });
  expect(await ui.find({ key: "local-review" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: "No @ in a name: other machines see it as name@machine" })).toBeDefined();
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
  expect(await ui.find({ type: "Text", text: /not listed/ })).toBeDefined();
  await ui.unmount();
});

test("/shipgang pair listens under the session's name and opens no pane", async ($, on) => {
  const { state } = setup(on);
  await $.session.start({ isInteractive: true, surface: "terminal", cwd: "/" });
  listed(state);
  const result = await $.command.run({ command: "shipgang", args: "pair", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  expect(result.text).toBe("Listening as @session for 5 minutes. Pair from the app now, then press Allow above the prompt.");
  expect(state.served).toEqual([expect.objectContaining({ name: "session", access: "pair", project: "/project" })]);
  expect(state.opened).toBe(0);
});

test("Local inline: complete policy and exact name before consent", async ($, on) => {
  const { state } = setup(on);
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
    if (i === 0) expect(await ui.find({ type: "Text", text: /@session$/ })).toBeDefined();
  }
  expect(await ui.find({ key: "local-share" })).toBeDefined();
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await ui.press({ key: "apps-cancel" });
  expect(state.register).toBe(0);
  await ui.unmount();
});

test("Apps: Listen as a name, then review app, name, code, cost and reply rights before pairing", async ($, on) => {
  const { state, clock } = setup(on);
  const ui = await mount($);
  await listen(ui, state);
  expect(state.served).toEqual([expect.objectContaining({ name: "review", access: "pair", project: "/project", sessionId })]);
  expect(await ui.find({ type: "Text", text: /Listening as @review/ })).toBeDefined();
  expect(await ui.find({ key: "apps-stop" })).toBeDefined();
  await asks(state, clock, [request]);
  expect((await ui.find({ key: `request:${request.id}` }))?.text).toContain("dashboard");
  expect(state.toasts).toContain("dashboard asks to pair with @review");
  expect(await ui.find({ key: "apps-refresh" })).toBeUndefined();
  await ui.press({ key: `request:${request.id}` });
  expect(await ui.find({ key: "apps-pair" })).toBeUndefined();
  const text = await readAll(ui);
  for (const part of ["dashboard", "@review", "0123-4567-89AB", "00000000", "paid turns", "project work or files", "straight to the app", "also in later sessions"]) {
    expect(text).toContain(part);
  }
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(17);
  await ui.press({ key: "apps-pair" });
  expect(allowed(state)).toHaveLength(0);
  await ui.press({ key: "apps-cancel" });
  await ui.press({ key: `request:${request.id}` });
  await readAll(ui);
  await clock.advance(500);
  await ui.press({ key: "apps-pair" });
  expect(allowed(state)).toEqual([expect.objectContaining({ id: request.id, code: request.code })]);
  expect(state.toasts.at(-1)).toBe("Paired · return to dashboard");
  expect((await ui.find({ key: PAIRED_DASHBOARD }))?.text).toContain("Paired");
  expect(await ui.find({ key: "apps-pair" })).toBeUndefined();
  await ui.unmount();
});

test("Apps: inline review shows the full target and match before consent, resize resets consent", async ($, on) => {
  const { state, clock } = setup(on);
  const ui = await mount($);
  await listen(ui, state);
  await asks(state, clock, Array.from({ length: 8 }, (_, i) => ({ ...request, id: request.id.slice(0, -1) + i, code: i + request.code.slice(1), app: "d".repeat(31) + i })));
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await ui.press({ key: "apps-next" });
  await ui.press({ key: "request:" + request.id.slice(0, -1) + "2" });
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
  expect(await ui.find({ key: "apps-pair" })).toBeUndefined();
  await ui.redraw({ ...pane.props, bodyColumns: 66, scroll: { offset: 0, bodyRows: 25 } });
  await ui.press({ key: "apps-pair" });
  expect(allowed(state)).toHaveLength(0);
  await ui.redraw(pane.props);
  expect(await ui.find({ type: "Text", text: /^Page 1 of/ })).toBeDefined();
  await readAll(ui);
  await clock.advance(1000);
  await ui.press({ key: "apps-pair" });
  expect(allowed(state)).toEqual([expect.objectContaining({ id: request.id.slice(0, -1) + "2", code: "2123-4567-89AB" })]);
  expect(state.toasts.at(-1)).toBe("Paired · return to " + "d".repeat(31) + "2");
  await ui.unmount();
});

test("Apps: Stop here with a request open ends listening and reads the page again cleanly", async ($, on) => {
  const { state, clock } = setup(on);
  const ui = await mount($);
  await listen(ui, state);
  await asks(state, clock, [request]);
  await ui.press({ key: "apps-stop" });
  for (let i = 0; i < 5; i++) await clock.advance(0);
  expect(await ui.find({ type: "Text", text: /Grants unknown/ })).toBeUndefined();
  expect(await ui.find({ key: "apps-stop" })).toBeUndefined();
  expect(await ui.find({ key: `request:${request.id}` })).toBeUndefined();
  await ui.unmount();
});

test("Apps: noninteractive hosts do not expose app pairing", async ($, on) => {
  const { state } = setup(on);
  const ui = await mount($, false);
  expect(await ui.find({ key: "settings-apps" })).toBeUndefined();
  expect(state.served).toHaveLength(0);
  await ui.unmount();
});

test("Apps: a malformed request and a changed session never reach the app", async ($, on) => {
  const { state, clock } = setup(on);
  const ui = await mount($);
  await listen(ui, state);
  await asks(state, clock, [{ ...request, app: "wrong\u0007name" }]);
  expect(await ui.find({ type: "Text", text: /Grants unknown/ })).toBeDefined();
  expect(await ui.find({ key: `request:${request.id}` })).toBeUndefined();
  // Refresh stays on a page that could not read its list.
  state.requests = [request];
  await ui.press({ key: "apps-refresh" });
  await ui.press({ key: `request:${request.id}` });
  await readAll(ui);
  await clock.advance(500);
  state.sessionId = sessionId.replace(/1$/, "2");
  await ui.press({ key: "apps-pair" });
  expect(allowed(state)).toHaveLength(0);
  await ui.unmount();
});

test("Apps: a remembered name shows its apps with Revoke when nothing listens, and Listen as takes them", async ($, on) => {
  const { state, clock } = setup(on, false, remembered());
  const ui = await mount($);
  listed(state);
  await ui.press({ key: "settings-apps" });
  const rows = (await ui.findAll({ type: "Button" })).filter(b => ROW.test(b.key ?? "")).map(b => b.text);
  expect(rows).toEqual([expect.stringContaining("demo"), expect.stringContaining("@lead")]);
  void clock;
  await ui.press({ key: PAIRED_DEMO });
  expect(state.toasts.at(-1)).toBe("Revoked demo · it can ask to pair again");
  // The name keeps its id with no app left; it is listed so that it can be forgotten with one press.
  const kept = (await ui.findAll({ type: "Button" })).filter(b => ROW.test(b.key ?? ""));
  expect(kept.map(b => b.key)).toEqual(['kept:["lead"]']);
  await ui.press({ key: 'kept:["lead"]' });
  expect(state.toasts.at(-1)).toBe("Forgot @lead");
  expect((await ui.findAll({ type: "Button" })).filter(b => ROW.test(b.key ?? ""))).toHaveLength(0);
  await ui.unmount();
});

test("Apps: a press acts on the app its row was drawn for, also when a request comes in above it", async ($, on) => {
  const { state, clock } = setup(on);
  const ui = await mount($);
  await listen(ui, state);
  state.apps = ["dashboard"];
  await asks(state, clock, [{ ...request, app: "notes" }]);
  const rows = (await ui.findAll({ type: "Button" })).filter(b => ROW.test(b.key ?? "")).map(b => b.key);
  expect(rows).toEqual([`request:${request.id}`, PAIRED_DASHBOARD]);
  await ui.press({ key: PAIRED_DASHBOARD });
  expect(state.ops.filter(o => o.op === "revoke")).toEqual([expect.objectContaining({ app: "dashboard" })]);
  await ui.unmount();
});

test("Apps: Listen as starts the remembered name with its pairings; a name held elsewhere cannot be revoked here", async ($, on) => {
  const { state, clock } = setup(on, false, remembered());
  const ui = await mount($);
  listed(state);
  await ui.press({ key: "settings-apps" });
  await ui.press({ key: 'listen:["lead"]' });
  void clock;
  expect(state.served).toEqual([expect.objectContaining({ name: "lead", access: "pair", project: "/project" })]);
  // The pairings are read once the name is held, not when the child starts.
  expect(state.ops.filter(o => o.op === "listen")).toEqual([expect.objectContaining({
    pairings: { receiver: "a".repeat(32), keys: [{ keyHash: "b".repeat(64), name: "demo" }] } })]);
  expect(await ui.find({ type: "Text", text: /Listening as @lead/ })).toBeDefined();
  await ui.unmount();
});

test("Apps: a remembered name held by another live session cannot be revoked or taken here", async ($, on) => {
  const { state, clock } = setup(on, false, remembered(true));
  const ui = await mount($);
  listed(state);
  await ui.press({ key: "settings-apps" });
  const rows = (await ui.findAll({ type: "Button" })).filter(b => ROW.test(b.key ?? "")).map(b => b.text);
  expect(rows).toEqual([expect.stringContaining("@lead · elsew")]);
  await ui.press({ key: PAIRED_DEMO });
  expect(await ui.find({ type: "Text", text: /listening in another session/ })).toBeDefined();
  await clock.advance(500);
  expect(await ui.find({ key: "apps-revoke" })).toBeUndefined();
  expect(state.served).toHaveLength(0);
  await ui.unmount();
});

test("Persistent scope survives a compact review and is never saved before tool readiness", async ($, on) => {
  const { clock, state } = setup(on);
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
  // A change that failed keeps Refresh to read again.
  await ui.press({ key: "apps-refresh" });
  expect(await ui.find({ type: "Text", text: /Sharing is off here and by default/ })).toBeDefined();
  await ui.unmount();
});

test("Stopped here shows the default; global stop is reachable from compact pairing", async ($, on) => {
  setup(on, true);
  const ui = await mount($);
  await ui.press({ key: "settings-apps" });
  expect(await ui.find({ type: "Text", text: /Sharing is off here, on by default/ })).toBeDefined();
  await ui.press({ key: "apps-local" });
  await ui.input({ key: "local-name", kind: "change", text: "   " });
  await ui.redraw({ ...pane.props, bodyColumns: 24, scroll: { offset: 0, bodyRows: 6 } });
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(6);
  await ui.input({ key: "local-name", kind: "change", text: "good" });
  expect(await ui.find({ key: "local-review" })).toBeDefined();
  await ui.press({ key: "apps-back" });
  await ui.press({ key: "apps-paired" });
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(6);
  await ui.press({ key: "local-disable-all" });
  expect(await ui.find({ type: "Text", text: /All Local sessions/ })).toBeDefined();
  for (let i = 0; i < 8 && await ui.find({ key: "apps-more" }); i++) await ui.press({ key: "apps-more" });
  expect(await ui.find({ key: "local-stop-all" })).toBeDefined();
  await ui.unmount();
});

test("Apps: listening under a name another session holds waits, shows its apps there, and offers no Revoke", async ($, on) => {
  const { state } = setup(on, false, remembered(true));
  const ui = await mount($);
  listed(state);
  await ui.press({ key: "settings-apps" });
  await ui.input({ key: "pair-name", kind: "change", text: "lead" });
  await ui.press({ key: "pair-listen" });
  const text = (await ui.findAll({ type: "Text" })).map(x => x.text).join(" ");
  expect(text).toContain("Waiting for @lead");
  expect(text).not.toContain("Listening as @lead");
  expect(state.ops.filter(o => o.op === "listen")).toHaveLength(0);
  const rows = (await ui.findAll({ type: "Button" })).filter(b => ROW.test(b.key ?? "")).map(b => b.text);
  expect(rows).toEqual([expect.stringContaining("@lead · elsew")]);
  await ui.press({ key: PAIRED_DEMO });
  expect(await ui.find({ key: "apps-revoke" })).toBeUndefined();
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

const band = { plugin: "shipgang", component: "AbovePrompt", surface: "terminal",
  props: { isWorking: false, hasSurvey: false, isCollapsed: false, maxRows: 5, bodyColumns: 80, scroll: { offset: 0, bodyRows: 5 }, view: {} } } as const;
const words = async (ui: { findAll(q: { type: "Text" }): Promise<{ text?: string }[]> }) => (await ui.findAll({ type: "Text" })).map(x => x.text).join(" ");

test("Pair row: the app's name with Allow and No and no code; No turns it down, Allow counts after the dwell, gone at expiry", async ($, on) => {
  const { state, clock } = setup(on);
  const ui = await mount($);
  await listen(ui, state);
  await asks(state, clock, [request, { ...request, id: request.id.slice(0, -1) + "b", app: "notes", code: "1111-2222-3333" }]);
  const row = await $.ui.mount(band);
  const first = await words(row);
  expect(first).toContain("dashboard wants to pair with @review");
  expect(first).toContain("It can ask and start work here, also in later sessions.");
  expect(first).not.toContain(request.code);
  await row.press({ key: "pair-no" });
  expect(state.ops.filter(o => o.op === "decline")).toEqual([expect.objectContaining({ id: request.id })]);
  for (let i = 0; i < 5; i++) await clock.advance(0);
  await row.redraw(band.props);
  expect(await words(row)).toContain("notes wants to pair");
  await row.press({ key: "pair-allow" });
  expect(allowed(state)).toHaveLength(0);
  expect(state.toasts.at(-1)).toBe("Read the request first");
  await clock.advance(500);
  await row.press({ key: "pair-allow" });
  expect(allowed(state)).toEqual([expect.objectContaining({ id: request.id.slice(0, -1) + "b" })]);
  await asks(state, clock, [{ ...request, id: request.id.slice(0, -1) + "c", app: "late", expires: 300_000 }]);
  await row.redraw(band.props);
  expect(await words(row)).toContain("late wants to pair");
  await clock.advance(300_000);
  await row.redraw(band.props);
  expect(await row.find({ key: "pair-allow" })).toBeUndefined();
  await row.unmount();
  await ui.unmount();
});

test("Pair row: a long app name gives way, so the ask and both answers stay in the row", async ($, on) => {
  const { state, clock } = setup(on);
  const ui = await mount($);
  await listen(ui, state);
  const app = "a".repeat(100);
  await asks(state, clock, [{ ...request, app }]);
  const row = await $.ui.mount(band);
  const ask = (await row.findAll({ type: "Text" })).map(x => x.text ?? "").find(text => text.startsWith("aaa")) ?? "";
  expect(ask.endsWith(" wants to pair")).toBe(true);
  expect(ask.length).toBeLessThanOrEqual(band.props.bodyColumns - "Allow  No".length - 5);
  expect(await row.find({ key: "pair-allow" })).toBeDefined();
  expect(await row.find({ key: "pair-no" })).toBeDefined();
  await row.unmount();
  await ui.unmount();
});

test("Apps: Stop here on a Local session takes one press and says how to turn it on again", async ($, on) => {
  const { state, clock } = setup(on);
  listed(state);
  const ui = await mount($);
  await ui.press({ key: "settings-apps" });
  await ui.press({ key: "apps-local" });
  await ui.press({ key: "local-review" });
  await readAll(ui);
  await clock.advance(500);
  await ui.press({ key: "local-share" });
  expect(await words(ui)).toContain("Sharing is on here");
  await ui.press({ key: "local-disable" });
  expect(state.closed).toBe(1);
  expect(state.toasts.at(-1)).toBe("Local off here · turn it on again in App access");
  await ui.unmount();
});

function boardSlot($: Engine, on: On, clock: ReturnType<typeof setup>["clock"]) {
  const reports: Record<string, unknown>[] = [];
  let slot: unknown;
  on("classic.FileChanged", () => ({}));
  on("mcp.call", (_, e) => {
    if (e.tool === "live_report") reports.push(e.args as Record<string, unknown>);
    const text = e.tool === "live_take" ? JSON.stringify(slot ? { request: slot } : {}) : "ok";
    if (e.tool === "live_take") slot = undefined;
    return { value: { content: [{ type: "text", text }], isError: false } };
  });
  async function send(act: Record<string, unknown>) {
    const id = crypto.randomUUID();
    slot = { v: 1, id, at: clock.now(), ...act };
    // The request slot of uds:/fixture.sock, named as the server names its live file.
    await $.classic.FileChanged({ file_path: "/home/me/.shipgang/v1/live/76c8b7cf-c824-9a61-8dd3-28434a5ca6e9.req", event: "change" });
    for (let i = 0; i < 10; i++) await clock.advance(0);
    const answers = reports.flatMap(r => (r.answers ?? []) as { id: string; state: string }[]);
    return answers.find(a => a.id === id)?.state;
  }
  return { reports, send };
}

test("the board hears of the apps paired here and the pairings that wait, and its cut of a wire revokes as /shipgang unshare does", async ($, on) => {
  const { state, clock } = setup(on, false, {}, { HOME: "/home/me" });
  const { reports, send } = boardSlot($, on, clock);
  state.apps = ["notes"];
  const ui = await mount($);
  await listen(ui, state);
  for (let i = 0; i < 5; i++) await clock.advance(0);
  const apps = () => reports.filter(r => r.apps).at(-1)?.apps as { name: string; state: string; asked?: number }[] | undefined;
  expect(apps()).toEqual([{ name: "notes", alias: "review", state: "paired", connected: true }]);
  await asks(state, clock, [request]);
  expect(apps()?.map(a => [a.name, a.state])).toEqual([["notes", "paired"], ["dashboard", "asking"]]);
  expect(apps()?.[1]).toEqual(expect.objectContaining({ id: request.id, code: request.code, asked: expect.any(Number) }));
  expect(await send({ act: "unshare", app: "notes" })).toBe("done");
  expect(state.ops.filter(o => o.op === "revoke")).toEqual([{ op: "revoke", app: "notes", sessionId }]);
  await ui.unmount();
});

test("the board answers only this session's open app request, with its own code, and an Allow is said at the terminal", async ($, on) => {
  const { state, clock } = setup(on, false, {}, { HOME: "/home/me" });
  const { send } = boardSlot($, on, clock);
  const ui = await mount($);
  await listen(ui, state);
  const second = { ...request, id: request.id.slice(0, -1) + "b", app: "notes", code: "ABCD-1234-0000" };
  const answer = (ask: string, allow: boolean) => send({ act: "app-answer", ask, allow });
  await asks(state, clock, [request, second]);
  expect(await answer(second.id, false)).toBe("done");
  expect(state.ops.filter(o => o.op === "decline")).toEqual([{ op: "decline", id: second.id, sessionId }]);
  expect(await answer(second.id, true)).toBe("refused");
  const before = state.toasts.length;
  expect(await answer(request.id, true)).toBe("done");
  expect(state.toasts.slice(before)).toEqual([expect.stringContaining("Paired dashboard with @review")]);
  expect(allowed(state)).toEqual([{ op: "allow", id: request.id, code: request.code, sessionId }]);
  expect(await answer(request.id, false)).toBe("refused");
  expect(state.apps).toEqual([request.app]);
  await ui.unmount();
});

test("the pane can answer before the board; a new request for the same app never inherits that answer", async ($, on) => {
  const { state, clock } = setup(on, false, {}, { HOME: "/home/me" });
  const { send } = boardSlot($, on, clock);
  const ui = await mount($);
  await listen(ui, state);
  await asks(state, clock, [request]);
  const row = await $.ui.mount(band);
  await row.press({ key: "pair-no" });
  const next = { ...request, id: request.id.slice(0, -1) + "c", expires: clock.now() + 1000 };
  await asks(state, clock, [next]);
  await clock.advance(500);
  expect(await send({ act: "app-answer", ask: request.id, allow: true })).toBe("refused");
  await clock.advance(500);
  for (const allow of [true, false]) expect(await send({ act: "app-answer", ask: next.id, allow })).toBe("refused");
  expect(allowed(state)).toHaveLength(0);
  expect(state.ops.filter(o => o.op === "decline")).toHaveLength(1);
  await row.unmount();
  await ui.unmount();
});
