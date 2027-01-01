import { expect, mock, test, type Engine } from "claude-code/testing";
import type { On } from "claude-code";
import { dockRows, paneAt } from "./dock-rows";

const pane = paneAt(46, 17);
const small = { ...pane.props, bodyColumns: 24, placement: "inline", scroll: { offset: 0, bodyRows: 5 } } as const;
const id = "12345678-1234-4123-8123-123456789abc";
const listener = "live:listener:" + id;
async function setup($: Engine, on: On, fromPeers = false) {
  const clock = mock.clock(on);
  mock.store(on, {});
  const state = {
    agentReads: 0, copied: "", sends: [] as { argv: readonly string[]; stdin?: unknown }[], calls: [] as string[],
    native: [] as { id: string; cli: string; name: string; route?: string; pin?: string; mapped?: boolean }[],
    control: undefined as undefined | ((data: { op: string; text: string; id: string }) => object),
    answer: "synthetic answer", waiting: [{ name: "frontend", id, cli: "custom-cli" }], fail: false, scanFail: false,
    agents: ["codex", "some-cli"], toasts: [] as string[], wait: undefined as Promise<void> | undefined, scanWait: undefined as Promise<void> | undefined,
    claude: [] as { name: string; ref: string; status: string }[], listFail: false,
  };
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  on("ui.focus", { plugin: "*" }, () => ({}));
  on("ui.toast", (_, e) => { state.toasts.push(e.text); return { value: undefined }; });
  on("ui.copy", (_, e) => { state.copied = e.text; return { value: { isCopied: true } }; });
  on("session.id", () => ({ value: id }));
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("tool.call", { tool: "ListAgents" }, () => ({ result: state.listFail ? {} : { listing: "", sections: [{ kind: "sessions", rows: state.claude, total: state.claude.length }] } }));
  on("mcp.call", { tool: "agent_list" }, (_, e) => { state.agentReads++; return { value: { content: [], isError: false, structuredContent: {
    panelProtocol: "intent-v1", ...(!!e.args.manager && { manager: { protocol: "manager-v1", server: id, catalog: [], history: [] } }),
    sessions: state.agents.map(agent => ({ id: agent, instance: agent + "-instance", alias: "build-" + agent, agent, status: "done",
      cwd: "/project/" + agent, revision: "1", current: "", recent: [], sandbox: "none", transcript: "/log", canSend: true })),
  } } }; });
  on("process.run", async (_, e) => {
    const op = e.argv[2]!;
    state.calls.push(op);
    const result = (value: object) => ({ value: { exitCode: 0, stdout: JSON.stringify(value), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } });
    if (op === "control" && state.control) return result(state.control(JSON.parse(String(e.init?.stdin))));
    if (op === "running" && state.scanWait) { const wait = state.scanWait; state.scanWait = undefined; await wait; }
    if (op === "running") return state.scanFail ? { value: { exitCode: 1, stdout: "", stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }
      : result({ sessions: e.argv[3] === "auto" ? state.native : [], unavailable: [] });
    if (op === "list") return result({ waiting: state.waiting });
    if (op !== "ask") throw new Error("unexpected " + op);
    state.sends.push({ argv: e.argv, stdin: e.init?.stdin });
    if (state.wait) await state.wait;
    if (state.fail) throw new Error("private failure");
    return result({ state: "answered", text: state.answer });
  });
  await $.session.start({ isInteractive: true, surface: "terminal", cwd: "/" });
  await $.command.run({ command: "shipgang", args: fromPeers ? "peers" : "live", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  const ui = await $.ui.mount(pane);
  if (fromPeers) await ui.press({ key: "live-open" });
  return { ui, state, clock };
}

test("Peers → Live CLI searches custom vendor, project and ID; selection preserves exact listener and draft", async ($, on) => {
  let selected: unknown;
  on("state.set", { key: "expanded" }, (_, e, next) => { selected = e.value; return next(e); });
  const { ui, state, clock } = await setup($, on, true);
  expect(await ui.find({ key: "pick:shipgang:some-cli-instance" })).toBeDefined();
  expect(await ui.find({ key: "pick:shipgang:codex-instance" })).toBeDefined();
  await ui.input({ key: "live-search", text: "CUSTOM-CLI", kind: "change" });
  expect(await ui.find({ key: "pick:shipgang:codex-instance" })).toBeUndefined();
  await ui.press({ key: "pick:" + listener });
  await ui.input({ key: listener, text: "ping?", kind: "submit" });
  expect(state.sends).toHaveLength(0);
  await ui.redraw(small);
  expect(await ui.find({ type: "Text", text: /12345678/ })).toBeDefined();
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await ui.press({ key: "live-send" });
  await clock.advance(10);
  await ui.redraw(pane.props);
  expect(state.sends).toHaveLength(1);
  expect(state.sends[0]?.argv.slice(2)).toEqual(["ask", id, "120"]);
  expect(state.sends[0]?.stdin).toBe("ping?");
  expect(await ui.find({ type: "Text", text: "synthetic answer" })).toBeDefined();
  await ui.press({ key: "live-done" });
  await ui.input({ key: "live-search", text: "/project/codex", kind: "change" });
  await ui.press({ key: "pick:shipgang:codex-instance" });
  expect(selected).toBe("codex");
  expect(await ui.find({ key: "live-search" })).toBeUndefined();
  expect(state.sends).toHaveLength(1);
  await ui.unmount();
});

test("Opening an agent from Live sessions keeps an unfinished New agent form", async ($, on) => {
  let manager: unknown = { shape: "manager-1", value: { page: "new", formId: "draft", prompt: "Keep me", alias: "New draft", route: "draft" } };
  let version = 1;
  on("state.get", { key: "manager" }, () => ({ value: { version, value: manager } }));
  on("state.set", { key: "manager" }, (_, e) => { manager = e.value; return { value: { version: ++version, isSet: true } }; });
  let selected: unknown;
  on("state.set", { key: "expanded" }, (_, e, next) => { selected = e.value; return next(e); });
  const { ui, state } = await setup($, on, true);
  await ui.press({ key: "pick:shipgang:codex-instance" });
  expect(state.toasts).toContain("Finish the open agent form first");
  expect(selected).toBeUndefined();
  expect(manager).toMatchObject({ value: { page: "new", prompt: "Keep me" } });
  await ui.unmount();
});

test("Listener pins its target, disables repeat and survives leaving the page", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  let resolve!: () => void;
  state.wait = new Promise<void>(ok => { resolve = ok; });
  await ui.press({ key: "pick:" + listener });
  await ui.input({ key: listener, text: "review this", kind: "change" });
  await ui.press({ key: "live-send" });
  expect(await ui.find({ key: "live-send" })).toBeUndefined();
  expect(state.sends[0]?.argv.slice(2)).toEqual(["ask", id, "120"]);
  await ui.press({ key: "live-back" });
  expect(await ui.find({ key: "live-result" })).toBeDefined();
  state.fail = true;
  resolve();
  await clock.advance(50);
  await ui.press({ key: "live-result" });
  await ui.redraw(small);
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  expect(await ui.find({ type: "Text", text: /Do not resend/ })).toBeDefined();
  expect(state.sends).toHaveLength(1);
  await ui.press({ key: "live-done" });
  expect(await ui.find({ key: "pick:" + listener })).toBeUndefined();
  await ui.press({ key: "live-refresh" });
  expect(await ui.find({ key: "pick:" + listener })).toBeUndefined();
  expect(await ui.find({ key: "live-invite" })).toBeDefined();
  await ui.press({ key: "live-exit" });
  expect(await ui.find({ key: "pair-copy" })).toBeDefined();
  await ui.unmount();
});

test("Connect once: re-open after pin rotation, recover a lost send receipt from the stream and show the idle reminder", async ($, on) => {
  const pin = "123456789abc123456789abc";
  const first = "inspect:orca:agy:" + id + ":" + pin;
  let launches = 0;
  let reply!: (event: string) => void, end!: () => void;
  const response = new Promise<string>(ok => { reply = ok; });
  const finish = new Promise<void>(ok => { end = ok; });
  on("process.spawn", async function* (_, e) {
    if (e.argv[2] !== "host") throw new Error("unexpected process");
    launches++;
    yield { stream: "stdout", text: JSON.stringify({ state: "open", ticket: id, identity: "2.3" }) + '\n{"state":"wai' };
    yield { stream: "stdout", text: 'ting"}\n' };
    yield { stream: "stdout", text: await response };
    await finish;
    return { value: { code: 0, signal: null } };
  });
  const { ui, state, clock } = await setup($, on);
  state.native = [{ cli: "agy", id, name: "Build", route: "orca", pin, mapped: true }];
  await ui.press({ key: "live-exit" });
  await ui.press({ key: first });
  expect(await ui.find({ key: "connect-peer" })).toBeDefined();
  await ui.redraw(small);
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await ui.press({ key: "connect-peer" });
  expect(launches).toBe(0);
  await clock.advance(500);
  await ui.press({ key: "connect-peer" });
  await clock.advance(20);
  await ui.redraw(pane.props);
  const field = (await ui.find({ type: "Input" }))!.key!;
  let posted = "";
  state.control = data => {
    if (data.op === "disconnect") { end(); return { state: "closed" }; }
    posted = data.id;
    throw new Error("control receipt lost");
  };
  await ui.input({ key: field, kind: "change", text: "hello" });
  await ui.press({ key: "link-send" });
  await ui.press({ key: "inspect-back" });
  state.native = [{ cli: "agy", id, name: "Build" }];
  await ui.press({ key: "refresh" });
  expect(await ui.find({ key: "inspect:agy:" + id })).toBeUndefined();
  state.native = [{ cli: "agy", id, name: "Other", route: "orca", pin: "a".repeat(24), mapped: true }];
  await ui.press({ key: "refresh" });
  expect((await ui.find({ key: first }))?.text).toContain("Build");
  reply([{ state: "queued", id: posted, text: "hello" }, { state: "answered", id: posted, text: "reply" }, { state: "idle" }]
    .map(event => JSON.stringify(event) + "\n").join(""));
  await clock.advance(20);
  await ui.press({ key: first });
  expect(await ui.find({ type: "Text", text: "reply" })).toBeDefined();
  expect(await ui.find({ key: field })).toBeDefined();
  expect(await ui.find({ key: "link-resume" })).toBeDefined();
  await ui.redraw(small);
  expect(await ui.find({ type: "Text", text: "reply" })).toBeDefined();
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await ui.press({ key: "link-compose" });
  await ui.input({ key: field, kind: "change", text: "next" });
  expect(await ui.find({ key: "link-send" })).toBeDefined();
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  expect(launches).toBe(1);
  await ui.press({ key: "link-end" });
  expect(await ui.find({ key: first })).toBeUndefined();
  await ui.unmount();
});

test("Peers keeps a refused invitation distinct from lost delivery after the host exits", async ($, on) => {
  const pin = "a".repeat(24);
  const refused = "Orca rejected the request · use Pair by copy";
  let launches = 0;
  on("process.spawn", async function* () {
    const result = ++launches === 1 ? { error: refused } : { state: "unknown" };
    yield { stream: "stdout", text: JSON.stringify(result) + "\n" };
    return { value: { code: 1, signal: null } };
  });
  const { ui, state, clock } = await setup($, on);
  state.native = [{ cli: "agy", id, name: "Build", route: "orca", pin, mapped: true }];
  await ui.press({ key: "live-exit" });
  for (const text of [refused, "Request unconfirmed · do not resend"]) {
    await ui.press({ key: "inspect:orca:agy:" + id + ":" + pin });
    await clock.advance(500);
    await ui.press({ key: "connect-peer" });
    await clock.advance(20);
    expect(await ui.find({ type: "Text", text })).toBeDefined();
    expect(await ui.find({ key: "connect-peer" })).toBeUndefined();
    await ui.press({ key: "link-end" });
    expect(await ui.find({ key: "pair-copy" })).toBeDefined();
  }
  expect(launches).toBe(2);
  await ui.unmount();
});

test("empty list offers an invitation, never shares automatically and finds the invited name by itself", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  state.waiting = [];
  state.agents = [];
  await ui.press({ key: "live-refresh" });
  expect(await ui.find({ type: "Text", text: /No reachable/ })).toBeDefined();
  await ui.input({ key: "live-search", text: "missing", kind: "change" });
  await ui.press({ key: "live-invite" });
  expect(state.copied).toContain("scripts/live.mjs");
  expect(state.copied).toContain("Only with my approval");
  const name = state.copied.match(/listen (peer-[0-9a-f]{8})/)![1]!;
  state.waiting = [{ name, id, cli: "third-vendor" }];
  await clock.advance(6000);
  expect(await ui.find({ key: "pick:" + listener })).toBeDefined();
  const looks = state.calls.filter(op => op === "list").length;
  await clock.advance(12_000);
  expect(state.calls.filter(op => op === "list")).toHaveLength(looks);
  expect(state.sends).toHaveLength(0);
  await ui.unmount();
});

test("detected terminals show on Peers before sharing and follow native renames, not namesakes; the open list rescans itself", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  const scans = () => state.calls.filter(op => op === "running").length;
  const other = "98765432-4444-4444-9999-222222222222";
  state.native = [{ id, cli: "agy", name: "Build" }, { id: other, cli: "future-cli", name: "Build" }];
  await ui.press({ key: "live-exit" });
  const button = "inspect:agy:" + id;
  expect((await ui.find({ key: button }))?.text).toContain("Build");
  expect((await ui.find({ key: "inspect:future-cli:" + other }))?.text).toContain("98765432");
  await ui.input({ key: "filter", text: "AGY", kind: "change" });
  expect(await ui.find({ key: "inspect:future-cli:" + other })).toBeUndefined();
  state.native[0]!.name = "Important plan";
  await clock.advance(6000);
  expect((await ui.find({ key: button }))?.text).toContain("Important plan");
  await ui.input({ key: "filter", text: "AGY important", kind: "change" });
  await ui.press({ key: button });
  expect(await ui.find({ key: "live-send" })).toBeUndefined();
  await ui.press({ key: "inspect-copy-id" });
  expect(state.copied).toBe(id);
  const before = scans();
  await clock.advance(6000);
  expect(scans()).toBe(before);
  state.native[0]!.name = "Final plan";
  await ui.press({ key: "inspect-refresh" });
  expect(await ui.find({ type: "Text", text: /Final plan/ })).toBeDefined();
  expect(await ui.find({ key: "connect-peer" })).toBeDefined();
  state.native = [];
  await ui.press({ key: "inspect-refresh" });
  expect(await ui.find({ key: "connect-peer" })).toBeUndefined();
  await ui.press({ key: "inspect-back" });
  state.native = [{ id, cli: "agy", name: "Important plan" }];
  state.claude = [{ name: "agy important notes", ref: "abc123", status: "idle" }];
  await clock.advance(6000);
  expect(await ui.find({ key: "choose:abc123" })).toBeDefined();
  state.scanFail = true;
  state.listFail = true;
  await clock.advance(6000);
  expect(await ui.find({ type: "Text", text: /Terminal discovery unavailable/ })).toBeDefined();
  expect(await ui.find({ key: button })).toBeDefined();
  expect(await ui.find({ key: "choose:abc123" })).toBeDefined();
  state.listFail = false;
  const failed = scans();
  state.scanFail = false;
  await clock.advance(12000);
  expect(scans()).toBe(failed);
  await ui.press({ key: "refresh" });
  expect(scans()).toBe(failed + 1);
  let release!: () => void;
  state.scanWait = new Promise<void>(resolve => { release = resolve; });
  await clock.advance(6000);
  expect(scans()).toBe(failed + 2);
  await ui.press({ key: "refresh" });
  expect(scans()).toBe(failed + 3);
  release();
  expect(state.sends).toHaveLength(0);
  await ui.unmount();
});

