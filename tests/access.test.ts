import { expect, mock, test, type Engine } from "claude-code/testing";
import type { On } from "claude-code";
import { dockRows, fieldInsets, paneAt } from "./dock-rows";
import type { AgentRow, Management, Manager } from "../types";
const auto = "Auto-review · Grok checks actions and may ask";
const always = "Always approve · tools can run without asking";

const server = "11111111-1111-4111-8111-111111111111";
const next = "22222222-2222-4222-8222-222222222222";
const pane = paneAt(46, 26);
const inline = { ...pane.props, bodyColumns: 24, placement: "inline", scroll: { offset: 0, bodyRows: 5 } } as const;

async function setup($: Engine, on: On, afterCreate?: () => void) {
  const clock = mock.clock(on);
  const manager: Manager = { protocol: "manager-v1", server, history: [], catalog: [
    { agent: "grok", permission: "auto", policy: auto, sandbox: "workspace", sandboxes: ["workspace", "read-only", "strict", "off"] },
    { agent: "agy", permission: "auto", policy: "Auto · no prompts, no ShipGang sandbox", sandboxes: [] },
    { agent: "custom", policy: "Custom profile", sandboxes: [] },
  ] };
  const sent: Management[] = [];
  const sessions: AgentRow[] = [];
  const messages: string[] = [];
  on("mcp.call", { tool: "agent_panel" }, () => { messages.push("direct"); return { value: { isError: false, content: [] } }; });
  on("prompt.submit", (_, e) => { messages.push("submitted"); return { text: e.text, origin: e.origin }; });
  const focus: string[] = [];
  on("ui.open", (_, e) => { if (e.focus) focus.push("pane"); return { value: { isPlaced: true } }; });
  on("ui.focus", { plugin: "*" }, () => ({}));
  on("ui.toast", () => ({ value: undefined }));
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  on("session.cwd", () => ({ value: "/project" }));
  on("session.model", () => ({ value: "test-main" }));
  on("session.usage", () => ({ value: { startedAt: 1, context: { window: 100000 }, rateLimits: [] } }));
  on("process.run", () => ({ value: { exitCode: 0, stdout: next, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }));
  on("mcp.call", { tool: "agent_list" }, (_, e) => ({ value: { content: [], isError: false,
    structuredContent: { panelProtocol: "intent-v1", manager, sessions: sessions.map(row => ({ ...row,
      settings: e.args.manager === "settings" && e.args.detail === row.id ? row.settings : undefined })) } } }));
  on("mcp.call", { tool: "agent_manage" }, (_, e) => {
    const a: Management = JSON.parse(String(e.args.payload));
    sent.push(a);
    if (a.op === "create") afterCreate?.();
    if (a.op === "defaults") {
      manager.server = next;
      Object.assign(manager.catalog.find(v => v.agent === a.agent)!, { permission: a.permission, sandbox: a.sandbox, policy: a.permission === "always-approve" ? always : auto });
    }
    return { value: { isError: false, content: [{ type: "text", text: JSON.stringify({ ok: true, server: next, session: "fixture", instance: next, revision: next + ":1" }) }] } };
  });
  await $.command.run({ command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  const ui = await $.ui.mount(pane);
  return { ui, manager, sent, sessions, messages, focus, clock, click: (key: string) => ui.press({ key }) };
}

test("Task stays full width across the grid threshold, including Advanced fields", async ($, on) => {
  const { ui, sent, click } = await setup($, on);
  await click("new");
  await ui.input({ key: "new-prompt", kind: "change", text: "x".repeat(180) });
  for (const [bodyColumns, bodyRows] of [[45, 17], [46, 16], [46, 17], [66, 25]] as const) {
    await ui.redraw({ ...pane.props, bodyColumns, scroll: { offset: 0, bodyRows } });
    const root = await ui.drawn();
    expect(fieldInsets(root)).toEqual([0]);
    expect(dockRows(root)).toBeLessThanOrEqual(bodyRows);
    expect(await ui.find({ key: "review-launch" })).toBeDefined();
  }
  await click("advanced");
  expect(fieldInsets(await ui.drawn())).toEqual([0, 0, 0]);
  expect(sent).toHaveLength(0);
  await ui.unmount();
});

test("New agent selects installed CLIs first and keeps the profile order if the check fails", async ($, on) => {
  let failed = false;
  const checks = ["grok", "agy", "muse", "codex", "pi", "opencode"].map(agent => ({ agent, status: agent === "agy" ? "found" : "missing" }));
  on("mcp.call", { tool: "agent_check" }, () => ({ value: {
    content: [{ type: "text", text: JSON.stringify({ checks }) }], isError: failed,
  } }));
  const { ui, click } = await setup($, on);
  await click("new");
  for (const bodyRows of [20, 40]) {
    await ui.redraw({ ...pane.props, scroll: { offset: 0, bodyRows } });
    const labels = (await ui.findAll({ type: "Text" })).map(n => n.text).join(" ");
    expect(labels).toMatch(/● agy.*grok.*custom/);
  }
  await click("back");
  failed = true;
  await click("new");
  expect(await ui.find({ key: "vendor:agy" })).toBeDefined();
  expect(await ui.find({ key: "vendor:grok" })).toBeUndefined();
  await ui.unmount();
});

test("Tall New agent stacks CLI profiles and delivery help without changing a draft on resize", async ($, on) => {
  const { ui, manager, clock, sent, messages, click } = await setup($, on);
  manager.catalog.push(...["pi", "opencode", "muse", "codex"].map(agent => ({ agent, sandboxes: [], policy: "Agent policy" })));
  await clock.advance(2000);
  await click("new");
  const task = "Review checkout";
  await ui.input({ key: "new-prompt", kind: "change", text: task });
  for (const [bodyColumns, bodyRows] of [[46, 33], [46, 34], [48, 36], [66, 38], [82, 48], [48, 19], [81, 39]] as const) {
    await ui.redraw({ ...pane.props, bodyColumns, scroll: { offset: 0, bodyRows } });
    const field = await ui.find({ key: "new-prompt" });
    expect(field?.props.value).toBe(task);
    if (bodyRows >= 34) expect(await ui.find({ type: "Text", text: "Launch profile" })).toBeDefined();
    expect(!!await ui.find({ type: "Text", text: /Only your task/ })).toBe(true);
    expect(await ui.find({ key: "review-launch" })).toBeDefined();
    const tree = await ui.drawn();
    expect(fieldInsets(tree)).toEqual([0]);
    expect(dockRows(tree)).toBeLessThanOrEqual(bodyRows);
  }
  await click("pick-agent");
  expect(await ui.find({ key: "vendor:agy" })).toBeUndefined();
  await click("pick-agent");
  await click("vendor:agy");
  await click("advanced");
  expect(await ui.find({ key: "review-launch" })).toBeUndefined();
  expect(fieldInsets(await ui.drawn())).toEqual([0, 0]);
  await ui.input({ key: "new-alias", text: "Review" });
  await ui.redraw({ ...pane.props, scroll: { offset: 0, bodyRows: 33 } });
  await click("back");
  expect((await ui.find({ key: "new-prompt" }))?.props.value).toBe(task);
  expect(await ui.find({ key: "new-alias" })).toBeUndefined();
  await ui.redraw({ ...pane.props, bodyColumns: 81, scroll: { offset: 0, bodyRows: 39 } });
  await click("advanced");
  expect((await ui.find({ key: "new-alias" }))?.props.value).toBe("Review");
  await click("advanced");
  expect((await ui.find({ key: "new-prompt" }))?.props.value).toBe(task);
  expect((await ui.find({ key: "review-launch" }))?.text).toContain("Review before sending ›");
  await click("review-launch");
  expect(await ui.find({ type: "Text", text: /To · agy.*Review/ })).toBeDefined();
  expect(await ui.find({ key: "ack-access" })).toBeDefined();
  expect(await ui.find({ key: "start:direct" })).toBeUndefined();
  expect([...sent, ...messages]).toHaveLength(0);
  await ui.unmount();
});

async function readReview(ui: Awaited<ReturnType<typeof setup>>["ui"]) {
  const pages: string[] = [];
  while (await ui.find({ key: "launch-next" })) {
    expect(pages.length).toBeLessThan(30);
    expect(await ui.find({ key: "start:via" })).toBeUndefined();
    expect(await ui.find({ key: "start:model" })).toBeUndefined();
    const page = await ui.find({ key: "launch-page" });
    expect(page?.props.height).toBe(2);
    pages.push(page!.text);
    await ui.press({ key: "launch-next" });
  }
  return pages.join("");
}


test("inline launch keeps the full task, access and cost before the one paid action", async ($, on) => {
  const { ui, sent, messages, click } = await setup($, on);
  await ui.redraw({ ...inline, bodyColumns: 82, scroll: { offset: 0, bodyRows: 6 } });
  await click("new");
  await ui.input({ key: "new-prompt", kind: "change", text: "Review the tests. ".repeat(12) + "No edits." });
  await click("review-launch");
  expect((await ui.find({ key: "launch-page" }))?.text).toContain("Task excerpt");
  await click("show-task");
  let content = "";
  for (let i = 0; i < 12 && await ui.find({ key: "launch-next" }); i++) {
    expect(await ui.find({ key: "start:direct" })).toBeUndefined();
    const page = await ui.find({ key: "launch-page" });
    expect(page?.props.height).toBe(3);
    content += page?.text;
    await click("launch-next");
  }
  expect(content).toContain("No edits.");
  expect(content).toContain("Project · ");
  expect(content).toContain("Access · workspace · auto");
  expect(await ui.find({ type: "Text", text: /May cost money.*grok/ })).toBeDefined();
  expect((await ui.find({ type: "Text", text: /Send task/ }))?.props).toMatchObject({ backgroundColor: "claude", color: "inverseText" });
  await click("launch-prev");
  expect(await ui.find({ key: "start:direct" })).toBeUndefined();
  await click("back");
  expect((await ui.find({ key: "new-prompt" }))?.props.value).toContain("No edits.");
  expect([...sent, ...messages]).toHaveLength(0);
  await ui.unmount();
});

test("Launch defaults · one press saves, elevated save requires review, no launch, next form inherits, override stays local", async ($, on) => {
  const { ui, sent, click, clock } = await setup($, on);
  await click("settings");
  await click("settings-defaults");
  expect(await ui.find({ type: "Text", text: /Saved · workspace · auto/ })).toBeDefined();
  await ui.redraw(inline);
  expect(await ui.find({ key: "vendor:custom" })).toBeUndefined();
  expect(await ui.find({ key: "start:model" })).toBeUndefined();
  await click("sandbox:grok:strict");
  expect((await ui.find({ key: "save-default" }))?.text).toContain("grok · strict · auto");
  expect(await ui.find({ key: "review-default" })).toBeUndefined();
  await click("save-default");
  expect(sent).toEqual([{ op: "defaults", server, agent: "grok", permission: "auto", sandbox: "strict" }]);
  expect(await ui.find({ type: "Text", text: /Default saved/ })).toBeDefined();
  await click("permission:grok:always-approve");
  await click("sandbox:grok:off");
  expect(await ui.find({ type: "Text", text: /No sandbox · can write outside/ })).toBeDefined();
  await click("review-default");
  await click("sandbox:grok:workspace");
  expect(await ui.find({ key: "save-default" })).toBeUndefined();
  await click("review-default");
  expect(sent).toHaveLength(1);
  await click("save-default");
  expect(sent[1]).toEqual({ op: "defaults", server: next, agent: "grok", permission: "always-approve", sandbox: "workspace" });
  expect(await ui.find({ type: "Text", text: /Default saved/ })).toBeDefined();
  await click("back");
  await click("agents");
  await click("new");
  await click("advanced");
  await click("choose-model");
  await click("review-access");
  expect(await ui.find({ type: "Text", text: /● always-approve/ })).toBeDefined();
  await click("permission:grok:auto");
  await click("sandbox:grok:strict");
  await click("access-done");
  expect(await readReview(ui)).toContain("strict");
  expect(await ui.find({ type: "Text", text: /No task sent/ })).toBeDefined();
  await clock.advance(450);
  await click("start:model");
  expect(sent[2]).toEqual({ op: "create", server: next, agent: "grok", permission: "auto", sandbox: "strict", cwd: "/project", alias: "" });
  await ui.unmount();
});

test("access defaults · change vendor clears permission, stale review cannot save, prompt survives", async ($, on) => {
  const { ui, manager, sent, clock, click } = await setup($, on);
  await click("new");
  await ui.input({ key: "new-prompt", kind: "change", text: "draft stays" });
  await click("review-launch");
  await click("permission:grok:always-approve");
  await click("edit-launch");
  await click("advanced");
  await click("edit-default");
  await click("vendor:agy");
  expect(await ui.find({ key: "permission:grok:auto" })).toBeUndefined();
  await click("permission:agy:default");
  expect((await ui.find({ key: "save-default" }))?.text).toContain("agy");
  manager.server = next;
  await clock.advance(2200);
  expect(await ui.find({ key: "save-default" })).toBeUndefined();
  await click("review-form");
  await click("new-with-access");
  expect((await ui.find({ key: "new-prompt" }))?.props.value).toBe("draft stays");
  expect(sent).toHaveLength(0);
  await ui.unmount();
});

test("new Grok · elevated launch is explicit and a sandbox change cancels its review", async ($, on) => {
  const { ui, sent, click, clock } = await setup($, on);
  await click("new");
  await click("advanced");
  expect(await ui.find({ key: "permission:grok:always-approve" })).toBeUndefined();
  await click("choose-model");
  await click("permission:grok:always-approve");
  expect(await ui.find({ key: "start:model" })).toBeUndefined();
  await click("ack-access");
  expect(await ui.find({ key: "start:model" })).toBeDefined();
  await click("sandbox:grok:off");
  expect(await ui.find({ key: "start:model" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /outside the project/ })).toBeDefined();
  await click("ack-access");
  expect(sent).toHaveLength(0);
  await clock.advance(450);
  await click("start:model");
  expect(sent).toEqual([{ op: "create", agent: "grok", alias: "", cwd: "/project", server, permission: "always-approve", sandbox: "off" }]);
  await ui.unmount();
});

for (const writable of [true, false]) test("Choose model first · live writable offer " + writable, async ($, on) => {
  const { ui, sent, sessions, messages, focus, click, clock } = await setup($, on);
  const task = "Hold this until I choose a model";
  await ui.redraw({ ...pane.props, scroll: { offset: 0, bodyRows: 17 } });
  await click("new");
  expect(focus).toEqual(["pane"]);
  expect((await ui.find({ key: "new-prompt" }))?.props.autoFocus).toBe(true);
  expect(await ui.find({ key: "vendor:agy" })).toBeDefined();
  expect(await ui.find({ key: "new-alias" })).toBeUndefined();
  await click("advanced");
  expect((await ui.find({ key: "choose-model" }))?.text).toContain("Open to choose");
  expect(await ui.find({ type: "Text", text: /Model B/ })).toBeUndefined();
  await ui.input({ key: "new-prompt", kind: "change", text: task });
  await click("choose-model");
  expect(await ui.find({ type: "Text", text: /Open grok without sending/ })).toBeDefined();
  expect(await ui.find({ key: "start:via" })).toBeUndefined();
  expect(sent).toHaveLength(0);
  sessions.push({ id: "fixture", instance: next, revision: next + ":1", agent: "grok", status: "done", canSend: true,
    cwd: "/project", sandbox: "workspace", transcript: "/transcript", current: "", recent: [],
    settings: [{ id: "model", name: "Model", current: "a", writable, options: [{ value: "a", name: "Model A" }, { value: "b", name: "Model B" }] }] });
  await clock.advance(450);
  await click("start:model");
  expect(sent).toEqual([{ op: "create", agent: "grok", cwd: "/project", alias: "", server, permission: "auto" }]);
  if (writable) {
    expect((await ui.find({ key: "pick:model:b" }))?.text).toContain("Model B");
    await click("pick:model:b");
    expect(sent[1]).toEqual({ op: "configure", session: "fixture", revision: next + ":1", id: "model", value: "b" });
  } else {
    expect(await ui.find({ type: "Text", text: /No writable model/ })).toBeDefined();
    expect(await ui.find({ key: "pick:model:b" })).toBeUndefined();
  }
  await click("tab:chat");
  expect((await ui.find({ key: "acp:" + next + ":prompt" }))?.props.value).toBe(task);
  expect(sent).toHaveLength(writable ? 2 : 1);
  expect(messages).toHaveLength(0);
  await ui.unmount();
});

test("24×5 · changing CLI or a stale offer never carries approval into another review", async ($, on) => {
  const { ui, sent, click, manager, clock } = await setup($, on);
  await ui.redraw(inline);
  await click("new");
  expect((await ui.find({ key: "toggle-cli" }))?.text).toContain("grok");
  expect(await ui.find({ key: "vendor:agy" })).toBeDefined();
  await ui.input({ key: "new-prompt", kind: "change", text: "Hello" });
  await click("toggle-cli");
  await click("vendor:agy");
  await ui.input({ key: "new-prompt", kind: "submit", text: "Hello" });
  const reviewed = await readReview(ui);
  expect(reviewed).toContain("Hello");
  expect(reviewed).toContain("/project");
  expect(reviewed).toContain("Elevated access");
  expect(await ui.find({ type: "Text", text: /May cost money/ })).toBeDefined();
  expect(await ui.find({ key: "start:direct" })).toBeUndefined();
  await click("ack-access");
  expect(await ui.find({ key: "start:direct" })).toBeDefined();
  manager.server = next;
  await clock.advance(2200);
  expect(await ui.find({ key: "start:direct" })).toBeUndefined();
  await click("review-form");
  expect((await ui.find({ key: "new-prompt" }))?.props.value).toBe("Hello");
  await click("review-launch");
  expect(await ui.find({ key: "start:direct" })).toBeUndefined();
  expect(sent).toHaveLength(0);
  await ui.unmount();
});

for (const props of [inline, { ...pane.props, bodyColumns: 66, scroll: { offset: 0, bodyRows: 25 } }]) {
  test("Resize and CLI picker preserve task; only a launch requires a path · " + props.bodyColumns, async ($, on) => {
    const { ui, sent, messages, click } = await setup($, on);
    await ui.redraw(props);
    await click("new");
    await ui.input({ key: "new-prompt", kind: "change", text: "Draft survives" });
    await ui.redraw({ ...props, bodyColumns: props.bodyColumns + 1 });
    expect((await ui.find({ key: "new-prompt" }))?.props.value).toBe("Draft survives");
    await click(props.placement === "inline" ? "toggle-cli" : "pick-agent");
    await click("advanced");
    await click("clear-project");
    expect(await ui.find({ key: "choose-model" })).toBeUndefined();
    expect(await ui.find({ key: "review-launch" })).toBeUndefined();
    expect(sent).toHaveLength(0);
    expect(messages).toHaveLength(0);
    await ui.unmount();
  });
}

test("Specialist detail · private report path and failure are distinct from project files", async ($, on) => {
  let copied = "";
  on("ui.copy", (_, e) => { copied = e.text; return { value: { isCopied: true } }; });
  const { ui, clock, sessions, click } = await setup($, on);
  const report = "/shipgang home/reports/one.md";
  sessions.push({ id: "one", instance: next, revision: next + ":1", agent: "grok", status: "done", specialist: true, report,
    cwd: "/project", sandbox: "read-only", transcript: "/log", current: "", recent: [] });
  await clock.advance(2200);
  await click("row:one");
  await click("tab:settings");
  expect(await ui.find({ type: "Text", text: /Private report.*one.md/ })).toBeDefined();
  await click("copy-report");
  expect(copied).toBe(report);
  sessions[0] = { ...sessions[0]!, report: undefined, reportFailed: true };
  await clock.advance(2200);
  expect(await ui.find({ type: "Text", text: /Private report not saved/ })).toBeDefined();
  expect(await ui.find({ key: "copy-report" })).toBeUndefined();
  await ui.unmount();
});

test("Long task review shows the whole task on demand and never carries acknowledgement through edits", async ($, on) => {
  const { ui, sent, click } = await setup($, on);
  const task = "Summarize the documentation. ".repeat(8) + "Do not edit.";
  await click("new");
  await ui.input({ key: "new-prompt", kind: "change", text: task });
  await click("vendor:agy");
  await click("route:via");
  await click("review-launch");
  await click("ack-access");
  await click("show-task");
  expect(await ui.find({ type: "Text", text: /Do not edit/ })).toBeDefined();
  expect(await ui.find({ key: "start:via" })).toBeDefined();
  await click("back");
  expect((await ui.find({ key: "new-prompt" }))?.props.value).toBe(task);
  await ui.input({ key: "new-prompt", kind: "change", text: "Different task" });
  await click("route:direct");
  await click("review-launch");
  expect(await ui.find({ key: "start:direct" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Different task/ })).toBeDefined();
  expect(sent).toHaveLength(0);
  await ui.unmount();
});

test("Back preserves an unsent task and Settings still opens launch defaults", async ($, on) => {
  const { ui, sent, messages, click } = await setup($, on);
  await click("new");
  await ui.input({ key: "new-prompt", kind: "change", text: "Private draft" });
  await click("back");
  await click("new");
  expect((await ui.find({ key: "new-prompt" }))?.props.value).toBe("Private draft");
  await click("back");
  await click("settings");
  await click("settings-defaults");
  expect(await ui.find({ key: "new-with-access" })).toBeDefined();
  expect(sent).toHaveLength(0);
  expect(messages).toHaveLength(0);
  await ui.unmount();
});

test("A delayed specialist receipt never resets a newer Agents form", async ($, on) => {
  let state: unknown;
  let version = 1;
  on("state.get", { key: "manager" }, () => ({ value: { version, value: state } }));
  on("state.set", { key: "manager" }, (_, e) => { state = e.value; return { value: { version: ++version, isSet: true } }; });
  on("agent.list", () => ({ value: [] }));
  on("agent.limits", () => ({ value: { concurrent: 20, depth: 3, isBackgroundEnabled: true } }));
  const checks = ["grok", "agy", "muse", "codex", "pi", "opencode"].map(agent => ({ agent, status: "found" }));
  on("mcp.call", { tool: "agent_check" }, () => ({ value: {
    content: [{ type: "text", text: JSON.stringify({ checks }) }], isError: false,
  } }));
  const form = { page: "new", formId: "other", prompt: "Keep me", alias: "New draft", route: "direct" };
  const { sent, messages, ui, click, clock } = await setup($, on, () => {
    state = { shape: "manager-1", value: form };
    version++;
  });
  await $.command.run({ command: "shipgang", args: "suggest", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  await ui.input({ key: "map-goal", kind: "change", text: "Research options" });
  for (const key of ["template:trial", "add-role", "add:Researcher", "review-role", "member-start"]) await click(key);
  for (let i = 0; i < 10 && await ui.find({ key: "member-next" }); i++) await click("member-next");
  await clock.advance(500);
  await click("member-confirm");
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ op: "create", specialist: true });
  expect(messages).toEqual(["direct"]);
  expect(state).toMatchObject({ value: form });
  await ui.unmount();
});

test("a server with other access labels keeps the pane and locks that agent to its current access", async ($, on) => {
  const { ui, manager, sent, clock, click } = await setup($, on);
  manager.catalog[0]!.policy = "Auto-review · older wording";
  await clock.advance(2000);
  expect(await ui.find({ type: "Text", text: /Invalid ShipGang response/ })).toBeUndefined();
  await click("settings");
  await click("settings-defaults");
  expect(await ui.find({ key: "permission:grok:always-approve" })).toBeUndefined();
  await click("back");
  await click("agents");
  await click("new");
  await click("advanced");
  expect(await ui.find({ key: "permission:grok:always-approve" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /older wording/ })).toBeDefined();
  await click("choose-model");
  await clock.advance(450);
  await click("start:model");
  expect(sent).toEqual([{ op: "create", server, agent: "grok", permission: "auto", cwd: "/project", alias: "" }]);
  await ui.unmount();
});
