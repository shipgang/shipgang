import { expect, mock, test, type Engine } from "claude-code/testing";
import type { AgentInfo, AgentSpawnInput, On } from "claude-code";
import { dockRows, paneAt } from "./dock-rows";
import type { AgentRow, Management } from "../types";
import { fingerprint } from "../hooks/outbox";
import { withinTree } from "../hooks/native";
import { mapRow, nativeTree, summary } from "../hooks/map-data";

const pane = paneAt(46, 30);
const command = { command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } } as const;
const server = "11111111-1111-4111-8111-111111111111";
const instance = "22222222-2222-4222-8222-222222222222";
const intent = "33333333-3333-4333-8333-333333333333";
const base = "a".repeat(40);
const poison = 'provider failed: {"api_key":"fixture123456"}';
function member(id: string, extra: Partial<AgentInfo> = {}) {
  return { id, status: "running", taskStatus: "running", startTime: 10, kind: "local_agent", type: "shipgang:isolated-builder",
    spawnedBy: "shipgang", label: poison, description: poison, cwd: "/work/.claude/worktrees/shipgang-abc", ...extra } as AgentInfo;
}
const row: AgentRow = { id: "acp-session", instance, status: "running", agent: "grok", alias: "Researcher", label: poison,
  cwd: "/work", sandbox: "read-only", transcript: "/local", current: poison, recent: [poison] };