const pin = "123456789abc123456789abc";
const routed = { cli: "agy", id, name: "Build", route: "orca", pin, mapped: true };
const inspect = "inspect:orca:agy:" + id + ":" + pin;
const inline = { ...small, bodyColumns: 82, scroll: { offset: 0, bodyRows: 6 } };

function host(on: On) {
  const state = { launches: 0, stops: 0 };
  const hold = () => {
    let resolve!: (value: string) => void;
    const promise = new Promise<string>(ok => { resolve = ok; });
    return { promise, resolve };
  };
  let frame = hold();
  const emit = (...events: object[]) => frame.resolve(events.map(event => JSON.stringify(event) + "\n").join(""));
  on("process.spawn", async function* () {
    state.launches++;
    yield { stream: "stdout", text: JSON.stringify({ state: "open", ticket: id, identity: "2.3" }) + "\n" };
    for (;;) {
      const text = await frame.promise;
      if (!text) break;
      frame = hold();
      yield { stream: "stdout", text };
    }
    return { value: { code: 0, signal: null } };
  });
  return { state, emit };
}

test("Invite binds route, CLI and ref; double click and resize cannot send, unknown cannot fall back after close", async ($, on) => {
  const stream = host(on);
  const { ui, state, clock } = await setup($, on);
  state.native = [routed];
  state.control = () => { stream.state.stops++; stream.emit(); return { state: "closed" }; };
  await ui.press({ key: "live-exit" });
  await ui.press({ key: inspect });
  const draft = (await ui.findAll({ type: "Text" })).map(b => b.text).join(" ");
  for (const label of ["Build", "agy", "12345678", "Orca", "paid turn", "cannot recall", "Send invitation"]) expect(draft).toContain(label);
  expect(draft).not.toContain(pin);
  expect(draft).not.toContain(id);
  await clock.advance(500);
  await ui.redraw(inline);
  await ui.redraw(small);
  await ui.press({ key: "connect-peer" });
  expect(stream.state.launches).toBe(0);
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  expect(await ui.find({ type: "Text", text: /no recall/ })).toBeDefined();
  await clock.advance(500);
  await Promise.all([ui.press({ key: "connect-peer" }), ui.press({ key: "connect-peer" })]);
  await clock.advance(10);
  expect(stream.state.launches).toBe(1);
  stream.emit({ state: "unknown" }, { state: "requested" });
  await clock.advance(10);
  expect(await ui.find({ type: "Text", text: /do not resend/ })).toBeDefined();
  for (const key of ["link-copy", "connect-peer", "link-path", "link-send"]) expect(await ui.find({ key })).toBeUndefined();
  await ui.press({ key: "link-end" });
  expect(stream.state.stops).toBe(1);
  state.native = [{ cli: "agy", id, name: "renamed" }];
  await ui.press({ key: "refresh" });
  expect(await ui.find({ key: "pair-copy" })).toBeDefined();
  await ui.press({ key: "inspect:agy:" + id });
  expect(await ui.find({ key: "connect-peer" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Do not resend/ })).toBeDefined();
  expect(stream.state.launches).toBe(1);
  await ui.unmount();
});

