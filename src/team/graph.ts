import type { TeamActor, TeamGraphAction, TeamPlan, TeamState, TeamTask } from "../../plugin/types/index.d.ts";

const MAX_TASKS = 1_000;
const MAX_EDGES = 5_000;

type Change = { kind: string; id: number };
type Emit = (task: TeamTask, kind: string) => void;
type Board = Map<number, TeamTask>;

function lookup<T>(board: Map<number, T>, id: number): T {
  if (!Number.isSafeInteger(id)) throw new Error("INVALID_GRAPH: invalid task ID");
  const task = board.get(id);
  if (task === undefined) throw new Error(`NOT_FOUND: no task #${id} on this board`);
  return task;
}

function validate(board: Board) {
  const complete = new Set<number>();
  const path = new Set<number>();
  let edges = 0;

  function visit(id: number) {
    if (complete.has(id)) return;
    if (path.has(id)) {
      const ids = [...path];
      const cycle = [...ids.slice(ids.indexOf(id)), id];
      throw new Error("CYCLE: dependency cycle #" + cycle.join(" -> #"));
    }
    const task = lookup(board, id);
    edges += task.depends.length;
    if (edges > MAX_EDGES) throw new Error("LIMIT: too many dependencies on this board");
    path.add(id);
    for (const dep of task.depends) visit(dep);
    path.delete(id);
    complete.add(id);
  }

  for (const id of board.keys()) visit(id);
}

export function impact(tasks: TeamTask[], id: number): number[] {
  const children = new Map<number, number[]>(tasks.map(task => [task.id, []]));
  for (const task of tasks) {
    for (const dep of task.depends) lookup(children, dep).push(task.id);
  }
  const seen = new Set([id]);
  for (const parent of seen) {
    for (const child of lookup(children, parent)) seen.add(child);
  }
  seen.delete(id);
  return [...seen].sort((a, b) => a - b);
}

function fields(plan: TeamPlan) {
  const { title, brief = "", criteria = "", priority = 0, owner = "", depends = [] } = plan;
  return { title, brief, criteria, priority, owner, depends: [...new Set(depends)].sort((a, b) => a - b) };
}