async function setup($: Engine, on: On, args = "") {
  const clock = mock.clock(on);
  const s = { rows: [row], members: [member("one")], enabled: true, cwd: "/work", mode: "default", parent: "test-model", server,
    checkStall: undefined as (() => Promise<void>) | undefined, checkFails: false, refusedAgent: false, configIssues: [] as string[],
    stall: undefined as (() => Promise<void>) | undefined, slowSpawn: undefined as (() => Promise<void>) | undefined,
    missingHost: false, offline: false, refused: false, manageError: "", inPlace: false, tree: "", head: base, nativeReads: 0, checks: 0, proofs: 0, releases: 0,
    launched: [] as AgentSpawnInput[], profiles: [] as { permissionMode?: string; name: string; tools?: readonly string[] }[],
    stops: [] as (string | undefined)[], mutations: [] as Management[], prompts: [] as unknown[], notices: [] as string[] };
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  on("ui.toast", (_, e) => { s.notices.push(JSON.stringify(e)); return { value: undefined }; });
  on("session.cwd", () => ({ value: s.cwd }));
  on("session.model", () => ({ value: s.parent }));
  on("state.get", { plugin: "engine", key: "mode" }, () => ({ value: { version: 1, value: s.mode } }));
  on("agent.list", () => { s.nativeReads++; if (s.missingHost) throw new Error("host offline"); return { value: s.members }; });
  on("agent.limits", () => ({ value: { concurrent: 20, depth: 3, isBackgroundEnabled: s.enabled } }));
  on("agent.register", (_, e) => { s.profiles.push(e); return { value: { agent: "shipgang:" + e.name } }; });
  on("vcs.detect", (_, e) => ({ root: e.path, mainRoot: "/work", vcs: "git", revision: s.head, branch: "test", defaultBranch: "main", remote: null }));
  on("vcs.list", () => [{ path: s.tree, vcs: "git" }]);
  on("vcs.isolate", (_, e) => {
    s.tree = s.inPlace ? s.cwd : s.cwd + "/.claude/worktrees/" + e.name;
    return { path: s.tree, vcs: "git" };
  });
  on("vcs.release", () => { s.releases++; return { isReleased: true }; });
  on("agent.spawn", async (_, e) => {
    s.launched.push(e);
    await s.slowSpawn?.();
    return s.refused ? { deny: "fixture" } : { model: "test-model", agentId: "started" };
  });
  on("tool.call", { tool: "TaskStop" }, (_, e) => {
    s.stops.push(e.task_id);
    return s.refused ? { deny: "fixture" } : { result: { task_id: e.task_id, task_type: "local_agent", message: "stopped" } };
  });
  on("mcp.call", { tool: "agent_list" }, async () => {
    await s.stall?.();
    const catalog = ["codex", "grok", "agy"].map(agent => ({ agent, policy: "test", sandboxes: [] }));
    return { value: { isError: s.offline, content: [], structuredContent: { panelProtocol: "intent-v1", sessions: s.rows,
      manager: { protocol: "manager-v1", server: s.server, catalog, history: [] } } } };
  });
  on("mcp.call", { tool: "agent_check" }, async () => {
    s.checks++;
    await s.checkStall?.();
    if (s.checkFails) return { value: { content: [], isError: true } };
    const checks = Object.entries({ codex: "found", grok: "found", agy: "found", pi: "npx-only", opencode: "attached", muse: "custom" })
      .map(([agent, status]) => ({ agent, status })).filter(c => !s.refusedAgent || c.agent !== "grok");
    const configIssues = s.configIssues.length ? { configIssues: s.configIssues } : {};
    return { value: { content: [{ type: "text", text: JSON.stringify({ checks, ...configIssues }) }], isError: false } };
  });
  on("process.run", () => { s.proofs++; return { value: { exitCode: 0, stdout: intent, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }; });
  on("mcp.call", { tool: "agent_manage" }, (_, e) => {
    s.mutations.push(JSON.parse(String(e.args.payload)));
    if (s.manageError) return { value: { content: [{ type: "text", text: s.manageError }], isError: true } };
    return { value: { content: [{ type: "text", text: JSON.stringify({ ok: true, session: row.id, instance, revision: instance + ":1" }) }], isError: false } };
  });
  on("mcp.call", { tool: "agent_panel" }, (_, e) => { s.prompts.push(e.args); return { value: { content: [], isError: false } }; });
  await $.command.run({ ...command, args });
  const ui = await $.ui.mount(pane);
  const press = (key: string) => ui.press({ key });
  const plan = async (goal = "Build a fixture") => {
    if (args !== "suggest") await $.command.run({ ...command, args: "suggest" });
    await ui.input({ key: "map-goal", text: goal, kind: "change" });
    for (const key of ["template:trial", "remove-role", "remove-role", "remove-role"]) await press(key);
    const roles = goal.startsWith("Review") ? ["Reviewer"] : goal.startsWith("Research") ? ["Analyst", "Researcher"] : ["Researcher", "Reviewer", "Builder"];
    for (const role of roles) { await press("add-role"); await press("add:" + role); }
    if (roles.includes("Builder")) await press("include-role");
  };
  const reviewAll = async () => {
    await press("member-start");
    for (let i = 0; i < 50 && await ui.find({ key: "member-next" }); i++) await press("member-next");
  };
  const run = async () => {
    await reviewAll();
    if (await ui.find({ key: "risk-review" })) await press("risk-review");
    await clock.advance(500);
    await press("member-confirm");
  };
  return { s, clock, ui, press, run, plan, reviewAll };
}

test("Sessions bounds background tasks and never stores free text", () => {
  const tree = nativeTree([member("a")]);
  expect(JSON.stringify([tree, mapRow(row)]).includes("fixture123456")).toBe(false);
  for (const bad of [poison, "Authorization: Basic secret", "x-api-key value", "bad\u202e", "bad\n", "sk-1234567890"]) expect(summary(bad)).toBe("[hidden]");
  const many = nativeTree(Array.from({ length: 1000 }, (_, i) => member(String(i), { startTime: 1000 - i })));
  expect(many.more).toBe(980);
  expect(many.native[0]?.key).toBe("native:1:999");
});

test("Team is passive, checks discovery once and refreshes native agents in the inbox", async ($, on) => {
  const { s, clock, ui, plan } = await setup($, on, "suggest");
  await plan("Review this");
  await clock.advance(6000);
  expect(await ui.find({ key: "review-role" })).toBeDefined();
  expect(await ui.find({ key: "seat:1" })).toBeUndefined();
  expect(s.checks).toBe(1);
  expect(s.proofs + s.launched.length + s.profiles.length + s.mutations.length + s.prompts.length).toBe(0);
  await $.command.run(command);
  const reads = s.nativeReads;
  await clock.advance(6000);
  expect(s.nativeReads > reads).toBe(true);
  await ui.unmount();
});

test("Builder launch binds the reviewed model to a verified separate Git worktree", async ($, on) => {
  const { s, ui, press, run, plan } = await setup($, on);
  s.mode = "auto";
  await plan();
  await press("review-role");
  await press("member-start");
  expect(await ui.find({ key: "member-confirm" })).toBeUndefined();
  await press("risk-review");
  await press("member-confirm");
  await press("risk-back");
  expect(s.launched).toHaveLength(0);
  await press("member-edit");
  await press("model:haiku");
  expect(await ui.find({ key: "member-confirm" })).toBeUndefined();
  await run();
  expect(s.launched).toHaveLength(1);
  expect(s.launched[0]?.cwd).toBe(s.tree);
  expect(s.tree).toContain("/work/.claude/worktrees/shipgang-");
  expect(s.launched[0]?.model).toBe("haiku");
  expect(s.launched[0]?.prompt).toContain("Build a fixture");
  await ui.unmount();
});

for (const change of ["cwd", "mode", "model", "disabled", "head", "inPlace"]) test("Builder refuses changed " + change, async ($, on) => {
  const { s, ui, press, run, plan } = await setup($, on);
  await plan();
  await press("review-role");
  if (change === "cwd") s.cwd = "/elsewhere";
  if (change === "mode") s.mode = "bypassPermissions";
  if (change === "model") s.parent = "different";
  if (change === "disabled") s.enabled = false;
  if (change === "head") s.head = "b".repeat(40);
  if (change === "inPlace") s.inPlace = true;
  await run();
  expect(s.launched).toHaveLength(0);
  expect(s.mutations).toHaveLength(0);
  await ui.unmount();
});

test("disabled background and unavailable specialists have no implicit full-access fallback", async ($, on) => {
  const { s, ui, clock, plan } = await setup($, on);
  s.enabled = false;
  s.offline = true;
  await clock.advance(2000);
  await plan();
  for (const n of [0, 1, 2]) { await ui.press({ key: "seat:" + n }); expect(await ui.find({ key: "review-role" })).toBeUndefined(); }
  expect(s.proofs + s.launched.length).toBe(0);
  await ui.unmount();
});

test("an inspector uses a read-only tool list and missing receipt cannot replay", async ($, on) => {
  const { s, ui, press, run, clock, plan } = await setup($, on);
  await plan("Research alternatives");
  await press("seat:0");
  await press("review-role");
  let release!: () => void, started!: () => void;
  const ready = new Promise<void>(r => { started = r; });
  s.slowSpawn = () => new Promise<void>(r => { release = r; started(); });
  const pending = run();
  await ready;
  try {
    expect(s.profiles[0]?.tools).toEqual(["Read", "Grep", "Glob"]);
    expect(s.launched[0]?.cwd).toBe("/work");
    expect(await ui.find({ key: "member-start" })).toBeUndefined();
    await $.command.run(command);
    expect(await ui.find({ key: "inspect:native:10:one" })).toBeDefined();
    s.rows = ["a", "b"].map(instance => ({ ...row, id: instance, instance, status: "needs_input", requestKind: "permission" }));
    await clock.advance(166000);
    await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
    expect(await ui.find({ key: "row:a" })).toBeDefined();
    s.missingHost = true;
    await $.command.run({ ...command, args: "suggest" });
    await press("suggest-team");
    expect(await ui.find({ key: "result-checked" })).toBeUndefined();
    s.missingHost = false;
    await press("result-retry");
    expect(await ui.find({ type: "Text", text: /No match/ })).toBeDefined();
    expect(await ui.find({ key: "result-checked" })).toBeDefined();
    await press("result-back");
    expect(await ui.find({ type: "Text", text: /Outcome unknown/ })).toBeDefined();
  } finally { release(); await pending; }
  await clock.advance(2000);
  expect(s.launched).toHaveLength(1);
  await ui.unmount();
});

for (const stale of [false, true]) test("an ACP reviewer uses the exact server offer once · stale " + stale, async ($, on) => {
  const { s, ui, press, run, plan, clock } = await setup($, on);
  await plan();
  await press("seat:1");
  await press("review-role");
  if (stale) s.server = instance;
  await clock.advance(2000);
  await run();
  expect(s.mutations).toEqual(stale ? [] : [{ op: "create", specialist: true, agent: "codex", cwd: "/work", alias: expect.stringMatching(/^Reviewer-[a-f0-9]{8}$/), server }]);
  expect(s.prompts).toHaveLength(stale ? 0 : 1);
  if (!stale) expect(JSON.stringify(s.prompts)).toContain("Build a fixture");
  expect(s.launched).toHaveLength(0);
  await ui.unmount();
});

for (const ours of [true, false]) test("only our server's refusal to start an ACP specialist reads Not started · " + ours, async ($, on) => {
  const { s, ui, press, run, plan } = await setup($, on);
  s.manageError = ours ? "Not started · cwd is not an existing directory" : "Connection closed";
  await plan();
  await press("seat:1");
  await press("review-role");
  await run();
  expect(s.mutations).toHaveLength(1);
  expect(await ui.find({ type: "Text", text: /Outcome unknown/ }) === undefined).toBe(ours);
  expect(await ui.find({ type: "Text", text: /Last · codex · Not started/ }) !== undefined).toBe(ours);
  if (ours) expect(await ui.find({ type: "Text", text: "cwd is not an existing directory" })).toBeDefined();
  expect(s.prompts).toHaveLength(0);
  await ui.unmount();
});

test("the review target can be switched to the exact retained Builder checkout", async ($, on) => {
  const { s, ui, plan, press, run } = await setup($, on);
  await plan();
  await press("review-role");
  await run();
  s.members = [member("started", { cwd: s.tree, startTime: Number.MAX_SAFE_INTEGER })];
  await press("suggest-team");
  expect(await ui.find({ type: "Text", text: /1 possible/ })).toBeDefined();
  // A hook cannot manufacture a real host agent ID. The verified checkout survives uncertain launch.
  await press("result-checked");
  await press("suggest-team");
  await press("seat:1");
  await press("review-role");
  await ui.input({ key: "member-brief", text: "Inspect exactly this checkout", kind: "change" });
  await press("offer-back");
  await press("seat:1");
  await press("review-role");
  expect((await ui.find({ key: "member-brief" }))?.props.value).toBe("Inspect exactly this checkout");
  await press("offer-tree:2");
  await run();
  expect(s.mutations).toEqual([{ op: "create", specialist: true, agent: "codex", cwd: s.tree, alias: expect.stringMatching(/^Reviewer-[a-f0-9]{8}$/), server }]);
  expect(JSON.stringify(s.prompts)).toContain("Inspect exactly this checkout");
  await ui.unmount();
});

test("registered member types are hidden and engine spawns cannot impersonate a reviewed gesture", async $ => {
  const provider = { plugin: "shipgang", tier: "user" } as const;
  for (const agent of ["shipgang:isolated-builder", "shipgang:inspector"]) {
    expect((await $.agent.offer({ agent, provider, source: "plugin", description: "fixture" })).isOffered).toBe(false);
    const result = await $.agent.spawn({ subagentType: agent, provider, tool_use_id: "test", prompt: "not reviewed",
      description: "test", parentModel: "test", background: true, permissionMode: "auto", fork: false });
    expect(result.deny).toBeDefined();
  }
});

test("the native profile pins reviewed permissions even when the parent changes during spawn", async ($, on) => {
  const { s, ui, press, run, plan } = await setup($, on);
  s.slowSpawn = async () => { s.mode = "bypassPermissions"; };
  await plan();
  await press("review-role");
  await run();
  expect(s.profiles[0]?.permissionMode).toBe("default");
  expect(s.profiles[0]?.tools?.includes("Bash")).toBe(false);
  expect(await ui.find({ type: "Text", text: /Outcome unknown/ })).toBeDefined();
  expect(s.launched).toHaveLength(1);
  await ui.unmount();
});

test("Builder confines existing and new paths, including resolved links, and refuses hook configuration", async () => {
  const root = "/tmp/.claude/worktrees/shipgang-test";
  async function resolve(path: string) {
    if (path === root || path === root + "/file") return { realPath: path };
    if (path === root + "/alias") return { realPath: root + "/.claude/settings.json" };
    if (path === root + "/link") return { realPath: "/outside" };
    if (path === root + "/unknown") return {};
    throw new Error("stat failed: ENOENT");
  }
  for (const bad of ["../x", ".git/config", ".GIT", ".gitmodules", ".claude/settings.json", ".mcp.json", "alias", "link", "link/new.txt", "unknown"]) {
    expect(await withinTree(root, root + "/" + bad, resolve)).toBe(false);
  }
  expect(await withinTree(root, root + "X/file", resolve)).toBe(false);
  expect(await withinTree(root, "file", resolve)).toBe(false);
  for (const good of ["file", "new", "dir/sub/new"]) expect(await withinTree(root, root + "/" + good, resolve)).toBe(true);
});

test("a small or resized pane cannot approve a previous review", async ($, on) => {
  const { ui, press, plan, s } = await setup($, on);
  await plan();
  await press("review-role");
  await press("member-start");
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 23, scroll: { offset: 0, bodyRows: 4 } });
  expect(await ui.find({ key: "member-confirm" })).toBeUndefined();
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
  expect(await ui.find({ key: "member-confirm" })).toBeUndefined();
  expect(await ui.find({ key: "member-next" })).toBeDefined();
  expect(s.launched).toHaveLength(0);
  await ui.unmount();
});

