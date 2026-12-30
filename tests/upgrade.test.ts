import { expect, mock, test } from "claude-code/testing";

const start = { isInteractive: true, surface: "terminal", cwd: "/" } as const;

test("reload retains uncertain launches and drafts but drops stale offers, checks and busy controls", async ($, on) => {
  mock.clock(on);
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("ui.panes", () => ({ value: [] }));
  const calls: string[] = [];
  on("mcp.call", (_, e) => { calls.push(e.tool); return { value: { content: [], isError: true } }; });
  const written: Record<string, unknown> = {};
  const previous = {
    planner: { shape: "plan-1", value: { open: true, goal: "keep", preset: "Auto", busy: "attempt", checkingClis: true,
      checks: [{ agent: "grok", status: "found" }], offer: { id: "old" } } },
    manager: { shape: "manager-1", value: { page: "list", busy: "create", prompt: "draft" } },
    receipts: { shape: "receipts-1", value: { work: { target: "work", state: "sending", message: "Sending…" } } },
  };
  on("state.get", { key: "planner" }, () => ({ value: { version: 1, value: previous.planner } }));
  on("state.set", { key: "planner" }, (_, e) => { written.planner = e.value; return { value: { isSet: true, version: 2 } }; });
  on("state.get", { key: "manager" }, () => ({ value: { version: 1, value: previous.manager } }));
  on("state.set", { key: "manager" }, (_, e) => { written.manager = e.value; return { value: { isSet: true, version: 2 } }; });
  on("state.get", { key: "receipts" }, () => ({ value: { version: 1, value: previous.receipts } }));
  on("state.set", { key: "receipts" }, (_, e) => { written.receipts = e.value; return { value: { isSet: true, version: 2 } }; });
  await $.session.start(start);
  expect(written.manager).toMatchObject({ value: { busy: "", prompt: "draft" } });
  expect(written.receipts).toMatchObject({ value: { work: { state: "unknown" } } });
  expect(written.planner).toMatchObject({ value: { goal: "keep", checkingClis: false, uncertain: { id: "attempt" } } });
  expect(JSON.stringify(written.planner)).not.toContain('"old"');
  expect(JSON.stringify(written.planner)).not.toContain('"found"');
  expect(calls).toHaveLength(0);
});

test("pre-upgrade view cannot restore obsolete permission controls", async ($, on) => {
  mock.clock(on);
  on("state.get", { key: "view" }, () => ({ value: { version: 1, value: { shape: "agents-2", value: {
    shown: true, rows: [{ id: "old", status: "needs_input", pending: { id: "stale", kind: "permission", choices: ["allow"] } }],
  } } } }));
  on("state.get", { key: "expanded" }, () => ({ value: { version: 1, value: "old" } }));
  const ui = await $.ui.mount({ plugin: "shipgang", component: "Pane", requestId: "shipgang", surface: "terminal",
    props: { title: "ShipGang", isFocused: true, bodyColumns: 36, placement: "inline", scroll: { offset: 0, bodyRows: 5 }, view: {} } });
  expect(await ui.find({ key: "allow:stale" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Refreshing sessions/ })).toBeDefined();
  await ui.unmount();
});

