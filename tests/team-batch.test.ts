import { openBoard } from "./board-entry";
import { expect, mock, test, type Engine } from "claude-code/testing";
import { paneAt } from "./dock-rows";
import type { On } from "claude-code";
import type { TeamBatch, TeamBatchItem, TeamBatchOffer, TeamControl, TeamQuery, TeamSnapshot, TeamSummary, TeamTask } from "../types";
import { fingerprint } from "../hooks/outbox";

const pane = paneAt(36, 5, "inline");
const ref = { board: "demo", epoch: 3, revision: 7 };
const cwd = "/My  Repo";
const batch = "11111111-1111-4111-8111-111111111111";
const instance = "22222222-2222-4222-8222-222222222222";
const second = "33333333-3333-4333-8333-333333333333";
const deadline = 30_000;
const reply = (data: unknown) => ({ value: { isError: false, content: [{ type: "text", text: JSON.stringify(data) }] } });

function task(id: number): TeamTask {
  return { id, generation: 2, revision: 6, title: "Work " + id, attempt: 0, state: "ready", assignee: id === 2 ? second : instance,
    brief: "Check", criteria: "Pass", reason: "", evidence: "", owner: "", priority: 0, missing: [], depends: id === 2 ? [1] : [] };
}

function item(id: number): TeamBatchItem {
  const { title, depends, assignee } = task(id);
  return { agent: "fixture-" + id, tools: id === 2, profile: "profile-" + id, instance: assignee!, model: "model-" + id, mode: "mode-" + id,
    effort: "effort-" + id, policy: "access-" + id, sandbox: "sandbox-" + id, promptId: "44444444-4444-4444-8444-44444444444" + id,
    title, depends, id, prompt: "Exact request #" + id + "\n  preserve  spaces\n\nProceed.  " };
}

function preview(queue: number[]): TeamBatchOffer {
  return { ...ref, cwd, batch, graph: "graph-digest", deadline, slots: 1, limit: queue.length, items: queue.map(item) };
}

function running(): TeamBatch {
  return { batch, version: 4, ids: [3, 1, 2], spent: 1, deadline, status: "running" };
}

