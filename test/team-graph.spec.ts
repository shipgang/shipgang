import assert from "node:assert/strict";
import { test } from "node:test";
import { impact, transition } from "../src/team/graph.ts";
import type { TeamActor, TeamGraphAction, TeamPlan, TeamTask } from "../types/index.d.ts";

function board(...dependencies: number[][]) {
  let tasks: TeamTask[] = [];
  let revision = 0;
  function apply(action: TeamGraphAction, actor: TeamActor = "user") {
    const next = transition(tasks, action, actor, revision + 1);
    tasks = next.tasks;
    revision++;
    return next.events;
  }
  const initial = apply({ op: "plan", tasks: dependencies.map(depends => ({ title: "private", depends })) }, "claude");
  const submit = (id: number) => apply({ op: "submit", id, evidence: "private evidence" }, "claude");
  function complete(id: number) {
    submit(id);
    return apply({ op: "accept", id });
  }
  return { apply, initial, submit, complete, task: (id: number) => tasks[id - 1], get tasks() { return tasks; } };
}

test("forward references, duplicate edges, stable board-scoped IDs and isolated snapshots", () => {
  const b = board([3, 2, 3], [], [2]);
  assert.deepEqual(b.tasks.map(t => t.id), [1, 2, 3]);
  assert.deepEqual(b.task(1).depends, [2, 3]);
  assert.deepEqual(b.task(1).missing, [2, 3]);
  assert.deepEqual(b.initial, [
    { kind: "task.created", id: 1 }, { kind: "task.created", id: 2 }, { kind: "task.created", id: 3 },
    { kind: "task.ready", id: 2 },
  ]);
  const before = structuredClone(b.tasks);
  const depends = [5, 1];
  const { tasks } = transition(b.tasks, { op: "plan", tasks: [{ title: "A", depends }, { title: "B" }] }, "user", 12);
  assert.deepEqual(tasks.map(t => t.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(tasks.map(t => t.revision), [1, 1, 1, 12, 12]);
  tasks[0].depends.pop();
  tasks[0].missing.pop();
  tasks[3].depends.pop();
  assert.deepEqual(b.tasks, before);
  assert.deepEqual(depends, [5, 1]);
  assert.equal(board([]).task(1).id, 1);
});

test("batch and edit validation reject self, dangling and cyclic edges with rollback and a concrete path", () => {
  const b = board([], [1]);
  const before = structuredClone(b.tasks);
  const plan = (depends: number[][]) => b.apply({ op: "plan", tasks: depends.map(d => ({ title: "secret", depends: d })) });
  assert.throws(() => plan([[3]]), /CYCLE: dependency cycle #3 -> #3$/);
  assert.throws(() => plan([[], [5]]), /NOT_FOUND: no task #5 on this board$/);
  assert.throws(() => plan([[4], [5], [6], [4]]), /CYCLE: dependency cycle #4 -> #5 -> #6 -> #4$/);
  assert.throws(() => b.apply({ op: "edit", id: 1, patch: { depends: [2] } }), /CYCLE: .*#1 -> #2 -> #1$/);
  assert.throws(() => b.apply({ op: "edit", id: 1, patch: { depends: [3] } }), /NOT_FOUND:/);
  assert.throws(() => impact(b.tasks, 3), /NOT_FOUND:/);
  assert.deepEqual(b.tasks, before);
});

test("diamond waits for both accepted results, updates missing revisions and emits ready once", () => {
  const b = board([], [1], [1], [2, 3], [4]);
  assert.deepEqual(b.submit(1), [{ kind: "task.submitted", id: 1 }]);
  assert.deepEqual(b.task(2).missing, [1]);
  assert.throws(() => b.submit(2), /INVALID_STATE:/);
  assert.deepEqual(b.apply({ op: "accept", id: 1 }), [
    { kind: "task.done", id: 1 }, { kind: "task.ready", id: 2 }, { kind: "task.ready", id: 3 },
  ]);
  assert.deepEqual(b.complete(2), [{ kind: "task.done", id: 2 }]);
  assert.deepEqual(b.task(4).missing, [3]);
  assert.deepEqual(b.tasks.map(t => t.revision), [3, 5, 3, 5, 1]);
  b.submit(3);
  assert.equal(b.task(4).state, "waiting");
  assert.deepEqual(b.apply({ op: "accept", id: 3 }), [{ kind: "task.done", id: 3 }, { kind: "task.ready", id: 4 }]);
  assert.deepEqual(b.complete(4), [{ kind: "task.done", id: 4 }, { kind: "task.ready", id: 5 }]);
  assert.deepEqual(b.tasks.map(t => t.generation), [1, 1, 1, 1, 1]);
});

test("only users review, no bypass of review locks, retry does not start an attempt", () => {
  const b = board([], [1]);
  const reject = { op: "reject", id: 1, reason: "more tests" } as const;
  const reopen = { op: "reopen", id: 1, reason: "changed requirement" } as const;
  const accept = { op: "accept", id: 1 } as const;
  const locked = () => {
    assert.throws(() => b.apply({ op: "edit", id: 1, patch: { title: "secret" } }), /INVALID_STATE:/);
    assert.throws(() => b.apply({ op: "block", id: 1, reason: "secret" }), /INVALID_STATE:/);
    assert.throws(() => b.apply({ op: "retry", id: 1 }), /INVALID_STATE:/);
    assert.throws(() => b.submit(1), /INVALID_STATE:/);
  };
  assert.throws(() => b.apply(accept), /INVALID_STATE:/);
  assert.throws(() => b.apply({ op: "submit", id: 1, evidence: "  " }), /EVIDENCE_REQUIRED:/);
  b.submit(1);
  locked();
  assert.equal(b.task(1).attempt, 1);
  assert.equal(b.task(1).submittedBy, "claude");
  assert.throws(() => b.apply(accept, "claude"), /FORBIDDEN:/);
  assert.throws(() => b.apply(reject, "claude"), /FORBIDDEN:/);
  assert.throws(() => b.apply({ ...reject, reason: " " }), /REASON_REQUIRED:/);
  assert.throws(() => b.apply(reopen), /INVALID_STATE:/);
  const prior = b.tasks;
  assert.deepEqual(b.apply(reject), [{ kind: "task.rejected", id: 1 }]);
  assert.equal(prior[0].state, "in_review");
  assert.equal(b.task(1).state, "needs_changes");
  assert.equal(b.task(1).reason, reject.reason);
  b.apply({ op: "edit", id: 1, patch: { brief: "new" } });
  assert.throws(() => b.submit(1), /INVALID_STATE:/);
  assert.deepEqual(b.apply({ op: "retry", id: 1 }), [{ kind: "task.retried", id: 1 }, { kind: "task.ready", id: 1 }]);
  assert.equal(b.task(1).generation, 2);
  assert.equal(b.task(1).attempt, 1);
  assert.equal(b.task(1).evidence, "");
  assert.equal(b.task(1).submittedBy, undefined);
  b.apply({ op: "submit", id: 1, evidence: "revised" });
  b.apply(accept);
  locked();
  assert.equal(b.task(1).attempt, 2);
  assert.equal(b.task(1).submittedBy, "user");
  assert.equal(b.task(1).evidence, "revised");
  assert.equal(b.task(1).acceptedBy, "user");
  assert.throws(() => b.apply(reopen, "claude"), /FORBIDDEN:/);
  assert.throws(() => b.apply({ ...reopen, reason: " " }), /REASON_REQUIRED:/);
});

test("manual blocks survive prerequisite changes; unblock recomputes readiness", () => {
  const b = board([], [1]);
  const block = { op: "block", id: 2, reason: "file conflict" } as const;
  const unblock = { op: "unblock", id: 2 } as const;
  assert.throws(() => b.apply(unblock), /INVALID_STATE:/);
  assert.throws(() => b.apply({ ...block, reason: " " }), /REASON_REQUIRED:/);
  assert.deepEqual(b.apply(block, "claude"), [{ kind: "task.blocked", id: 2 }]);
  assert.deepEqual(b.apply(unblock), [{ kind: "task.unblocked", id: 2 }]);
  assert.equal(b.task(2).state, "waiting");
  b.apply(block);
  b.complete(1);
  assert.equal(b.task(2).state, "blocked");
  assert.equal(b.task(2).reason, block.reason);
  assert.deepEqual(b.task(2).missing, []);
  assert.throws(() => b.submit(2), /INVALID_STATE:/);
  assert.throws(() => b.apply({ op: "retry", id: 2 }), /INVALID_STATE:/);
  b.apply(unblock);
  b.apply(block);
  b.apply(unblock);
  assert.equal(b.task(2).generation, 2);
  assert.equal(b.task(2).reason, "");
});

test("ready generations change only for meaningful inputs, once per action", () => {
  const b = board([], [], [1, 2], []);
  b.complete(1);
  b.complete(2);
  const edit = (patch: Partial<TeamPlan>) => b.apply({ op: "edit", id: 3, patch }, "claude");
  assert.deepEqual(edit({ depends: [2, 1, 1] }), []);
  assert.deepEqual(edit({ title: "rename", priority: 1 }), [{ kind: "task.edited", id: 3 }]);
  assert.equal(b.task(3).generation, 1);
  for (const patch of [{ criteria: "tested" }, { owner: "agent" }, { depends: [1] }, { brief: "new", owner: "other" }]) {
    assert.deepEqual(edit(patch), [{ kind: "task.edited", id: 3 }, { kind: "task.ready", id: 3 }]);
  }
  edit({ depends: [4] });
  assert.equal(b.task(3).state, "waiting");
  assert.equal(b.task(3).generation, 5);
  assert.deepEqual(b.task(3).missing, [4]);
  edit({ depends: [] });
  assert.equal(b.task(3).generation, 6);
});

test("reopen invalidates the full preview once, preserving unrelated work, attempts and blocks", () => {
  const b = board([], [1], [1], [2, 3], [4], [3], [], [2]);
  for (const id of [1, 2, 3, 4, 7]) b.complete(id);
  b.submit(5);
  b.apply({ op: "block", id: 8, reason: "hold" });
  const prior = b.tasks;
  assert.deepEqual(impact(prior, 1), [2, 3, 4, 5, 6, 8]);
  assert.deepEqual(impact(prior, 4), [5]);
  assert.deepEqual(impact(prior, 7), []);
  const events = b.apply({ op: "reopen", id: 1, reason: "scope" });
  assert.deepEqual(events.filter(e => e.kind === "task.invalidated").map(e => e.id), [2, 3, 4, 5, 6]);
  assert.deepEqual(events.filter(e => e.id === 1), [{ kind: "task.reopened", id: 1 }, { kind: "task.ready", id: 1 }]);
  assert.deepEqual(b.tasks.map(t => t.state), ["ready", "waiting", "waiting", "waiting", "waiting", "waiting", "done", "blocked"]);
  assert.deepEqual(b.tasks.map(t => t.missing), [[], [1], [1], [2, 3], [4], [3], [], [2]]);
  assert.equal(b.task(1).reason, "scope");
  assert.equal(b.task(8).reason, "hold");
  assert.deepEqual(b.task(7), prior[6]);
  for (const t of b.tasks.slice(0, 6)) {
    assert.equal(t.attempt, prior[t.id - 1].attempt);
    assert.equal(t.evidence, "");
    assert.equal(t.acceptedBy, undefined);
    assert.equal(t.submittedBy, undefined);
    assert.equal(t.revision, b.task(1).revision);
  }
  assert.throws(() => b.apply({ op: "accept", id: 5 }), /INVALID_STATE:/);
  for (const id of [1, 3, 2, 4]) b.complete(id);
  b.submit(5);
  assert.equal(b.task(5).attempt, 2);
  assert.deepEqual(b.tasks.map(t => t.generation), [2, 2, 2, 2, 2, 2, 1, 1]);
});

test("reopening clears stale evidence without unblocking rejected work", () => {
  const b = board([], [1]);
  b.complete(1);
  b.submit(2);
  b.apply({ op: "reject", id: 2, reason: "revise" });
  b.apply({ op: "reopen", id: 1, reason: "new requirement" });
  assert.equal(b.task(2).evidence, "");
  assert.equal(b.task(2).submittedBy, undefined);
  assert.equal(b.task(2).state, "needs_changes");
  assert.equal(b.task(2).reason, "revise");
  b.apply({ op: "retry", id: 2 });
  assert.equal(b.task(2).state, "waiting");
  assert.deepEqual(b.task(2).missing, [1]);
  b.complete(1);
  assert.equal(b.task(2).generation, 2);
});

test("competing edits cannot introduce a cycle when applied in sequence", () => {
  const b = board([], []);
  b.apply({ op: "edit", id: 2, patch: { depends: [1] } });
  const current = structuredClone(b.tasks);
  assert.throws(() => b.apply({ op: "edit", id: 1, patch: { depends: [2] } }), /CYCLE:/);
  assert.deepEqual(b.tasks, current);
});

test("failed and cancelled tasks never unlock children; unknown and running cannot be reset or invalidated", () => {
  const b = board([], [1], [2]);
  b.complete(1);
  for (const state of ["failed", "cancelled", "running", "unknown"] as const) {
    const tasks = structuredClone(b.tasks);
    tasks[1].state = state;
    const retry = () => transition(tasks, { op: "retry", id: 2 }, "user", 10);
    assert.throws(() => transition(tasks, { op: "submit", id: 3, evidence: "done" }, "user", 10), /INVALID_STATE:/);
    if (state === "failed" || state === "cancelled") {
      assert.deepEqual(retry().tasks.map(t => t.state), ["done", "ready", "waiting"]);
    } else {
      assert.throws(retry, /INVALID_STATE:/);
      assert.throws(() => transition(tasks, { op: "reopen", id: 1, reason: "new" }, "user", 10), /INVALID_STATE:/);
    }
  }
});

test("strict readiness and unique events for every four-node DAG in a fixed topological order, both tie breaks", () => {
  const order = [3, 1, 4, 2];
  const edges = order.flatMap((to, i) => order.slice(0, i).map(from => ({ from, to })));
  for (let mask = 0; mask < 2 ** edges.length; mask++) {
    const deps = order.map(() => [] as number[]);
    edges.forEach(({ from, to }, bit) => { if (mask & (1 << bit)) deps[to - 1].push(from); });
    for (const reverse of [true, false]) {
      const b = board(...deps);
      const ready = b.initial.filter(e => e.kind === "task.ready");
      const accepted = new Set<number>();
      while (accepted.size < order.length) {
        for (const t of b.tasks) {
          const pending = deps[t.id - 1].filter(id => !accepted.has(id));
          assert.deepEqual(new Set(t.missing), new Set(pending));
          assert.equal(t.state, accepted.has(t.id) ? "done" : pending.length ? "waiting" : "ready");
        }
        const eligible = b.tasks.filter(t => t.state === "ready");
        const id = eligible.at(reverse ? -1 : 0)!.id;
        ready.push(...b.complete(id).filter(e => e.kind === "task.ready"));
        accepted.add(id);
      }
      assert.deepEqual(ready.map(e => e.id).sort(), [1, 2, 3, 4]);
    }
  }
});

test("maximum chain, deep cycle and board-wide task and normalized edge limits", () => {
  const maxTasks = 1_000, maxEdges = 5_000, fanIn = 10;
  const chain = board(...Array.from({ length: maxTasks }, (_, i) => i + 1 < maxTasks ? [i + 2] : []));
  assert.equal(impact(chain.tasks, maxTasks).length, maxTasks - 1);
  assert.throws(() => chain.apply({ op: "edit", id: maxTasks, patch: { depends: [1] } }), /CYCLE: .*#1000 -> #1$/);
  assert.throws(() => chain.apply({ op: "plan", tasks: [{ title: "overflow" }] }), /LIMIT:/);
  const roots = Array.from({ length: fanIn }, (_, i) => i + 1);
  const dense = board(...roots.map(() => []), ...Array.from({ length: maxEdges / fanIn }, () => [...roots, 1]));
  assert.equal(dense.tasks.reduce((sum, t) => sum + t.depends.length, 0), maxEdges);
  assert.throws(() => dense.apply({ op: "edit", id: 2, patch: { depends: [1] } }), /LIMIT:/);
});
