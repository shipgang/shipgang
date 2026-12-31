import { openBoard } from "./board-entry";
import { expect, mock, test, type Engine } from "claude-code/testing";
import { dockRows, paneAt } from "./dock-rows";
import { beginTeamPermission, leavePermission, teamPermissionFrame, teamStep, teamVisible } from "../hooks/permission-state";
import { fingerprint } from "../hooks/outbox";
import type { On } from "claude-code";
import type { TeamControl, TeamQuery, TeamRun, TeamSnapshot, TeamSummary, TeamTask, TeamWorker } from "../types";

const pane = paneAt(36, 5, "inline");
const instance = "11111111-1111-4111-8111-111111111111";
const promptId = "22222222-2222-4222-8222-222222222222";
const requestId = "33333333-3333-4333-8333-333333333333";
const offer = "44444444-4444-4444-8444-444444444444";
const started = "55555555-5555-4555-8555-555555555555";
const ref = { board: "demo", epoch: 2, revision: 7 };
const target = { ...ref, id: 4, instance, promptId };
const profile = { agent: "fixture", instance, sandbox: "read-only", model: "fixture-model" };
const policy = "Ask before access";
const deadline = 30_000;
const run: TeamRun = { ...profile, policy, epoch: ref.epoch, generation: 2, attempt: 1, promptId, deadline, id: 4, transcript: "/log path" };
const reply = (data: unknown) => ({ value: { isError: false, content: [{ type: "text", text: JSON.stringify(data) }] } });

