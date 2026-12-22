import type { EngineInterface } from "claude-code";
import type { GraphDocument, Planner, PlanSlot, TeamRole } from "../types";
import { MAX_GOAL, MAX_NAME, MAX_SLOTS, slot, updatePlan, validBrief, validName } from "./plan-state";

type Job = Pick<PlanSlot, "name" | "role" | "brief"> & { purpose: string };
type Stage = { label: string; jobs: Job[] };
export type Template = {
  id: string; title: string; author: string; source: string; description: string; hint: string;
  order: string; handoff: string; stages: Stage[];
};

export const templates: Template[] = [
  { id: "trial", title: "Parallel Trials", author: "lauren · @poteto", source: "https://x.com/poteto/status/2131783153215766591",
    order: "Run Variant A and B, each in a worktree.", handoff: "Paste both results into Judge's brief.",
    description: "Compare results against one test.", hint: "2 independent solutions + 1 judge",
    stages: [
      { label: "In parallel · separate worktrees", jobs: [
        { role: "Builder", name: "Variant A", purpose: "Build minimal fix", brief: "Try a minimal solution. Report changes and evidence." },
        { role: "Builder", name: "Variant B", purpose: "Build alternative", brief: "Try an alternative approach. Report changes and evidence." },
      ] },
      { label: "Paste both results in Judge's brief", jobs: [
        { role: "Reviewer", name: "Judge", purpose: "Compare results", brief: "Compare both variants against the same criteria. Ask for missing evidence." },
      ] },
    ] },
  { id: "sprint", title: "Worktree Sprint", author: "Boris Cherny", source: "https://x.com/bcherny/status/2017742743125299476",
    order: "Run Core and UI in separate worktrees.", handoff: "Give Reviewer both diffs before review.",
    description: "Split by scope, then review the diff.", hint: "2 builders + 1 reviewer",
    stages: [
      { label: "In parallel · separate worktrees", jobs: [
        { role: "Builder", name: "Core", purpose: "Build core logic", brief: "Implement only the core logic. Report the diff and test plan." },
        { role: "Builder", name: "UI", purpose: "Build interface", brief: "Implement only the interface. Report the diff and test plan." },
      ] },
      { label: "You pass both diffs to Reviewer", jobs: [
        { role: "Reviewer", name: "Reviewer", purpose: "Check integration", brief: "Review both supplied diffs for integration issues. Flag missing evidence." },
      ] },
    ] },
  { id: "qa", title: "OpenClaw QA", author: "Peter Steinberger", source: "https://x.com/steipete/status/2040894021036384502",
    order: "Run QA, then Fix, then Verify.", handoff: "Pass QA steps; select Fix's worktree.",
    description: "Reproduce, isolate a fix, check again.", hint: "QA → fix → verify",
    stages: [
      { label: "Start with the bug report", jobs: [
        { role: "Researcher", name: "QA", purpose: "Write repro steps", brief: "Document reproduction steps and expected behavior." },
      ] },
      { label: "You give Fix the steps from QA", jobs: [
        { role: "Builder", name: "Fix", purpose: "Patch the defect", brief: "Fix the reproduced defect. Report changes and tests to run." },
      ] },
      { label: "You select Fix's worktree for Verify", jobs: [
        { role: "Reviewer", name: "Verify", purpose: "Check the patch", brief: "Check the supplied fix against the report. Identify gaps." },
      ] },
    ] },
];

export function templateJobs(template: Template) {
  return template.stages.flatMap(stage => stage.jobs);
}

// The proposal array fixes n1…nN identities, not the order of work.
export function proposalStart(graph: GraphDocument) {
  const dependent = new Set(graph.links.filter(link => link.from !== "main").map(link => link.to));
  const first = graph.links.find(link => link.from === "main" && !dependent.has(link.to));
  return first ? Number(first.to.slice(1)) - 1 : 0;
}

export async function beginPlan($: EngineInterface, from: Planner, id: string) {
  const revision = crypto.randomUUID();
  const template = templates.find(t => t.id === id);
  const slots = template ? templateJobs(template).map(job => slot(job.role, job.name, job.brief)) : (id === "proposal" ? from.proposal?.slots : id === "manual" ? [] : undefined);
  if (!slots) return;
  await updatePlan($, p => {
    if (p.slots || p.busy || p.uncertain || p.request || p.revision !== from.revision || p.goal !== from.goal) return p;
    const ready = validBrief(p.goal) && p.goal.length <= MAX_GOAL;
    if (!ready) return { ...p, template: id, templates: false, notice: p.goal ? "Invalid goal · 4000 max" : "" };
    const suggested = id === "proposal" ? p.proposal?.graph : undefined;
    return { ...p, slots, selected: slots[suggested ? proposalStart(suggested) : 0]?.id, suggested,
      proposal: undefined, template: template?.id, templates: false, editor: revision, revision, notice: "" };
  });
}