test("24-column access review keeps the complete permission mode on one line", async ($, on) => {
  const { s, ui, press, plan, reviewAll } = await setup($, on);
  s.mode = "bypassPermissions";
  await plan();
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
  await press("review-role");
  await reviewAll();
  expect(await ui.find({ key: "member-confirm" })).toBeUndefined();
  await press("risk-review");
  expect(await ui.find({ type: "Text", text: /^(?=.{1,24}$).*bypassPermissions/ })).toBeDefined();
  expect(await ui.find({ key: "member-confirm" })).toBeDefined();
  await press("risk-back");
  expect(await ui.find({ key: "member-confirm" })).toBeUndefined();
  expect(s.launched).toHaveLength(0);
  await ui.unmount();
});

test("Team: inline agent switch, skip and resize never launch", async ($, on) => {
  const { s, ui, press, plan } = await setup($, on, "suggest");
  await plan();
  for (const width of [38, 39, 40, 41, 42, 46, 48, 82]) {
    await ui.redraw({ ...pane.props, bodyColumns: width, scroll: { offset: 0, bodyRows: 17 } });
    expect(dockRows(await ui.drawn()) <= 17).toBe(true);
    expect(await ui.find({ key: "review-role" })).toBeDefined();
  }
  expect((await ui.find({ key: "vendor:1" }))?.text).toContain("Codex");
  await press("vendor:1");
  await press("pick:claude");
  expect((await ui.find({ key: "vendor:1" }))?.text).toContain("Claude");
  await press("skip-role");
  expect(await ui.find({ type: "Text", text: /2\/3 included/ })).toBeDefined();
  expect(await ui.find({ key: "review-role" })).toBeUndefined();
  await press("include-role");
  expect(await ui.find({ key: "review-role" })).toBeDefined();
  expect(s.launched.length + s.mutations.length + s.prompts.length).toBe(0);
  await ui.unmount();
});

