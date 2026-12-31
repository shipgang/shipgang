import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { teamPrompt } from "../plugin/shared/team-prompt.ts";
import type { TeamEvent, TeamWorker } from "../plugin/types/index.d.ts";
import { promptHash, setup } from "./team-fixture.ts";

export async function teamPool(t: TestContext, mcp: boolean) {
  const { connect, cwd } = setup(t);
  const a = await connect();
  const create = { op: "create", board: "twelve", cwd };
  await a.control(create);
  const ref = await a.ref();
  const view = () => a.call("team_view", { tab: "workers" });
  const instances = new Set<string>();
  for (let i = 0; i < 12; i++) {
    const { pool } = await view();
    const launched = await a.control({ ...ref, op: "start_worker", ...(mcp ? { agent: "tools", mcp } : { agent: "unique" }), launch: pool.launch });
    instances.add(launched.instance);
  }
  assert.equal(instances.size, 12);
  const page = await t.waitFor(async () => {
    const p = await view();
    assert.ok(!p.pool.rows.some((w: { state: string }) => w.state === "starting"));
    return p;
  }, { interval: 50, timeout: 5000 });
  assert.equal(page.current.workerCount, 12);
  assert.equal(page.pool.launch, undefined);
  assert.equal(page.pool.catalog, undefined);
  for (const worker of page.pool.rows) {
    assert.equal(worker.state, "idle");
    assert.equal(worker.mcp, mcp ? "available" : undefined);
    assert.ok(instances.delete(worker.instance));
  }
  assert.equal(instances.size, 0);
  const workers: TeamWorker[] = page.pool.rows;
  const mutate = async (action: object) => a.call("team_change", { ...await a.ref(), requestId: randomUUID(), action });
  const prompts = new Set<string>();
  const pids = new Map<string, number>();
  let completed = 0;

  async function round(pace?: (step: number) => Promise<void>) {
    const base = completed;
    await mutate({ op: "plan", tasks: workers.map((_, i) => ({ title: "Task " + (base + i + 1), brief: "Ask a question" })) });
    const detail = (id: number) => a.call("team_view", { tab: "board", id });
    for (const [i, { instance }] of workers.entries()) {
      const id = base + i + 1;
      await mutate({ op: "assign", id, instance });
      const { pool, current, tasks: [task] } = await detail(id);
      const { offer } = pool.rows.find((w: TeamWorker) => w.instance === instance);
      await a.control({ ...await a.ref(), op: "dispatch", id, instance, offer, promptHash: promptHash(teamPrompt(task, current.cwd, mcp ? offer : undefined)),
        generation: task.generation, taskRevision: task.revision });
    }
    const allIn = async (state: string) => {
      const p = await t.waitFor(async () => {
        const next = await view();
        assert.ok(next.pool.rows.every((w: TeamWorker) => w.state === state));
        return next;
      }, { interval: 30, timeout: 5000 });
      assert.equal(p.pool.rows.length, workers.length);
      assert.ok(p.pool.rows.every((w: TeamWorker) => w.state === state));
      return p;
    };
    const waiting = await allIn("needs_input");
    assert.equal(waiting.current.attention, 12);
    const requests = new Set<string>();
    const replies = await Promise.all(workers.map(async ({ instance }, i) => {
      const id = base + i + 1;
      const { pool, run } = await detail(id);
      assert.equal(run.instance, instance);
      assert.equal(run.attempt, 1);
      assert.ok(run.pid);
      assert.equal(pids.get(instance) ?? run.pid, run.pid);
      pids.set(instance, run.pid);
      assert.ok(run.promptId && !prompts.has(run.promptId));
      prompts.add(run.promptId);
      const visible = pool.rows.filter((w: TeamWorker) => w.pending);
      assert.equal(visible.length, 1);
      assert.equal(visible[0].instance, instance);
      const requestId = visible[0].pending.id;
      requests.add(requestId);
      return { op: "reply_run", ...await a.ref(), id, instance, requestId, promptId: run.promptId, answer: "colour-" + id };
    }));
    assert.equal(requests.size, 12);
    assert.equal(new Set(pids.values()).size, 12);
    const messages = pace ? 4 : 1;
    const body = (id: number, n: number) => "for " + id + "/" + n;
    if (mcp) for (let n = 0; n < messages; n++) {
      await pace?.(n);
      await Promise.all(replies.map(({ id, promptId }) => mutate({ op: "run_message", id, promptId, body: body(id, n) })));
    }
    await a.control({ ...replies[0], requestId: replies[1].requestId }, true);
    await pace?.(messages);
    const sent = performance.now();
    await Promise.all(replies.map(reply => a.control(reply)));
    await allIn("idle");
    const replyMs = performance.now() - sent;
    for (const { id, instance, promptId, answer } of replies) {
      const { run, proposal, tasks: [task] } = await detail(id);
      assert.equal(run.promptId, promptId);
      assert.equal(task.state, "in_review");
      if (!mcp) assert.ok(run.result.text.endsWith("choice: " + answer));
      else {
        assert.equal(proposal.evidence, "Checked " + messages + " messages");
        const { events }: { events: TeamEvent[] } = await a.call("team_read", { tab: "inbox", id });
        assert.equal(events.length, 2 * messages);
        assert.ok(events.every(e => e.instance === instance && e.promptId === promptId));
        assert.ok(events.every((e, i) => !i || events[i - 1].seq > e.seq));
        for (let n = 0; n < messages; n++) {
          const receipt = events.find(e => e.body === body(id, n));
          assert.ok(receipt?.delivered && !receipt.undelivered);
          assert.equal(events.find(e => e.replyTo === receipt.seq)?.body, "Reply: " + receipt.body);
        }
      }
    }
    completed += workers.length;
    assert.equal(prompts.size, completed);
    return { completed, replyMs };
  }

  async function teardown() {
    const result = await a.client.callTool({ name: "agent_list", arguments: { manager: "list" } });
    assert.deepEqual((result.structuredContent as { sessions: unknown[] }).sessions, []);
    const binding = await a.call("team_status", { recovery: true });
    await a.control({ ...binding, op: "detach" });
    await a.control({ ...create, op: "start" });
    await a.control({ op: "confirm", ...await a.ref() });
    assert.equal((await view()).current.workerCount, 0);
  }
  return { a, view, round, teardown };
}