test("Join survives a late unknown receipt; queue, pickup and reply are distinct, even inline", async ($, on) => {
  const stream = host(on);
  const { ui, state, clock } = await setup($, on);
  state.native = [routed];
  let posted = "";
  state.control = data => {
    if (data.op === "disconnect") { stream.emit(); return { state: "closed" }; }
    posted = data.id;
    return { state: "queued", id: posted };
  };
  await ui.press({ key: "live-exit" });
  await ui.redraw(small);
  await ui.press({ key: inspect });
  await clock.advance(500);
  await ui.press({ key: "connect-peer" });
  await clock.advance(10);
  stream.emit({ state: "unknown" }, { state: "waiting" }, { state: "unknown" });
  await clock.advance(20);
  const field = (await ui.find({ type: "Input" }))!.key!;
  await ui.input({ key: field, kind: "change", text: "question" });
  await Promise.all([ui.press({ key: "link-send" }), ui.press({ key: "link-send" })]);
  expect(state.calls.filter(op => op === "control")).toHaveLength(1);
  expect(await ui.find({ type: "Text", text: /Queued/ })).toBeDefined();
  stream.emit({ state: "queued", text: "question", id: posted }, { state: "taken", id: posted });
  await clock.advance(10);
  expect(await ui.find({ type: "Text", text: /Picked up/ })).toBeDefined();
  expect(await ui.find({ key: "link-send" })).toBeUndefined();
  stream.emit({ state: "answered", text: "reply from other CLI\nmore context", id: posted }, { state: "waiting" });
  await clock.advance(10);
  expect(await ui.find({ type: "Text", text: "reply from other CLI" })).toBeDefined();
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await ui.press({ key: "link-older" });
  expect(await ui.find({ type: "Text", text: "more context" })).toBeDefined();
  await ui.press({ key: "link-end" });
  expect(stream.state.launches).toBe(1);
  await ui.unmount();
});