test("Suggest: elevated access, previous attempt and a Git warning leave room for review", async ($, on) => {
  const { ui, s, plan, press, run } = await setup($, on);
  s.mode = "bypassPermissions";
  s.refused = true;
  await plan();
  await press("review-role");
  await run();
  s.head = "unborn";
  await press("suggest-team");
  await ui.redraw({ ...pane.props, bodyColumns: 46, scroll: { offset: 0, bodyRows: 17 } });
  await press("review-role");
  expect(await ui.find({ type: "Text", text: /! Worktree/ })).toBeDefined();
  expect(dockRows(await ui.drawn()) <= 17).toBe(true);
  expect(await ui.find({ key: "review-role" })).toBeDefined();
  if (await ui.find({ key: "draft-info" })) await press("draft-info");
  expect(await ui.find({ type: "Text", text: /! Elevated/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /Last · claude · Not started/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /trusted Git/ })).toBeDefined();
  expect(s.launched).toHaveLength(1);
  await ui.unmount();
});

test("Suggest: missing roles are not counted; unavailable CLI checks keep the draft usable", async ($, on) => {
  const { ui, s, press, plan, clock } = await setup($, on);
  s.enabled = false;
  s.offline = true;
  await clock.advance(2000);
  await plan();
  await ui.redraw({ ...pane.props, bodyColumns: 46, scroll: { offset: 0, bodyRows: 17 } });
  await press("suggest-team");
  expect(await ui.find({ type: "Text", text: /0\/3 included/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /CLI check unavailable/ })).toBeDefined();
  expect((await ui.find({ key: "vendor:0" }))?.text).toContain("Missing");
  expect(dockRows(await ui.drawn()) <= 17).toBe(true);
  expect(await ui.find({ key: "review-role" })).toBeUndefined();
  expect(await ui.find({ key: "vendor:0" })).toBeDefined();
  await ui.unmount();
});