async function setup($: Engine, on: On) {
  const clock = mock.clock(on);
  const current: TeamSummary = { ...ref, cwd: "/My  Repo", mode: "owner", latest: 9, unread: 0, workerCount: 1, presence: 1 };
  const task: TeamTask = { id: 4, state: "ready", generation: 2, attempt: 0, title: "Test", owner: "fixture", priority: 0,
    revision: 6, brief: "Run tests\n  in order", criteria: "All pass", reason: "", evidence: "", missing: [], depends: [] };
  const worker: TeamWorker = { ...profile, state: "idle" };
  const state = { pool: undefined as TeamSnapshot["pool"], controls: [] as TeamControl[], run: undefined as TeamSnapshot["run"], proposal: undefined as TeamSnapshot["proposal"], lost: false, refuse: false, delay: false, shown: true };
  function active(pending?: TeamWorker["pending"]) {
    state.run = { ...run };
    current.attention = pending ? 1 : undefined;
    Object.assign(task, { state: "running", assignee: instance, attempt: 1 });
    Object.assign(worker, { state: pending ? "needs_input" : "running", task: 4, promptId, deadline, pending });
  }
  on("ui.toast", () => ({ value: undefined }));
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: state.shown ? [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] : [] }));
  let proof = "";
  on("process.run", async (_, e) => {
    proof = String(e.init?.stdin);
    if (state.delay) await clock.sleep(2000);
    return { value: { exitCode: 0, stdout: instance, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } };
  });
  on("mcp.call", (_, e) => {
    if (e.tool === "agent_list") return { value: { isError: false, content: [], structuredContent: { panelProtocol: "intent-v1", sessions: [] } } };
    if (e.tool === "team_status") return reply({ ...current, enabled: true });
    if (e.tool === "team_view") {
      const { tab, id } = e.args as TeamQuery;
      const detail = tab === "board" && id === task.id;
      const data: TeamSnapshot = { current, tasks: tab === "board" ? [task] : [], events: [], watches: [], dependents: [], impact: [], more: false, next: 1 };
      if (detail) { data.run = state.run; data.proposal = state.proposal; }
      if (detail || tab === "workers" || tab === "inbox") data.pool = { rows: current.workerCount ?
        [detail ? worker : { ...worker, pending: undefined, offer: undefined }] : [] };
      if ((tab === "workers" || detail) && state.pool) data.pool = state.pool;
      return reply(data);
    }
    expect(e.tool).toBe("team_control");
    expect(e.args.intent).toBe(instance);
    expect(proof).toBe(JSON.stringify({ payload: "team-v1:" + e.args.payload }));
    const action: TeamControl = JSON.parse(String(e.args.payload));
    state.controls.push(action);
    if (action.op === "apply" && action.action.op === "assign" && !state.refuse) {
      task.assignee = action.action.instance ?? undefined;
      worker.offer = task.assignee ? offer : undefined;
      worker.policy = task.assignee ? policy : undefined;
      for (const w of state.pool?.rows ?? []) Object.assign(w, { offer: w.instance === task.assignee ? offer : undefined, policy: w.policy ?? policy });
    }
    const fresh = state.pool?.rows.some(w => w.instance === started) ? "77777777-7777-4777-8777-777777777777" : started;
    if (action.op === "start_worker" && !state.lost && state.pool) {
      state.pool.rows.push({ agent: action.agent, instance: fresh, state: "starting", policy: state.pool.catalog?.find(c => c.agent === action.agent)?.policy });
      current.workerCount = state.pool.rows.length;
    }
    return reply(state.lost || state.refuse ? {} : action.op === "reconcile" ? { ok: true, stored: false } : action.op === "start_worker" ? { ok: true, instance: fresh } : { ok: true });
  });
  await $.command.run({ command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  const ui = await $.ui.mount(pane);
  await openBoard(ui);
  const click = (key: string) => ui.press({ key: "team-" + key });
  const find = (key: string) => ui.find({ key: "team-" + key });
  const type = (key: string, text: string) => ui.input({ key: "team-" + key, text, kind: "change" });
  return { ui, click, find, type, active, clock, task, worker, state, current };
}

test("an owner label cannot run a task; explicit assignment, unassignment and reviewed dispatch are separate gestures", async ($, on) => {
  const { ui, click, find, state } = await setup($, on);
  await click("task:4");
  expect(await find("run")).toBeUndefined();
  await click("assign:" + instance);
  await click("unassign");
  await click("assign:" + instance);
  expect(state.controls.map(c => c.op === "apply" && c.action)).toEqual([instance, null, instance].map(instance => ({ op: "assign", id: 4, instance })));
  await click("run");
  expect((await ui.find({ type: "Text", text: /Team task #4/ }))?.text).toContain('workspace "/My  Repo"');
  expect((await ui.find({ type: "Text", text: /Team task #4/ }))?.text).toContain("Brief\nRun tests\n  in order\n\nAcceptance criteria\nAll pass");
  for (const text of [/My\\u0020\\u0020Repo/, /fixture-model/, /read-only/, /Ask before access/, /30 minute/, /network/, /costs/, /Reuses session context/]) {
    expect(await ui.find({ type: "Text", text })).toBeDefined();
  }
  expect((await find("confirm-run"))?.props.hotkey).toBeUndefined();
  expect(state.controls).toHaveLength(3);
  const promptHash = await fingerprint((await ui.find({ type: "Text", text: /Team task #4/ }))!.text!);
  await click("confirm-run");
  expect(state.controls[3]).toEqual({ op: "dispatch", ...ref, id: 4, instance, offer, promptHash, generation: 2, taskRevision: 6 });
  expect(await find("confirm-run")).toBeUndefined();
  await ui.unmount();
});

for (const refuse of [false, true]) test("Run with an idle worker's agent assigns the task and stops at the run review · unconfirmed " + refuse, async ($, on) => {
  const { ui, click, find, state } = await setup($, on);
  state.refuse = refuse;
  await click("task:4");
  await click("run-with:fixture");
  expect(state.controls.map(c => c.op === "apply" && c.action)).toEqual([{ op: "assign", id: 4, instance }]);
  if (refuse) return expect(await find("confirm-run")).toBeUndefined();
  expect(await find("confirm-run")).toBeDefined();
  expect(await ui.find({ type: "Text", text: /Elevated access/ })).toBeUndefined();
  await click("discard");
  expect(await find("run-with:fixture")).toBeUndefined();
  expect(await find("run")).toBeDefined();
  expect(state.controls).toHaveLength(1);
});

for (const outcome of ["idle", "failed", "failed, then an idle worker", "lost"] as const) test("Run with a new worker · " + outcome, async ($, on) => {
  const { ui, click, find, state, clock, current, task } = await setup($, on);
  const other = "66666666-6666-4666-8666-666666666666";
  current.workerCount = 1;
  const [permission, policy] = outcome === "idle" ? ["always-approve", "Always approve · tools can run without asking"] : ["auto", "Auto-review"];
  state.pool = { rows: [{ agent: "fixture", instance: other, state: "idle" }], launch: instance, catalog: [
    { agent: "grok", policy, permission, sandbox: "workspace", sandboxes: ["workspace", "read-only"] },
    { agent: "agy", policy: "Default · CLI rules, no ShipGang sandbox", permission: "default", sandboxes: [] }] };
  state.lost = outcome === "lost";
  // With another worker assigned and ready, its Review run and Unassign wait out the start too.
  if (outcome === "idle") {
    task.assignee = other;
    Object.assign(state.pool.rows[0]!, { offer, policy });
  }
  await click("task:4");
  for (const key of outcome === "idle" ? ["run", "unassign"] : ["assign:" + other]) expect(await find(key)).toBeDefined();
  await click("run-with:grok");
  expect(state.controls).toEqual([{ op: "start_worker", ...ref, agent: "grok", launch: instance, permission, sandbox: "workspace" }]);
  if (outcome === "lost") {
    // The unknown outcome is the board's own notice; nothing holds the page, so a second press can start again.
    expect(await ui.find({ type: "Text", text: /Outcome unknown · refresh and check the board/ })).toBeDefined();
    state.lost = false;
    await click("run-with:grok");
    expect(state.controls[1]).toEqual(state.controls[0]);
    expect(await ui.find({ type: "Text", text: /Starting grok for #4/ })).toBeDefined();
    return;
  }
  expect(await ui.find({ type: "Text", text: /Starting grok for #4/ })).toBeDefined();
  for (const key of ["run-with:grok", "run-with:agy", "assign:" + other, "run", "unassign"]) expect(await find(key)).toBeUndefined();
  if (outcome === "idle") await click("edit");
  const row = state.pool.rows.find(w => w.instance === started)!;
  Object.assign(row, outcome === "idle" ? { state: "idle" } : { state: "failed", reason: "Check login" });
  current.presence = 2;
  await clock.advance(5000);
  if (outcome === "idle") {
    expect(await find("title")).toBeDefined();
    expect(state.controls).toHaveLength(1);
    await click("discard");
    expect(state.controls.slice(1).map(c => c.op === "apply" && c.action)).toEqual([{ op: "assign", id: 4, instance: started }]);
    expect(await find("confirm-run")).toBeDefined();
    expect(await ui.find({ type: "Text", text: "▲ Elevated access" })).toBeDefined();
    expect(state.controls).toHaveLength(2);
    return;
  }
  expect(await ui.find({ type: "Text", text: /grok worker did not start · Check login/ })).toBeDefined();
  expect(await find("run-with-workers")).toBeDefined();
  if (outcome !== "failed") {
    await click("run-with:fixture");
    expect(state.controls.slice(1).map(c => c.op === "apply" && c.action)).toEqual([{ op: "assign", id: 4, instance: other }]);
    expect(await find("confirm-run")).toBeDefined();
    return;
  }
  await click("run-with:agy");
  expect(state.controls[1]).toEqual({ op: "start_worker", ...ref, agent: "agy", launch: instance, permission: "default" });
  expect(await ui.find({ type: "Text", text: /Starting agy for #4/ })).toBeDefined();
});

test("the reviewed prompt binds tools and worker evidence stays visible during acceptance", async ($, on) => {
  const { ui, click, state, worker, task } = await setup($, on);
  worker.mcp = "pending";
  await click("task:4");
  await click("assign:" + instance);
  await click("run");
  const prompt = (await ui.find({ type: "Text", text: /Team task #4/ }))!.text!;
  expect(prompt).toContain("Team MCP promptId: " + offer);
  expect(prompt).toContain("worker_probe");
  await click("confirm-run");
  expect(state.controls[1]).toMatchObject({ op: "dispatch", offer, promptHash: await fingerprint(prompt) });
  worker.offer = undefined;
  Object.assign(task, { state: "in_review", attempt: 1, evidence: "Team attempt 1", submittedBy: "team" });
  state.run = { ...run, mcp: true, result: { text: "", stop: "end_turn", truncated: false } };
  state.proposal = { evidence: "Fixture proof" };
  await click("refresh");
  await click("accept");
  expect(await ui.find({ type: "Text", text: /Worker evidence · Fixture proof/ })).toBeDefined();
  await ui.unmount();
});

test("changed offers invalidate consent; an unknown run receipt closes review and never replays", async ($, on) => {
  const { ui, click, find, state, worker, current, clock } = await setup($, on);
  await click("task:4");
  await click("assign:" + instance);
  await click("run");
  worker.offer = promptId;
  current.presence!++;
  await clock.advance(5000);
  expect(await find("confirm-run")).toBeUndefined();
  await click("discard");
  await click("run");
  state.lost = true;
  await click("confirm-run");
  await click("refresh");
  expect(await ui.find({ type: "Text", text: /Outcome unknown/ })).toBeDefined();
  expect(await find("confirm-run")).toBeUndefined();
  expect(state.controls).toHaveLength(2);
  await ui.unmount();
});

test("lost unrelated write preserves receipt and draft while a live worker can still be answered and stopped", async ($, on) => {
  const { ui, click, type, active, state, current, clock, find } = await setup($, on);
  active({ kind: "question", singleQuestion: true, text: "Colour?", id: requestId });
  await click("tab:inbox");
  await click("message");
  await type("text", "Hold this draft");
  state.lost = true;
  await click("confirm-message");
  await click("receipt");
  await ui.press({ key: "agents" });
  await openBoard(ui);
  await click("visit-runs");
  await click("worker-task:" + instance);
  await click("answer");
  await type("text", "blue");
  current.revision++;
  await clock.advance(5000);
  expect((await find("text"))?.props.value).toBe("blue");
  state.lost = false;
  await click("confirm-answer");
  expect(state.controls.at(-1)).toEqual({ op: "reply_run", ...target, revision: current.revision, requestId, answer: "blue" });
  await click("stop");
  await click("confirm-stop");
  expect(state.controls.at(-1)).toEqual({ op: "stop_run", ...target, revision: current.revision });
  await click("resume-receipt");
  expect(await find("confirm-message")).toBeUndefined();
  await click("receipt");
  expect(state.controls.at(-1)).toEqual(state.controls[1]);
  expect((await find("text"))?.props.value).toBe("Hold this draft");
  expect(state.controls.filter(c => c.op === "apply")).toHaveLength(1);
  await ui.unmount();
});

test("attention alone wakes the band and opens Inbox without leaking or answering the worker question", async ($, on) => {
  const { ui, state, active, clock } = await setup($, on);
  active({ kind: "question", singleQuestion: true, text: "private question", id: requestId });
  state.shown = false;
  await ui.unmount();
  await clock.advance(5000);
  const band = await $.ui.mount({ plugin: "shipgang", component: "AbovePrompt", surface: "terminal",
    props: { isWorking: false, hasSurvey: false, isCollapsed: false, maxRows: 5, bodyColumns: 80, scroll: { offset: 0, bodyRows: 5 }, view: {} } });
  expect((await band.find({ key: "team-inbox" }))?.text).toContain("1 need attention");
  await band.press({ key: "team-inbox" });
  await band.unmount();
  const inbox = await $.ui.mount(pane);
  expect(await inbox.find({ type: "Text", text: /private question/ })).toBeUndefined();
  expect((await inbox.find({ key: "team-attention:" + instance }))?.text).toContain("Needs input");
  expect(await inbox.find({ type: "Text", text: /Mail & alerts/ })).toBeDefined();
  expect(await inbox.find({ key: "team-allow" })).toBeUndefined();
  await inbox.press({ key: "team-attention:" + instance });
  await inbox.press({ key: "team-answer" });
  await inbox.input({ key: "team-text", text: "Keep  spacing", kind: "submit" });
  expect(state.controls).toHaveLength(0);
  await inbox.press({ key: "team-confirm-answer" });
  expect(state.controls).toEqual([{ ...target, op: "reply_run", requestId, answer: "Keep  spacing" }]);
  await inbox.unmount();
});

test("unsupported and legacy clipped questions leave Stop but never offer a broadcast answer", async ($, on) => {
  const { ui, click, active, worker, find, state } = await setup($, on);
  active({ kind: "question", text: "First? … [truncated]", id: requestId });
  await click("task:4");
  expect(await find("answer")).toBeUndefined();
  expect(await find("stop")).toBeDefined();
  worker.pending = undefined;
  await click("refresh");
  expect(await find("answer")).toBeUndefined();
  expect(await find("stop")).toBeDefined();
  expect(state.controls).toHaveLength(0);
  await ui.unmount();
});

test("a replacement question cannot inherit a draft and the exact deadline expires even during intent proof", async ($, on) => {
  const { ui, click, type, state, clock, active, find, current, worker } = await setup($, on);
  active({ kind: "question", singleQuestion: true, text: "First?", id: requestId });
  await click("task:4");
  await click("answer");
  await type("text", "Draft");
  worker.pending = { kind: "question", singleQuestion: true, text: "Second?", id: offer };
  current.presence!++;
  await clock.advance(5000);
  expect(await find("confirm-answer")).toBeUndefined();
  await click("discard");
  await click("answer");
  expect((await find("text"))?.props.value).toBe("");
  await type("text", "Answer");
  await clock.set(deadline - 1000);
  state.delay = true;
  const reply = click("confirm-answer");
  await clock.settle();
  await clock.advance(2000);
  await reply;
  expect(state.controls).toHaveLength(0);
  expect(await find("confirm-answer")).toBeUndefined();
  await click("discard");
  expect(await find("answer")).toBeUndefined();
  expect(await find("stop")).toBeDefined();
  await ui.unmount();
});

test("Team permissions require all pages of the exact request; resize and changed content invalidate progress", async ($, on) => {
  const focus: string[] = [];
  on("ui.focus", { plugin: "*" }, (_, e) => { if (e.element) focus.push(e.element); return {}; });
  const { ui, click, find, state, active, worker, current, clock } = await setup($, on);
  const text = "run " + "界e\u0301".repeat(70) + " end";
  active({ kind: "permission", text, id: requestId, choices: ["allow", "reject"] });
  await click("task:4");
  expect(await find("deny")).toBeDefined();
  expect(await find("allow")).toBeUndefined();
  await click("answer");
  expect(await ui.find({ type: "Text", text: "sandbox read-only ·" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: '"/My\\u0020\\u0020Repo"' })).toBeDefined();
  await click("next-request");
  expect(focus).toEqual(["team-discard", "team-discard"]);
  await ui.redraw({ ...pane.props, bodyColumns: 30 });
  expect(await find("allow")).toBeUndefined();
  await click("discard");
  await click("answer");
  const pages: string[] = [];
  for (let i = 0; i < 20; i++) {
    const body = await find("permission");
    expect(body).toBeDefined();
    pages.push(body!.text.replaceAll("\n", ""));
    expect(await find("deny")).toBeDefined();
    if (!await find("next-request")) break;
    expect(await find("allow")).toBeUndefined();
    await click("next-request");
  }
  expect(pages.join("")).toBe(text + 'Folder"/My\\u0020\\u0020Repo"');
  expect(await find("allow")).toBeDefined();
  worker.pending!.text = "Changed command";
  await ui.redraw({ ...pane.props, bodyColumns: 48 });
  current.presence!++;
  await clock.advance(5000);
  expect(await find("allow")).toBeUndefined();
  await click("discard");
  await click("answer");
  expect((await find("allow"))?.props.hotkey).toBeUndefined();
  await clock.advance(450);
  await click("allow");
  expect(state.controls).toEqual([{ ...target, op: "reply_run", requestId, answer: "allow" }]);
  await ui.unmount();
});

test("one-time rejection is immediately available; no review can invent Allow or cross prompt boundaries", async ($, on) => {
  const { ui, click, find, state, active, worker } = await setup($, on);
  active({ kind: "permission", text: "[truncated · approval disabled]", id: requestId, choices: ["reject"] });
  await click("task:4");
  await click("deny");
  expect(state.controls).toEqual([{ ...target, op: "reply_run", requestId, answer: "reject" }]);
  await click("answer");
  expect(await find("allow")).toBeUndefined();
  await click("discard");
  worker.promptId = offer;
  await click("refresh");
  expect(await find("deny")).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Team unavailable/ })).toBeDefined();
  await ui.unmount();
});

test("Workers links to the exact attempt; stop is explicit and quarantine requires close before recovery", async ($, on) => {
  const { ui, click, find, state, task, active, worker, current, type } = await setup($, on);
  active();
  await click("tab:workers");
  expect(await find("worker-close:" + instance)).toBeUndefined();
  await click("worker-task:" + instance);
  await click("stop");
  expect(state.controls).toHaveLength(0);
  await click("confirm-stop");
  expect(state.controls).toEqual([{ op: "stop_run", ...target }]);
  current.remaining = 0;
  task.state = "unknown";
  worker.state = "quarantined";
  worker.reason = "Check storage before closing";
  state.run!.result = { text: "Partial result", stop: "error", truncated: true, usage: { tokens: 123 }, error: "Connection lost" };
  await click("refresh");
  expect(await ui.find({ type: "Text", text: /123/ })).toBeUndefined();
  await click("run-details");
  for (const text of [/Partial result/, /error · truncated/, /123/, /Connection lost/, /Check storage/, /log path/]) {
    expect(await ui.find({ type: "Text", text })).toBeDefined();
  }
  expect(await find("resolve")).toBeUndefined();
  await click("close-first");
  await click("worker-close:" + instance);
  current.workerCount = 0;
  await click("worker-confirm");
  await click("tab:board");
  await click("task:4");
  await click("resolve");
  expect(await ui.find({ type: "Text", text: /Partial result/ })).toBeDefined();
  await type("reason", "a\nb");
  expect(await find("confirm-resolve")).toBeUndefined();
  await type("reason", "No processes remain");
  expect((await find("confirm-resolve"))?.text).toContain("mark failed");
  await type("text", "Verified changes");
  expect((await find("confirm-resolve"))?.text).toContain("I verified it stopped");
  await click("confirm-resolve");
  expect(state.controls[2]).toEqual({ ...target, op: "resolve_run", reason: "No processes remain", stopped: true, evidence: "Verified changes" });
  await ui.unmount();
});

test("Team results and truncation remain visible during both user review decisions", async ($, on) => {
  const { ui, click, state, task } = await setup($, on);
  Object.assign(task, { state: "in_review", assignee: instance, attempt: 1, evidence: "Team attempt 1 · see result", submittedBy: "team" });
  state.run = { ...run, result: { text: "Reviewed output\n  tests passed", truncated: true, stop: "end_turn" } };
  await ui.redraw({ ...pane.props, bodyColumns: 48, placement: "dock", scroll: { offset: 0, bodyRows: 24 } });
  await click("task:4");
  for (const key of ["", "reject"]) {
    if (key) await click(key);
    expect((await ui.find({ type: "Text", text: /Reviewed output/ }))?.text).toBe("Reviewed output\n  tests passed");
    expect(await ui.find({ type: "Text", text: /truncated/ })).toBeDefined();
    expect(await ui.find({ type: "Text", text: /log path/ })).toBeDefined();
    expect(await ui.find({ type: "Text", text: /fixture-model/ })).toBeUndefined();
    if (key) await click("discard");
  }
  expect(state.controls).toHaveLength(0);
  await ui.unmount();
});

test("dispatch reserves three events; even a full journal permits the exact prior owner's unknown run to be marked failed", async ($, on) => {
  const { ui, click, find, state, task, current, type } = await setup($, on);
  current.remaining = 2;
  await click("task:4");
  await click("assign:" + instance);
  expect(await find("run")).toBeUndefined();
  current.remaining = 3;
  await click("refresh");
  expect(await find("run")).toBeDefined();
  current.remaining = 0;
  current.workerCount = 0;
  task.state = "unknown";
  task.attempt = 1;
  state.run = { ...run, epoch: 1 };
  await click("refresh");
  await click("resolve");
  await type("reason", "Confirmed termination");
  await type("text", "z".repeat(4097));
  expect(await find("confirm-resolve")).toBeUndefined();
  await type("text", "");
  await click("confirm-resolve");
  expect(state.controls[1]).toEqual({ ...target, op: "resolve_run", stopped: true, reason: "Confirmed termination" });
  await ui.unmount();
});

test("loss of Team tools expires review; only a new plain prompt can be dispatched", async ($, on) => {
  const { ui, click, worker, state, find, current, clock } = await setup($, on);
  worker.mcp = "pending";
  await click("task:4");
  await click("assign:" + instance);
  await click("run");
  expect(await ui.find({ type: "Text", text: /unverified until probe/ })).toBeDefined();
  worker.mcp = "unsupported";
  worker.offer = promptId;
  current.presence!++;
  await clock.advance(5000);
  expect(await find("confirm-run")).toBeUndefined();
  await click("discard");
  expect(await ui.find({ type: "Text", text: /Tools unavailable · plain runs only/ })).toBeDefined();
  await click("run");
  expect(await ui.find({ type: "Text", text: /No worker mail, claims or proposals/ })).toBeDefined();
  const prompt = (await ui.find({ type: "Text", text: /Team task #4/ }))!.text!;
  expect(prompt).not.toContain("worker_probe");
  expect(prompt).not.toContain(promptId);
  expect(state.controls).toHaveLength(1);
  await click("confirm-run");
  expect(state.controls[1]).toMatchObject({ op: "dispatch", offer: promptId, promptHash: await fingerprint(prompt) });
  await ui.unmount();
});

for (const reject of [true, false]) test("Team permission at 24 columns keeps Next off every action · reject " + reject, async ($, on) => {
  const { ui, click, state, active, find, clock } = await setup($, on);
  active({ kind: "permission", text: "Read ".repeat(20), id: requestId, choices: reject ? ["allow", "reject"] : ["allow"] });
  const bodyRows = reject ? 5 : 6;
  await ui.redraw({ ...pane.props, bodyColumns: 24, placement: reject ? "inline" : "dock", scroll: { offset: 0, bodyRows } });
  await click("task:4");
  await click("answer");
  for (;;) {
    expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(bodyRows);
    const nav = (await find("permission-nav"))!;
    expect(nav.text.startsWith("Reject")).toBe(reject);
    expect(nav.text).not.toContain("Allow");
    if (!await find("next-request")) break;
    expect(await find("allow")).toBeUndefined();
    const controls = (await ui.findAll({ type: "Button" })).filter(b => b.key !== "team-discard" && b.key?.startsWith("team-"));
    expect(controls.map(b => b.text).join(" ").length).toBeLessThan(24 - "Allow once".length);
    await click("next-request");
  }
  await clock.advance(449);
  await click("allow");
  expect(state.controls).toHaveLength(0);
  await clock.advance(1);
  await click("allow");
  expect(state.controls).toEqual([{ ...target, op: "reply_run", requestId, answer: "allow" }]);
  await ui.unmount();
});

test("Team approval cannot revive after a resize round trip or leaving the tab", async ($, on) => {
  const { ui, click, state, active, find, clock } = await setup($, on);
  active({ kind: "permission", text: "Read?", id: requestId, choices: ["allow", "reject"] });
  const small = { ...pane.props, bodyColumns: 48 };
  await ui.redraw(small);
  await click("task:4");
  await click("answer");
  expect(await find("allow")).toBeDefined();
  await ui.redraw({ ...small, bodyColumns: 54 });
  await ui.redraw(small);
  await clock.advance(500);
  expect(await find("allow")).toBeUndefined();
  await click("discard");
  await click("answer");
  await ui.press({ key: "agents" });
  await openBoard(ui);
  expect(await find("allow")).toBeUndefined();
  expect(state.controls).toHaveLength(0);
  await click("discard");
  await click("answer");
  await click("deny");
  expect(state.controls).toEqual([{ ...target, op: "reply_run", requestId, answer: "reject" }]);
  await ui.unmount();
});

test("Team permission authority expires and cannot be restored from a saved page or token", () => {
  const token = beginTeamPermission("request");
  const first = teamPermissionFrame(token, "request", 10)!;
  expect(teamStep(first, 1)).toBe(true);
  const last = teamPermissionFrame(token, "request", 20)!;
  expect(teamVisible(first, 500)).toBe(false);
  expect(teamStep(last, 0)).toBe(true);
  expect(teamStep(teamPermissionFrame(token, "request", 510)!, 1)).toBe(true);
  expect(teamVisible(last, 1000)).toBe(false);
  const latest = teamPermissionFrame(token, "request", 1000)!;
  expect(teamVisible(latest, 300010)).toBe(false);
  expect(teamPermissionFrame(token, "request", 300010)).toBeUndefined();
  const fresh = beginTeamPermission("request");
  leavePermission();
  expect(teamPermissionFrame(fresh, "request", 300020)).toBeUndefined();
});

test("Workers · a server with other access labels keeps the pool and starts only with its current access", async ($, on) => {
  const { ui, state, click, current } = await setup($, on);
  current.workerCount = 0;
  state.pool = { rows: [], launch: instance, catalog: [{ agent: "grok", policy: "Auto-review · older wording",
    permission: "auto", sandbox: "workspace", sandboxes: ["workspace", "read-only", "strict", "off"] }] };
  await click("tab:workers");
  await click("worker-start:grok");
  expect(await ui.find({ type: "Text", text: /older wording/ })).toBeDefined();
  expect(await ui.find({ key: "permission:grok:always-approve" })).toBeUndefined();
  await click("worker-confirm");
  expect(state.controls).toEqual([{ op: "start_worker", ...ref, agent: "grok", launch: instance, permission: "auto", sandbox: "workspace" }]);
  await ui.unmount();
});

test("Workers · Grok inherits saved permission and signs a one-worker override", async ($, on) => {
  let form: string | undefined;
  on("state.set", { key: "team" }, (_, e, next) => {
    form = (e.value as { value?: { workerChoice?: { formId?: string } } }).value?.workerChoice?.formId;
    return next(e);
  });
  const { ui, state, click, current } = await setup($, on);
  current.workerCount = 0;
  state.pool = { rows: [], launch: instance, catalog: [{ agent: "grok", policy: "Auto-review · Grok checks actions and may ask",
    permission: "auto", sandbox: "workspace", sandboxes: ["workspace", "read-only", "strict", "off"] }] };
  await click("tab:workers");
  await click("worker-start:grok");
  expect(await ui.find({ type: "Text", text: /● workspace/ })).toBeDefined();
  expect(form).toBeDefined();
  const original = form;
  await click("worker-mcp");
  await click("worker-mcp");
  expect(form === original).toBe(false);
  expect(await ui.find({ type: "Text", text: /● workspace/ })).toBeDefined();
  await ui.press({ key: "permission:grok:always-approve" });
  await ui.press({ key: "sandbox:grok:off" });
  const elevated = form;
  await ui.press({ key: "sandbox:grok:read-only" });
  await ui.press({ key: "sandbox:grok:off" });
  expect(form === elevated).toBe(false);
  expect(state.controls).toHaveLength(0);
  await ui.press({ key: "sandbox:grok:strict" });
  await click("worker-mcp");
  expect(state.controls).toHaveLength(0);
  await click("worker-confirm");
  expect(state.controls).toEqual([{ op: "start_worker", ...ref, agent: "grok", launch: instance, permission: "always-approve", sandbox: "strict", mcp: true }]);
  await ui.unmount();
});