type Insert = { op: "duplicate"; id: string } | { op: "add"; role: TeamRole; name?: string };
type Change = { op: "select" | "toggle" | "remove"; id: string }
  | { op: "menu"; pop: Planner["pop"]; id?: string } | { op: "patch"; id: string; patch: Partial<PlanSlot> }
  | { op: "reset" } | { op: "goal"; goal: string }
  | { op: "fields"; patch: Pick<Planner, "customName" | "profile"> };

function unique(name: string, slots: PlanSlot[]) {
  let value = name, n = 1;
  while (slots.some(s => s.name === value)) value = Array.from(name).slice(0, MAX_NAME - 3).join("") + " " + ++n;
  return value;
}

function changeGoal(seat: PlanSlot, previous: string, goal: string): PlanSlot {
  const text = seat.finalBrief;
  if (text === undefined || seat.goalConflict || previous === goal) return seat;
  const prefix = "\n\nGoal: ";
  const start = text.indexOf(prefix);
  if (start < 0 && !/^Goal:/im.test(text)) return { ...seat, brief: text, finalBrief: undefined };
  const end = start + prefix.length + previous.length;
  // A manually rewritten or repeated goal is not safe to replace by guessing.
  if (start < 0 || !text.startsWith(prefix + previous, start) || (end < text.length && text[end] !== "\n")
    || /^Goal:/im.test(text.slice(0, start)) || /^Goal:/im.test(text.slice(end))) return { ...seat, goalConflict: true };
  return { ...seat, finalBrief: text.slice(0, start) + prefix + goal + text.slice(end) };
}

export async function insertRole($: EngineInterface, from: Planner, a: Insert) {
  const id = crypto.randomUUID();
  const next = await applyChange($, from, a, id);
  if (next.selected === id) return id;
}

export async function editLineup($: EngineInterface, from: Planner, a: Change) {
  await applyChange($, from, a, crypto.randomUUID());
}

function applyChange($: EngineInterface, from: Planner, a: Change | Insert, revision: string) {
  const added = a.op === "add" ? slot(a.role) : undefined;
  const typing = a.op === "goal" || a.op === "fields" && a.patch.customName !== undefined
    || a.op === "patch" && (a.patch.brief !== undefined || a.patch.name !== undefined);
  return updatePlan($, p => {
    if (p.busy || p.uncertain || p.offer || p.inventory || p.request || p.proposal || p.editor !== from.editor
      || !typing && p.revision !== from.revision) return p;
    const next = { ...p, editor: typing ? p.editor : revision, notice: "", draftInfo: false };
    const slots = p.slots;
    if (a.op === "goal") {
      if (Object.values(p.attempts ?? {}).some(m => m.started)) return p;
      const goal = a.goal.slice(0, MAX_GOAL + 1);
      return { ...next, goal, slots: slots?.map(s => changeGoal(s, p.goal, goal)), revision, suggested: undefined };
    }
    if (!slots) return p;
    if (a.op === "reset") return p.pop !== "reset" ? p : { open: true, goal: "", server: p.server, checks: p.checks, editor: revision, revision };
    if (a.op === "fields") return { ...next, ...a.patch };
    if (a.op === "menu") return { ...next, pop: a.pop, selected: a.id ?? p.selected, customName: "", profile: undefined };
    if (a.op === "select") return { ...next, selected: a.id, pop: undefined };
    const keepOrder = a.op === "toggle" || (a.op === "patch" && a.patch.name === undefined);
    const changed = { ...next, revision, template: keepOrder ? p.template : undefined, pop: typing ? p.pop : undefined, suggested: a.op === "toggle" ? p.suggested : undefined };
    if (a.op === "duplicate" || a.op === "add") {
      if (slots.length >= MAX_SLOTS) return { ...p, notice: "Up to " + MAX_SLOTS + " roles per plan" };
      const base = a.op === "add" ? added : slots.find(s => s.id === a.id);
      if (!base) return p;
      const name = a.op === "add" && a.name ? a.name : base.name || base.role;
      if (!validName(name)) return { ...p, notice: "Invalid name" };
      const member = { ...base, name: unique(name, slots), id: revision, skipped: base.role === "Builder" || base.skipped };
      return { ...changed, slots: [...slots, member], selected: member.id };
    }
    const s = slots.find(m => m.id === a.id);
    if (!s || p.attempts?.[s.id]?.started) return p;
    if (a.op === "remove") {
      const keep = slots.filter(m => m !== s);
      const attempts = { ...p.attempts };
      delete attempts[s.id];
      return { ...changed, slots: keep, selected: keep[0]?.id, attempts };
    }
    const patch = a.op === "patch" ? a.patch : { skipped: !s.skipped };
    const value = { ...s, ...patch, id: s.id, role: s.role };
    if (s.finalBrief !== undefined && patch.brief !== undefined) value.finalBrief = patch.brief;
    if (patch.agent) { value.report = false; value.model = "inherit"; }
    return { ...changed, slots: slots.map(m => m === s ? value : m), selected: s.id };
  });
}