test("Suggest: compact draft keeps feedback and every action usable without launching", async ($, on) => {
  const { s, ui, press, plan } = await setup($, on, "suggest");
  await plan("Research " + "x".repeat(3600));
  for (const [bodyColumns, bodyRows, placement] of [[24, 5, "inline"], [30, 8, "inline"], [46, 6, "dock"], [38, 12, "dock"]] as const) {
    await ui.redraw({ ...pane.props, placement, bodyColumns, scroll: { offset: 0, bodyRows } });
    expect(dockRows(await ui.drawn()) <= bodyRows).toBe(true);
    for (const key of ["review-role", "add-role", "next-seat", "vendor:1", "draft-info"]) {
      expect(await ui.find({ key })).toBeDefined();
    }
    await press("draft-info");
    expect(await ui.find({ type: "Text", text: /network allowed/ })).toBeDefined();
    await press("draft-back");
    await press("toggle:1");
    expect(dockRows(await ui.drawn()) <= bodyRows).toBe(true);
    expect((await ui.find({ key: "draft-info" }))?.text).toContain("Excluded");
    expect(await ui.find({ key: "review-role" })).toBeUndefined();
    await press("include-role");
  }
  expect(s.launched.length + s.proofs + s.prompts.length).toBe(0);
  await ui.unmount();
});