test("/shipgang yields to another plugin and opens the manager after the conflict is removed", async ($, on) => {
  mock.clock(on);
  let continued = false;
  let shown = false;
  let manager = false;
  let occupied = true;
  const registrations: string[] = [];
  const notices: string[] = [];
  on("ui.toast", (_, e) => { notices.push(e.text); return { value: undefined }; });
  const opens: boolean[] = [];
  on("session.start", (_, e) => { continued = true; return { cwd: e.cwd }; });
  on("command.register", (_, e) => {
    registrations.push(e.name);
    if (occupied && e.name === "shipgang") throw new Error("already registered");
    return { value: { command: e.name } };
  });
  on("command.list", () => ({ value: [{ name: "shipgang", source: "plugin", plugin: "other-view", description: "Prototype" }] }));
  on("command.run", { command: "shipgang" }, () => ({ text: "Prototype" }));
  on("ui.panes", () => ({ value: [{ id: "shipgang", title: "ShipGang", isFocused: false, isPlaced: true, isShown: shown }] }));
  on("ui.open", (_, e) => {
    expect(e.id).toBe("shipgang");
    opens.push(!!e.focus);
    if (e.focus) shown = true;
    return { value: { isPlaced: true } };
  });
  on("session.model", () => ({ value: "main" }));
  on("session.usage", () => ({ value: { startedAt: 1, context: { window: 100000 }, rateLimits: [] } }));
  on("mcp.call", { tool: "agent_list" }, (_, e) => {
    manager = e.args.manager === "history";
    const catalog = [{ agent: "grok", permission: "auto", policy: "Auto-review · Grok checks actions and may ask",
      sandbox: "workspace", sandboxes: ["workspace", "read-only", "strict", "off"] }];
    const data = { sessions: [], panelProtocol: "intent-v1", ...(manager && {
      manager: { protocol: "manager-v1", server: "current", catalog, history: [] },
    }) };
    return { value: { isError: false, content: [{ type: "text", text: JSON.stringify(data) }] } };
  });
  const command = { command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } } as const;
  await $.session.start(start);
  expect(continued).toBe(true);
  expect(registrations).toEqual(["shipgang"]);
  expect(notices).toContain("/shipgang is already in use. Rename or disable the conflicting command and reload plugins.");
  expect((await $.command.run(command)).text).toBe("Prototype");
  expect(opens).toEqual([]);
  occupied = false;
  await $.session.start(start);
  await $.command.run(command);
  expect(manager).toBe(true);
  const ui = await $.ui.mount({ plugin: "shipgang", component: "Pane", requestId: "shipgang", surface: "terminal",
    props: { title: "ShipGang", isFocused: true, bodyColumns: 46, placement: "dock", scroll: { offset: 0, bodyRows: 26 }, view: {} } });
  await ui.press({ key: "settings" });
  expect(await ui.find({ key: "settings-defaults" })).toBeDefined();
  await ui.unmount();
  await $.command.run(command);
  shown = false;
  await $.command.run({ ...command, origin: { kind: "sdk" } });
  await $.command.run(command);
  expect(opens).toEqual([true, false, false, true]);
});

test("a background refresh cannot consume the hidden tab check for a composer command", async ($, on) => {
  mock.clock(on);
  let release!: () => void;
  let reading!: () => void;
  const stalled = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { reading = resolve; });
  const opens: boolean[] = [];
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("command.register", (_, e) => ({ value: { command: e.name } }));
  let first = false;
  on("ui.panes", async () => {
    if (first) { first = false; reading(); await stalled; }
    return { value: [{ id: "shipgang", title: "ShipGang", isFocused: false, isPlaced: true, isShown: false }] };
  });
  on("ui.open", (_, e) => { opens.push(!!e.focus); return { value: { isPlaced: true } }; });
  on("mcp.call", () => ({ value: { content: [], isError: true } }));
  const command = { command: "shipgang", args: "", presentation: { columns: 150, isFullscreen: true } } as const;
  await $.session.start(start);
  first = true;
  const background = $.command.run({ ...command, origin: { kind: "sdk" } });
  await started;
  try { await $.command.run({ ...command, origin: { kind: "composer" } }); }
  finally { release(); await background; }
  expect(opens).toEqual([false, true]);
});

test("a user command without plugin metadata also keeps its name", async ($, on) => {
  let continued = false;
  on("session.start", (_, e) => { continued = true; return { cwd: e.cwd }; });
  on("command.register", (_, e) => {
    if (e.name === "shipgang") throw new Error("occupied");
    return { value: { command: e.name } };
  });
  on("command.list", () => ({ value: [{ name: "shipgang", source: "user", description: "User command" }] }));
  on("command.run", { command: "shipgang" }, () => ({ text: "User command" }));
  await $.session.start({ ...start, isInteractive: false });
  expect(continued).toBe(true);
  const result = await $.command.run({ command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 80, isFullscreen: false } });
  expect(result.text).toBe("User command");
});

test("/shipgang graph answers like any argument the command does not know, and opens nothing", async ($, on) => {
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("command.register", () => ({ value: { command: "shipgang" } }));
  let opened = 0;
  on("ui.open", () => { opened++; return { value: { isPlaced: true } }; });
  await $.session.start(start);
  const run = (args: string) => $.command.run({ command: "shipgang", args, origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  const unknown = await run("no-such-view");
  expect(unknown.text).toContain("Usage: /shipgang");
  expect(unknown.text).not.toContain("graph");
  expect((await run("graph")).text).toBe(unknown.text);
  expect(opened).toBe(0);
});
