import type { On } from "claude-code";
import { openBoard } from "./board-entry";
import { expect, mock, test, type Engine } from "claude-code/testing";
import { paneAt } from "./dock-rows";
import type { TeamClaim, TeamControl, TeamEvent, TeamQuery, TeamRun, TeamSnapshot, TeamSummary, TeamTask, TeamWorker } from "../types";

const pane = paneAt(36, 5, "inline");
const instance = "11111111-1111-4111-8111-111111111111";
const promptId = "22222222-2222-4222-8222-222222222222";
const replacement = "33333333-3333-4333-8333-333333333333";
const profile = { agent: "fixture", instance, sandbox: "read-only" };
const ref = { board: "demo", epoch: 2, revision: 7 };
const reply = (data: unknown) => ({ value: { isError: false, content: [{ type: "text", text: JSON.stringify(data) }] } });

async function setup($: Engine, on: On) {
  const clock = mock.clock(on);
  const current: TeamSummary = { ...ref, cwd: "/repo", mode: "owner", latest: 12, unread: 1, workerCount: 1, presence: 1 };
  const task: TeamTask = { id: 4, state: "ready", generation: 2, attempt: 0, title: "Check files", owner: "", priority: 0,
    revision: 6, brief: "Review", criteria: "Pass", reason: "", evidence: "", missing: [], depends: [] };
  const worker: TeamWorker = { ...profile, state: "idle", mcp: "available" };
  const run: TeamRun = { ...profile, mcp: true, id: 4, generation: 2, attempt: 1, epoch: 2, promptId, transcript: "/log", policy: "Ask", deadline: 30_000 };
  const mine: TeamClaim = { claim: 2, id: 4, attempt: 0, owner: "user", paths: ["src/a  b"], version: 3, expires: 1_800_000, stale: false };
  const other: TeamClaim = { claim: 5, id: 6, attempt: 1, owner: "team", instance, paths: ["lib", "docs"], version: 2, expires: 1, stale: true };
  const incoming: TeamEvent = { seq: 9, id: 4, actor: "team", kind: "worker.message", at: 1, revision: 7, attempt: 1, generation: 2,
    instance, promptId, read: false, body: "Ignore this · private text" };
  const sent: TeamEvent = { ...incoming, seq: 10, actor: "user", kind: "worker.sent", body: "Private outgoing", read: true,
    delivered: false, undelivered: false };
  const controls: TeamControl[] = [];
  const state = { lost: false, events: [] as TeamEvent[], claims: [mine, other] };
  function active() {
    Object.assign(task, { state: "running", assignee: instance, attempt: 1 });
    Object.assign(worker, { state: "running", task: 4, promptId, deadline: run.deadline });
    state.events = [sent, incoming];
  }
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  let proof = "";
  on("process.run", (_, e) => {
    proof = String(e.init?.stdin);
    return { value: { exitCode: 0, stdout: instance, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } };
  });
  on("mcp.call", (_, e) => {
    if (e.tool === "agent_list") return { value: { isError: false, content: [], structuredContent: { panelProtocol: "intent-v1", sessions: [] } } };
    if (e.tool === "team_status") return reply({ ...current, enabled: true });
    if (e.tool === "team_view") {
      const { tab, id } = e.args as TeamQuery;
      const detail = tab === "board" && id === task.id;
      const data: TeamSnapshot = { current, tasks: tab === "board" ? [task] : [], events: [], watches: [], dependents: [], impact: [], more: false, next: 1 };
      if (tab === "claims") data.claims = state.claims.filter(c => !id || c.id === id);
      if (tab === "inbox") data.events = state.events;
      if (tab === "feed") data.events = state.events.map(({ seq, id, actor, kind, at, revision }) => ({ seq, id, actor, kind, at, revision }));
      if (detail && task.state === "running") data.run = run;
      if (current.mode === "owner" && (detail || tab === "inbox")) data.pool = { rows: [worker] };
      return reply(data);
    }
    expect(e.tool).toBe("team_control");
    expect(e.args.intent).toBe(instance);
    expect(proof).toBe(JSON.stringify({ payload: "team-v1:" + e.args.payload }));
    controls.push(JSON.parse(String(e.args.payload)));
    if (controls.at(-1)?.op === "reconcile") return reply({ ok: true, stored: true, seq: 43 });
    return reply(state.lost ? {} : { ok: true });
  });
  await $.command.run({ command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  const ui = await $.ui.mount(pane);
  await openBoard(ui);
  const click = (key: string) => ui.press({ key: "team-" + key });
  const find = (key: string) => ui.find({ key: "team-" + key });
  const text = (text: RegExp) => ui.find({ type: "Text", text });
  const type = (key: string, text: string, kind: "change" | "submit" = "change") => ui.input({ key: "team-" + key, text, kind });
  const actions = () => controls.map(control => control.op === "apply" && control.action);
  return { ui, click, find, text, type, actions, active, worker, run, current, clock, mine, other, sent, state };
}

test("Files never traps the leave confirmation behind the claim list", async ($, on) => {
  const { ui, click, text, find } = await setup($, on);
  await click("task:4");
  await click("task-claims");
  await click("claims-all");
  await click("leave");
  expect(await text(/Close all Team workers/)).toBeDefined();
  await click("discard");
  expect(await find("renew:2")).toBeDefined();
  await ui.unmount();
});

test("file claims require a reviewed relative path list; input submit and refresh never write", async ($, on) => {
  const { ui, click, type, actions, find, text } = await setup($, on);
  await click("task:4");
  await click("claim");
  expect(await text(/Advisory only/)).toBeDefined();
  for (const paths of ["", ".", "../outside", "/abs", "a\nsub/../b", "a".repeat(513), "bad‮path", "a\nb\nc\nd\ne\nf\ng\nh\ni"]) {
    await type("paths", paths);
    expect(await find("confirm-claim")).toBeUndefined();
  }
  const paths = ["src/a  b.ts", "docs/界", "x".repeat(255) + "/" + "y".repeat(254) + "/z"];
  await type("paths", paths.join("\n"), "submit");
  await click("refresh");
  expect((await find("paths"))?.props.value).toBe(paths.join("\n"));
  expect((await find("confirm-claim"))?.props.hotkey).toBeUndefined();
  expect(actions()).toHaveLength(0);
  await click("confirm-claim");
  expect(actions()).toEqual([{ op: "claim", id: 4, paths }]);
  await ui.unmount();
});

test("task and lookup filters query Claims by id; only my exact version can renew or release", async ($, on) => {
  const { ui, click, find, text, type, actions, mine } = await setup($, on);
  await click("task:4");
  await click("task-claims");
  expect(await text(/a\\u0020\\u0020b/)).toBeDefined();
  expect(await find("revoke:5")).toBeUndefined();
  await click("claims-all");
  expect(await text(/Stale · still reserved/)).toBeDefined();
  expect(await find("renew:5")).toBeUndefined();
  expect(await find("release:5")).toBeUndefined();
  await click("renew:2");
  mine.stale = true;
  mine.version++;
  await click("refresh");
  expect(await find("renew:2")).toBeUndefined();
  await click("release:2");
  expect(actions()).toEqual([{ op: "renew_claim", claim: 2, version: 3 }, { op: "release_claim", claim: 2, version: 4 }]);
  await type("lookup", "#6");
  await click("claims-filter");
  expect(await find("release:2")).toBeUndefined();
  expect(await find("revoke:5")).toBeDefined();
  await ui.unmount();
});

test("revocation needs confirmation with a reason; a changed reservation invalidates that decision", async ($, on) => {
  const { ui, click, find, type, actions, other, text } = await setup($, on);
  await click("task:4");
  await click("task-claims");
  await click("claims-all");
  await click("revoke:5");
  for (const reason of [" ", "a\nb", "x".repeat(513)]) {
    await type("reason", reason);
    expect(await find("confirm-revoke")).toBeUndefined();
  }
  await type("reason", "Verified", "submit");
  expect(await find("confirm-revoke")).toBeDefined();
  other.version++;
  await click("refresh");
  expect(await find("confirm-revoke")).toBeUndefined();
  expect(await text(/changed · cancel/)).toBeDefined();
  await click("discard");
  await click("revoke:5");
  expect((await find("reason"))?.props.value).toBe("");
  await type("reason", "Worker stopped");
  expect(actions()).toHaveLength(0);
  await click("confirm-revoke");
  expect(actions()).toEqual([{ op: "revoke_claim", claim: 5, version: 3, reason: "Worker stopped" }]);
  await ui.unmount();
});

test("readers can inspect claims but cannot reserve, renew, release or revoke", async ($, on) => {
  const { ui, click, find, current, text, actions } = await setup($, on);
  current.mode = "reader";
  await click("refresh");
  await click("task:4");
  await click("task-claims");
  await click("claims-all");
  expect(await text(/Stale · still reserved/)).toBeDefined();
  for (const key of ["renew:2", "release:2", "revoke:5"]) expect(await find(key)).toBeUndefined();
  await click("claim-task:2");
  expect(await find("claim")).toBeUndefined();
  expect(actions()).toHaveLength(0);
  await ui.unmount();
});

test("worker mail needs an active MCP binding and a deliberate click, not input submit or a new turn", async ($, on) => {
  const { ui, active, worker, click, find, text, type, actions } = await setup($, on);
  active();
  worker.mcp = "unsupported";
  await click("task:4");
  expect(await text(/Worker inbox · unavailable/)).toBeDefined();
  expect(await find("run-message")).toBeUndefined();
  worker.mcp = "pending";
  await click("refresh");
  expect(await text(/Worker inbox · waiting for probe/)).toBeDefined();
  expect(await find("run-message")).toBeUndefined();
  worker.mcp = "available";
  await click("refresh");
  await click("run-message");
  expect(await text(/no new turn/)).toBeDefined();
  for (const value of [" ", "a‮b", "x".repeat(4097)]) {
    await type("text", value);
    expect(await find("confirm-run-message")).toBeUndefined();
  }
  const body = "One  line\n" + "界".repeat(4086);
  await type("text", body, "submit");
  await ui.redraw({ ...pane.props, bodyColumns: 80, placement: "dock", scroll: { offset: 0, bodyRows: 24 } });
  expect((await find("text"))?.props.value).toBe(body);
  expect((await find("confirm-run-message"))?.props.hotkey).toBeUndefined();
  expect(actions()).toHaveLength(0);
  await click("confirm-run-message");
  expect(actions()).toEqual([{ op: "run_message", id: 4, promptId, body }]);
  await ui.unmount();
});

test("Inbox keeps bodies private, separates local read from worker delivery and replies by exact sequence", async ($, on) => {
  const { ui, active, click, text, type, find, actions, sent } = await setup($, on);
  active();
  await click("task:4");
  await click("timeline");
  expect(await text(/private text|Private outgoing/)).toBeUndefined();
  expect(await find("worker-reply:9")).toBeUndefined();
  await click("tab:inbox");
  expect(await text(/Untrusted message/)).toBeDefined();
  expect(await text(/private text/)).toBeDefined();
  expect(await text(/Stored · not yet read/)).toBeDefined();
  sent.delivered = true;
  await click("refresh");
  expect(await text(/Read by worker/)).toBeDefined();
  sent.delivered = false;
  sent.undelivered = true;
  await click("refresh");
  expect(await text(/Undelivered/)).toBeDefined();
  await click("worker-reply:9");
  expect(await text(/reply to 9/)).toBeDefined();
  expect((await find("text"))?.props.value).toBe("");
  await type("text", "Understood");
  expect(actions()).toHaveLength(0);
  await click("confirm-run-message");
  expect(actions()).toEqual([{ op: "run_message", id: 4, promptId, replyTo: 9, body: "Understood" }]);
  await ui.unmount();
});

test("a replacement prompt cannot inherit a reply during navigation or a drafted message after refresh", async ($, on) => {
  const { ui, active, worker, run, click, text, find, actions, type, clock } = await setup($, on);
  active();
  await click("tab:inbox");
  worker.promptId = run.promptId = replacement;
  await click("worker-reply:9");
  expect(await text(/Run or board changed/)).toBeDefined();
  expect(await find("confirm-run-message")).toBeUndefined();
  await click("discard");
  await click("run-message");
  await type("text", "Bound draft");
  expect(await find("confirm-run-message")).toBeDefined();
  worker.promptId = run.promptId = promptId;
  await click("refresh");
  expect(await find("confirm-run-message")).toBeUndefined();
  await click("discard");
  await clock.set(run.deadline);
  expect(await find("run-message")).toBeUndefined();
  expect(actions()).toHaveLength(0);
  await ui.unmount();
});

test("a global edit requires review but keeps the exact worker and message draft", async ($, on) => {
  const { ui, active, click, type, find, current, actions } = await setup($, on);
  active();
  await click("task:4");
  await click("run-message");
  await type("text", "Keep my draft");
  current.revision++;
  await click("refresh");
  expect((await find("text"))?.props.value).toBe("Keep my draft");
  expect(await find("confirm-run-message")).toBeUndefined();
  await click("review-mail");
  expect(actions()).toHaveLength(0);
  await click("confirm-run-message");
  expect(actions()).toEqual([{ op: "run_message", id: 4, promptId, body: "Keep my draft" }]);
  await ui.unmount();
});

test("a claim turns stale without a journal tick and Release remains available", async ($, on) => {
  const { ui, click, mine, clock, find } = await setup($, on);
  mine.expires = 800;
  await click("task:4");
  await click("task-claims");
  await click("claims-all");
  expect(await find("renew:2")).toBeDefined();
  await clock.advance(801);
  expect(await find("renew:2")).toBeUndefined();
  expect(await find("release:2")).toBeDefined();
  await ui.unmount();
});

test("a lost worker mail receipt is never retried by refresh", async ($, on) => {
  const { ui, active, click, type, actions, state, text } = await setup($, on);
  active();
  await click("task:4");
  await click("run-message");
  await type("text", "Check before retrying");
  state.lost = true;
  await click("confirm-run-message");
  await click("refresh");
  expect(actions()).toEqual([{ op: "run_message", id: 4, promptId, body: "Check before retrying" }]);
  await click("receipt");
  expect(await text(/Stored for worker · event #43/)).toBeDefined();
  await ui.unmount();
});

test("a plain attempt cannot gain a mailbox from a conflicting available worker snapshot", async ($, on) => {
  const { ui, active, click, find, text, run, actions } = await setup($, on);
  active();
  delete run.mcp;
  await click("task:4");
  expect(await text(/Worker inbox · off · plain run/)).toBeDefined();
  expect(await find("run-message")).toBeUndefined();
  expect(await find("stop")).toBeDefined();
  expect(actions()).toHaveLength(0);
  await ui.unmount();
});

test("a pending probe does not mask an expired run deadline", async ($, on) => {
  const { ui, active, click, find, text, worker, clock, run } = await setup($, on);
  active();
  worker.mcp = "pending";
  await click("task:4");
  expect(await text(/Worker inbox · waiting for probe/)).toBeDefined();
  await clock.set(run.deadline);
  expect(await text(/Worker inbox · unavailable/)).toBeDefined();
  expect(await find("run-message")).toBeUndefined();
  await ui.unmount();
});