test("Suggest: a successful recheck clears the failed CLI check notice", async ($, on) => {
  const { ui, s, plan, press } = await setup($, on, "suggest");
  await plan("Review this");
  s.checkFails = true;
  await press("suggest-team");
  expect(await ui.find({ type: "Text", text: /CLI check unavailable · reconnect/ })).toBeDefined();
  s.checkFails = false;
  await press("suggest-team");
  expect(await ui.find({ type: "Text", text: /CLI check unavailable/ })).toBeUndefined();
  expect(await ui.find({ key: "review-role" })).toBeDefined();
  await ui.unmount();
});

test("Suggest: an agent refused by agents.json leaves the other CLI checks usable", async ($, on) => {
  const { ui, s, plan, press } = await setup($, on, "suggest");
  await plan("Review this");
  s.refusedAgent = true;
  await press("suggest-team");
  expect(await ui.find({ type: "Text", text: /CLI check unavailable/ })).toBeDefined();
  s.configIssues = ['/home/u/.shipgang/agents.json: agent "grok" unavailable: mode: expected string'];
  await press("suggest-team");
  expect(await ui.find({ type: "Text", text: /CLI check unavailable/ })).toBeUndefined();
  expect(await ui.find({ key: "review-role" })).toBeDefined();
  await ui.unmount();
});