test("One terminal list: paged inline results preserve their position and full keys, not a second copy in Ask once", async ($, on) => {
  const { ui, state } = await setup($, on);
  state.native = Array.from({ length: 7 }, (_, index) => ({ ...routed, id: id.slice(0, -1) + index, name: "Work " + index }));
  await ui.press({ key: "live-refresh" });
  expect(state.calls).not.toContain("running");
  await ui.press({ key: "live-exit" });
  await ui.redraw(inline);
  const page = async () => (await ui.findAll({ type: "Button" })).filter(b => b.key?.startsWith("inspect:"));
  const first = await page();
  expect(first).toHaveLength(2);
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(6);
  await ui.press({ key: "peers-next" });
  const selected = (await page())[0]!;
  expect(selected.key).not.toBe(first[0]!.key);
  await ui.press({ key: selected.key! });
  await ui.press({ key: "inspect-back" });
  state.native.reverse();
  await ui.press({ key: "refresh" });
  expect((await page())[0]!.key).toBe(selected.key);
  state.native.reverse();
  await ui.press({ key: "refresh" });
  await ui.press({ key: "peers-prev" });
  expect((await page())[0]!.key).toBe(first[0]!.key);
  await ui.unmount();
});

for (const dest of ["inspect", "address"]) test("Sessions → " + dest + " opens the exact target and Back refreshes Sessions", async ($, on) => {
  let injected = false;
  const route = dest === "inspect" ? { inspect: inspect.slice("inspect:".length), peer: "" } : { peer: "Build [aabb11]" };
  let nav: unknown = { shape: "nav-1", value: { page: "peers", fromSessions: true, filter: "", ...route } };
  let version = 10;
  on("state.get", { key: "nav" }, (_, e, next) => injected ? { value: { version, value: nav } } : next(e));
  on("state.set", { key: "nav" }, (_, e, next) => { if (!injected) return next(e); nav = e.value; return { value: { isSet: true, version: ++version } }; });
  const { ui, state } = await setup($, on);
  state.native = [routed];
  await ui.press({ key: "live-exit" });
  injected = true;
  const reads = state.agentReads;
  await ui.redraw();
  expect(await ui.find({ type: "Text", text: /Build/ })).toBeDefined();
  await ui.press({ key: dest === "inspect" ? "inspect-back" : "back" });
  expect(nav).toMatchObject({ value: { page: "agents", peer: "" } });
  expect(JSON.stringify(nav)).not.toContain("fromSessions");
  expect(state.agentReads).toBeGreaterThan(reads);
  expect(state.sends).toHaveLength(0);
  await ui.unmount();
});