function same(a: number[], b: number[]) {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

function requireState(task: TeamTask, ...states: TeamState[]) {
  if (!states.includes(task.state)) {
    throw new Error(`INVALID_STATE: task #${task.id} must be ${states.join(" or ")}`);
  }
}

function clearResult(task: TeamTask) {
  task.evidence = "";
  delete task.submittedBy;
  delete task.acceptedBy;
}

function reset(task: TeamTask, reason = "") {
  clearResult(task);
  task.state = "waiting";
  task.reason = reason;
}

function pending(board: Board, task: TeamTask) {
  return task.depends.filter(id => lookup(board, id).state !== "done");
}

function update(board: Board, action: Exclude<TeamGraphAction, { op: "plan" }>, actor: TeamActor, emit: Emit) {
  const task = lookup(board, action.id);
  if ("reason" in action && !action.reason.trim()) throw new Error("REASON_REQUIRED: provide a reason");
  if ((action.op === "submit" || action.op === "accept") && pending(board, task).length) {
    throw new Error(`INVALID_STATE: task #${task.id} has unmet dependencies`);
  }
  switch (action.op) {
    case "assign": {
      requireState(task, "waiting", "ready", "blocked", "needs_changes", "failed", "cancelled");
      const { instance } = action;
      if (instance !== null && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(instance)) {
        throw new Error("INVALID: expected a worker instance UUID");
      }
      if ((task.assignee ?? null) === instance) break;
      if (instance === null) delete task.assignee;
      else task.assignee = instance;
      if (task.state === "ready") task.state = "waiting";
      emit(task, instance === null ? "task.unassigned" : "task.assigned");
      break;
    }
    case "edit": {
      requireState(task, "waiting", "ready", "blocked", "needs_changes", "failed", "cancelled");
      const next = fields({ ...task, ...action.patch });
      const changedInputs = next.brief !== task.brief || next.criteria !== task.criteria ||
        next.owner !== task.owner || !same(next.depends, task.depends);
      if (!changedInputs && next.title === task.title && next.priority === task.priority) break;
      if (changedInputs && task.state === "ready") task.state = "waiting";
      Object.assign(task, next);
      emit(task, "task.edited");
      break;
    }
    case "block":
      requireState(task, "waiting", "ready");
      task.state = "blocked";
      task.reason = action.reason;
      emit(task, "task.blocked");
      break;
    case "unblock":
      requireState(task, "blocked");
      reset(task);
      emit(task, "task.unblocked");
      break;
    case "retry":
      requireState(task, "needs_changes", "failed", "cancelled");
      reset(task);
      emit(task, "task.retried");
      break;
    case "submit":
      requireState(task, "ready");
      if (!action.evidence.trim()) throw new Error("EVIDENCE_REQUIRED: provide external evidence");
      task.state = "in_review";
      task.reason = "";
      task.attempt++;
      task.evidence = action.evidence;
      task.submittedBy = actor;
      emit(task, "task.submitted");
      break;
    case "accept":
      requireState(task, "in_review");
      task.state = "done";
      task.acceptedBy = "user";
      emit(task, "task.done");
      break;
    case "reject":
      requireState(task, "in_review");
      task.state = "needs_changes";
      task.reason = action.reason;
      emit(task, "task.rejected");
      break;
    case "reopen":
      requireState(task, "done");
      reset(task, action.reason);
      emit(task, "task.reopened");
      for (const id of impact([...board.values()], task.id)) {
        const child = lookup(board, id);
        if (child.state === "running" || child.state === "unknown") {
          throw new Error(`INVALID_STATE: reconcile dependent #${id} first`);
        }
        if (child.state === "done" || child.state === "in_review" || child.state === "ready") {
          reset(child);
        } else if (child.evidence) {
          // Invalidating a rejected result must not bypass the explicit retry gate.
          clearResult(child);
        } else {
          continue;
        }
        emit(child, "task.invalidated");
      }
      break;
    default:
      throw new Error("INVALID_ACTION: unsupported graph action");
  }
}

export function transition(before: TeamTask[], action: TeamGraphAction, actor: TeamActor, revision: number): {
  tasks: TeamTask[]; events: Change[];
} {
  if (actor !== "user" && actor !== "claude") throw new Error("FORBIDDEN: invalid team actor");
  if (actor !== "user" && ["accept", "reject", "reopen"].includes(action.op)) {
    throw new Error("FORBIDDEN: only the user may review or reopen work");
  }
  if (before.length + (action.op === "plan" ? action.tasks.length : 0) > MAX_TASKS) {
    throw new Error("LIMIT: too many tasks on this board");
  }
  const tasks: TeamTask[] = before.map(t => ({ ...t, depends: [...t.depends], missing: [...t.missing] }));
  const events: Change[] = [];
  function emit(task: TeamTask, kind: string) {
    task.revision = revision;
    events.push({ kind, id: task.id });
  }

  if (action.op === "plan") {
    for (const item of action.tasks) {
      const task: TeamTask = {
        id: tasks.length + 1, ...fields(item), state: "waiting", reason: "", revision,
        generation: 0, attempt: 0, evidence: "", missing: [],
      };
      tasks.push(task);
      emit(task, "task.created");
    }
  }

  const board: Board = new Map(tasks.map(t => [t.id, t]));
  if (board.size !== tasks.length || tasks.some(t => !Number.isSafeInteger(t.id) || t.id < 1 || t.id > tasks.length)) {
    throw new Error("INVALID_GRAPH: inconsistent board task IDs");
  }
  if (action.op !== "plan") update(board, action, actor, emit);

  // Validate after staging the entire batch so forward references are legal.
  validate(board);
  for (const task of tasks) {
    const missing = pending(board, task);
    if (!same(task.missing, missing)) {
      task.missing = missing;
      task.revision = revision;
    }
    if (missing.length && task.state === "ready") {
      task.state = "waiting";
      task.revision = revision;
    } else if (!missing.length && task.state === "waiting") {
      task.state = "ready";
      task.generation++;
      emit(task, "task.ready");
    }
  }
  return { tasks, events };
}