test("Suggest: rechecking cannot substitute Claude or open review over a pending inventory", async ($, on) => {
  const { ui, s, plan, press } = await setup($, on, "suggest");
  await plan("Review this");
  let release!: () => void, signal!: () => void;
  const started = new Promise<void>(resolve => { signal = resolve; });
  s.checkStall = () => new Promise<void>(resolve => { release = resolve; signal(); });
  const pending = press("suggest-team");
  await started;
  try {
    expect(await ui.find({ type: "Text", text: /Codex/ })).toBeDefined();
    expect(await ui.find({ type: "Text", text: /Checking CLIs/ })).toBeDefined();
    for (const key of ["review-role", "vendor:0"]) expect(await ui.find({ key })).toBeUndefined();
    await press("edit-goal");
    await ui.input({ key: "map-goal", text: "Review again", kind: "change" });
    await press("goal-done");
    expect(await ui.find({ key: "review-role" })).toBeUndefined();
  } finally { release(); await pending; }
  await press("review-role");
  expect(await ui.find({ type: "Text", text: /Reviewer · codex/ })).toBeDefined();
  expect(s.checks).toBe(2);
  expect(s.launched.length + s.mutations.length + s.prompts.length).toBe(0);
  await ui.unmount();
});

test("Suggest: compact feedback distinguishes the last vendor and retains the elevated mark", async ($, on) => {
  const { ui, s, press, plan, run } = await setup($, on);
  await plan("Review the fixture");
  await press("review-role");
  await run();
  expect(s.prompts).toHaveLength(1);
  s.mode = "acceptEdits";
  await $.command.run({ ...command, args: "suggest" });
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
  expect(await ui.find({ key: "vendor:0" })).toBeUndefined();
  expect(await ui.find({ key: "review-role" })).toBeUndefined();
  await press("draft-info");
  expect(await ui.find({ type: "Text", text: /Last · codex/ })).toBeDefined();
  await press("draft-back");
  await press("add-role");
  await press("add:Analyst");
  expect((await ui.find({ key: "draft-info" }))?.text).toContain("! Elevated");
  expect(s.launched).toHaveLength(0);
  await ui.unmount();
});

test("Suggest: an unknown host mode is not presented as standard access", async ($, on) => {
  const { ui, s, press, plan } = await setup($, on);
  s.mode = "unknown";
  await plan();
  expect(await ui.find({ type: "Text", text: /\? Worktree/ })).toBeDefined();
  expect((await ui.find({ key: "seat:1" }))?.text).not.toContain("?");
  expect(await ui.find({ type: "Text", text: /Mode unknown/ })).toBeDefined();
  await press("review-role");
  expect(await ui.find({ key: "member-start" })).toBeUndefined();
  expect(s.launched.length + s.proofs).toBe(0);
  await ui.unmount();
});