test("Manual invites stay unverified: one explicit copy, no ticket on screen, no fallback send", async ($, on) => {
  let stop!: () => void;
  const done = new Promise<void>(resolve => { stop = resolve; });
  let target: unknown;
  const invitation = "Manual ShipGang pairing · " + id;
  on("process.spawn", async function* (_, e) {
    target = JSON.parse(String(e.input)).target;
    yield { stream: "stdout", text: JSON.stringify({ state: "open", ticket: id, identity: "3.2", invitation }) + "\n" };
    await done;
    return { value: { code: 0, signal: null } };
  });
  const { ui, state, clock } = await setup($, on);
  state.native = [{ cli: "agy", id, name: "Public demo" }];
  state.control = () => { stop(); return { state: "closed" }; };
  await ui.press({ key: "live-exit" });
  await ui.press({ key: "inspect:agy:" + id });
  expect((await ui.find({ key: "connect-peer" }))?.text).toContain("Pair by copy");
  await clock.advance(500);
  await ui.press({ key: "connect-peer" });
  await clock.advance(20);
  await ui.redraw(small);
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  expect(await ui.find({ type: "Text", text: /unverified/i })).toBeDefined();
  expect(JSON.stringify(await ui.drawn())).not.toContain(id);
  expect(target).toBeUndefined();
  expect(state.copied).toBe("");
  await ui.press({ key: "link-copy" });
  expect(state.copied).toBe(invitation);
  expect(await ui.find({ key: "link-copy" })).toBeUndefined();
  expect(await ui.find({ key: "link-send" })).toBeUndefined();
  stop();
  await clock.advance(20);
  expect((await ui.find({ key: "link-end" }))?.text).toContain("Dismiss");
  await ui.press({ key: "link-end" });
  expect(await ui.find({ key: "pair-copy" })).toBeDefined();
  await ui.press({ key: "inspect:agy:" + id });
  await clock.advance(500);
  expect((await ui.find({ key: "connect-peer" }))?.text).toContain("Pair by copy");
  await ui.unmount();
});

test("Ask once: read every line of a long answer across inline sizes without asking again", async ($, on) => {
  const { ui, state, clock } = await setup($, on);
  const lines = Array.from({ length: 8 }, (_, i) => "answer line " + i);
  state.answer = lines.join("\n");
  await ui.press({ key: "pick:" + listener });
  await ui.redraw(small);
  expect((await ui.find({ key: "live-id" }))?.text).toContain("fron");
  await ui.input({ key: listener, text: "summary?", kind: "change" });
  await ui.press({ key: "live-send" });
  await clock.advance(50);
  for (const props of [small, inline]) {
    await ui.redraw(props);
    const read: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(props.scroll.bodyRows);
      expect(await ui.find({ key: "live-send" })).toBeUndefined();
      read.push(...(await ui.findAll({ type: "Text" })).map(t => t.text).filter(v => v.startsWith("answer line ")));
      if (!await ui.find({ key: "reply-next" })) break;
      await ui.press({ key: "reply-next" });
    }
    expect(read).toEqual(lines);
    await ui.press({ key: "reply-prev" });
    expect(await ui.find({ key: "reply-next" })).toBeDefined();
  }
  expect(state.sends).toHaveLength(1);
  await ui.unmount();
});