async function setup($: Engine, on: On, options: Partial<TeamSummary> = {}) {
  const clock = mock.clock(on);
  const current: TeamSummary = { ...ref, cwd, mode: "owner", batches: true, workerCount: 1, latest: 5, unread: 0, ...options };
  const state = { controls: [] as TeamControl[], queries: [] as TeamQuery[], issue: "", lost: false, delay: false,
    offer: undefined as TeamBatchOffer | undefined, submitted: false };
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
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
      const query = e.args as TeamQuery;
      state.queries.push(query);
      const { tab, queue, id, offset } = query;
      const data: TeamSnapshot = { current, tasks: [], events: [], watches: [], dependents: [], impact: [], next: 2, more: false };
      if (tab === "board" && !id) {
        data.tasks = (offset ? [1, 2] : [3, 4]).map(task);
        data.more = !offset;
        if (queue?.length) {
          if (state.issue) data.batchIssue = state.issue;
          else data.preview = state.offer ?? preview(queue);
        }
      } else if (tab === "board" && id) {
        const t = task(id);
        if (state.submitted) Object.assign(t, { state: "in_review", evidence: "Checked" });
        data.tasks.push(t);
        data.pool = { rows: [{ agent: "fixture", instance: t.assignee!, state: "idle", policy: "review", offer: state.submitted ? undefined : batch }] };
      }
      return reply(data);
    }
    expect(e.tool).toBe("team_control");
    expect(e.args.intent).toBe(instance);
    expect(proof).toBe(JSON.stringify({ payload: "team-v1:" + e.args.payload }));
    const action: TeamControl = JSON.parse(String(e.args.payload));
    state.controls.push(action);
    if (state.lost) return reply({});
    if (action.op === "grant_batch") current.batch = running();
    if (current.batch && "version" in action) {
      current.batch.version++;
      current.batch.status = action.op === "pause_batch" ? "paused" : action.op === "resume_batch" ? "running" : "stopped";
      if (current.batch.status === "stopped") current.batch.reason = "Stopped by you";
    }
    return reply(action.op === "reconcile" ? { ok: true, stored: false } : { ok: true });
  });
  await $.command.run({ command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  const ui = await $.ui.mount(pane);
  await openBoard(ui);
  const click = (key: string) => ui.press({ key: "team-" + key });
  const find = (key: string) => ui.find({ key: "team-" + key });
  const text = (value: RegExp) => ui.find({ type: "Text", text: value });
  return { ui, clock, current, click, find, text, state };
}

test("serial queue retains pick order across pages, reviews every exact offer field and grants once by mouse", async ($, on) => {
  const { ui, click, find, text, state } = await setup($, on);
  await click("batch");
  expect(state.queries.at(-1)).toEqual({ tab: "board", queue: [] });
  expect(await find("review-batch")).toBeUndefined();
  await click("pick:4");
  await click("pick:3");
  await click("next");
  await click("remove:4");
  await click("pick:1");
  await click("pick:2");
  await click("prev");
  const queue = [3, 1, 2];
  expect(state.queries.at(-1)?.queue).toEqual(queue);
  expect(await find("pick:4")).toBeUndefined();
  expect(await find("confirm-batch")).toBeUndefined();
  expect(await text(/Exact request/)).toBeUndefined();
  await click("review-batch");
  expect(await find("pick:4")).toBeUndefined();
  expect((await find("confirm-batch"))?.props.hotkey).toBeUndefined();
  for (const id of queue) {
    expect((await text(new RegExp("Exact request #" + id)))?.text).toBe(item(id).prompt);
    for (const field of ["fixture", "model", "mode", "effort", "access", "sandbox", "profile"]) {
      expect(await text(new RegExp(field + "-" + id))).toBeDefined();
    }
  }
  for (const value of [new RegExp(instance), new RegExp(second), /Depends on: #1/, /My\\u0020\\u0020Repo/, /Team tools · enabled/,
    /30 minutes/, new RegExp(new Date(deadline).toISOString()), /3 total turns/, /one turn per task/, /one slot across the board/,
    /Costs/, /context/, /automatically starts/, /Only you/, /No retry after restart/]) expect(await text(value)).toBeDefined();
  expect(state.controls).toHaveLength(0);
  await click("confirm-batch");
  expect(state.controls).toEqual([{ op: "grant_batch", ...ref, batch, digest: await fingerprint(JSON.stringify(preview(queue))) }]);
  expect(await find("confirm-batch")).toBeUndefined();
  expect(await text(/running · 1\/3/)).toBeDefined();
  await ui.unmount();
});

test("unsupported boards, readers and malformed or out-of-order offers cannot grant", async ($, on) => {
  const { ui, current, click, find, text, state } = await setup($, on, { batches: undefined });
  expect(await find("batch")).toBeUndefined();
  current.mode = "reader";
  current.batches = true;
  await click("refresh");
  expect(await find("batch")).toBeUndefined();
  current.mode = "owner";
  await click("refresh");
  await click("batch");
  state.issue = "Select prerequisites first";
  await click("pick:3");
  expect(await text(/Select prerequisites first/)).toBeDefined();
  expect(await find("review-batch")).toBeUndefined();
  state.issue = "";
  await click("pick:4");
  const offer = preview([3, 4]);
  for (const patch of [{ board: "other" }, { epoch: 4 }, { revision: 6 }, { cwd: "/other" }, { batch: "bad" }, { limit: 3 },
    { slots: 2 }, { deadline: 1_800_001 }, { items: [item(4), item(3)] }, { items: [item(3)] }, { graph: "" },
    ...[{ depends: [4] }, { policy: "" }, { instance: "bad" }, { tools: "true" }, { profile: "" }, { promptId: item(4).promptId },
      { prompt: "look\u202Ehidden" }, { model: "bad\nname" }].map(p => ({ items: [{ ...item(3), ...p }, item(4)] }))]) {
    state.offer = { ...offer, ...patch } as TeamBatchOffer;
    await click("refresh");
    expect(await text(/Invalid batch preview/)).toBeDefined();
    expect(await find("review-batch")).toBeUndefined();
    expect(await find("confirm-batch")).toBeUndefined();
  }
  await click("cancel-batch");
  expect(state.queries.at(-1)?.queue).toBeUndefined();
  expect(state.controls).toHaveLength(0);
  await ui.unmount();
});

test("refresh, back, expiry and expiration during intent proof all invalidate review", async ($, on) => {
  const { ui, click, clock, find, state, text } = await setup($, on);
  await click("batch");
  await click("pick:3");
  await click("review-batch");
  await click("refresh");
  expect(await find("confirm-batch")).toBeUndefined();
  await click("review-batch");
  await click("back-batch");
  expect(await find("confirm-batch")).toBeUndefined();
  await click("review-batch");
  await clock.advance(deadline);
  expect(await find("confirm-batch")).toBeUndefined();
  expect(await text(/Preview expired/)).toBeDefined();
  state.offer = { ...preview([3]), deadline: deadline + 1000 };
  await click("refresh");
  await click("review-batch");
  state.delay = true;
  const send = click("confirm-batch");
  await clock.settle();
  await clock.advance(2000);
  await send;
  expect(state.controls).toHaveLength(0);
  expect(await find("confirm-batch")).toBeUndefined();
  await ui.unmount();
});

test("lost grant receipt closes review and never replays the grant", async ($, on) => {
  const { ui, click, find, state, text } = await setup($, on);
  await click("batch");
  await click("pick:3");
  await click("review-batch");
  state.lost = true;
  await click("confirm-batch");
  await click("refresh");
  expect(await text(/Outcome unknown/)).toBeDefined();
  expect(await find("confirm-batch")).toBeUndefined();
  expect(state.controls).toHaveLength(1);
  await ui.unmount();
});

test("versioned batch controls persist across tabs, task review and stop; Accept warns about automatic advance", async ($, on) => {
  const { ui, click, find, current, state, text } = await setup($, on, { batch: running() });
  expect(await find("batch")).toBeUndefined();
  await click("tab:inbox");
  await click("pause-batch");
  expect(await text(/paused · 1\/3/)).toBeDefined();
  await click("batch-task:3");
  expect(await find("run")).toBeUndefined();
  state.submitted = true;
  await click("refresh");
  await click("accept");
  expect(await text(/queued until Resume/)).toBeDefined();
  await click("resume-batch");
  expect(await text(/Accept may automatically start #1.*Costs may apply/)).toBeDefined();
  expect(await find("confirm-accept")).toBeUndefined();
  await click("discard");
  await click("accept");
  expect(await find("confirm-accept")).toBeDefined();
  await click("stop-batch");
  expect(await text(/Stopped by you/)).toBeDefined();
  expect(await find("stop-batch")).toBeUndefined();
  await click("discard");
  await click("tab:feed");
  expect(await text(/stopped · 1\/3/)).toBeDefined();
  expect(state.controls).toEqual(["pause_batch", "resume_batch", "stop_batch"].map((op, i) => ({ op, ...ref, batch, version: 4 + i })));
  current.batch = { ...running(), status: "finished", spent: 3 };
  await click("refresh");
  expect(await text(/finished · 3\/3/)).toBeDefined();
  expect(await find("batch-task:2")).toBeDefined();
  await ui.unmount();
});

test("an emergency stop preserves an unrelated lost receipt and its draft", async ($, on) => {
  const { ui, click, find, state } = await setup($, on, { batch: running() });
  await click("tab:inbox");
  await click("message");
  await ui.input({ key: "team-text", text: "Retain draft", kind: "change" });
  state.lost = true;
  await click("confirm-message");
  expect(await find("receipt")).toBeDefined();
  expect(await find("pause-batch")).toBeUndefined();
  state.lost = false;
  await click("stop-batch");
  expect(state.controls[1]).toEqual({ op: "stop_batch", ...ref, batch, version: 4 });
  await click("receipt");
  expect((await find("text"))?.props.value).toBe("Retain draft");
  expect(state.controls.map(a => a.op)).toEqual(["apply", "stop_batch", "reconcile"]);
  await ui.unmount();
});