test("Sessions header keeps asks separate from Board attention in one clickable row", async ($, on) => {
  on("state.get", { key: "teamAlert" }, () => ({ value: { version: 1, value: {
    shape: "team-alert-1", value: { enabled: false, unread: 0, attention: 1 },
  } } }));
  const { s, ui, clock } = await setup($, on);
  s.rows = [{ ...row, status: "needs_input", requestKind: "permission", origin: "user", owner: "user", revision: instance + ":1",
    pending: { id: intent, kind: "permission", text: "Review fixture", choices: ["reject"] } }];
  await clock.advance(2000);
  for (const bodyColumns of [24, 39, 40, 41, 42, 43, 46, 47, 64]) {
    await ui.redraw({ ...pane.props, bodyColumns, scroll: { offset: 0, bodyRows: 17 } });
    const root = await ui.drawn();
    const header = root.type === "Box" && root.children?.[0];
    if (!header || typeof header === "string" || header.type !== "Box") throw new Error("Missing navigation");
    const { children = [], props = {} } = header;
    const cell = (n: typeof children[number]): string => typeof n === "string" ? n : n.type === "Button" ? String(n.props.label)
      : n.type === "Text" ? n.children?.join("") ?? "" : n.type === "Box" ? (n.children ?? []).map(cell).join("") : "";
    const cells = children.map(cell).join("");
    if (bodyColumns >= 39) {
      expect(cells).toMatch(/Sessions!|1 ask/);
      expect(cells).toContain("Board!");
      expect(cells).toContain("Settings");
    }
    expect(await ui.findAll({ key: "team" })).toHaveLength(1);
    expect(cells.length + 2 * Number(props.paddingX ?? 0) + (children.length - 1) * Number(props.gap ?? 0) <= bodyColumns).toBe(true);
  }
  await ui.unmount();
});

test("Two reviewed same-role seats keep their own signed briefs, aliases and launch locks", async ($, on) => {
  const { ui, press, plan, run, s } = await setup($, on);
  await plan("Review the login");
  await press("duplicate-role");
  const key = (await ui.find({ type: "Input" }))?.key;
  if (!key?.startsWith("role-brief:")) throw new Error("Missing duplicate brief");
  await ui.input({ key, text: "Check focus" });
  await press("role-output");
  await press("output:report");
  await press("review-role");
  await ui.input({ key: "member-brief", text: "Review only the focus change" });
  await run();
  expect(s.mutations[0]).toMatchObject({ agent: "codex", specialist: true, report: await fingerprint("Review only the focus change") });
  expect(s.prompts).toHaveLength(1);
  expect(await ui.find({ key: "review-role" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Review only the focus change/ })).toBeDefined();
  await press("seat:0");
  await press("review-role");
  expect((await ui.find({ key: "member-brief" }))?.props.value).not.toContain("focus change");
  await run();
  expect(s.prompts).toHaveLength(2);
  const [a, b] = s.mutations;
  if (a?.op !== "create" || b?.op !== "create") throw new Error("Missing specialists");
  expect(b.alias).not.toBe(a.alias);
  expect(b.report).toBeUndefined();
  expect(await ui.find({ key: "review-role" })).toBeUndefined();
  await ui.unmount();
});

test("Default-mode Builders need explicit access consent, reset by changing the draft", async ($, on) => {
  const { ui, press, plan, reviewAll, s } = await setup($, on);
  await plan();
  await press("review-role");
  await reviewAll();
  expect(await ui.find({ key: "member-confirm" })).toBeUndefined();
  await press("risk-review");
  expect((await ui.find({ key: "member-confirm" }))?.text).toContain("#3");
  await press("risk-back");
  await press("member-edit");
  await ui.input({ key: "member-brief", text: "Small change only" });
  await press("offer-back");
  await press("edit-goal");
  await ui.input({ key: "map-goal", text: "New goal" });
  await press("goal-done");
  await press("review-role");
  expect((await ui.find({ key: "member-brief" }))?.props.value).toBe("Small change only\n\nGoal: New goal");
  await reviewAll();
  expect(await ui.find({ key: "member-confirm" })).toBeUndefined();
  expect(s.launched).toHaveLength(0);
  await ui.unmount();
});
