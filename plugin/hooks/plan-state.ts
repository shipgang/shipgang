import { atom, read, update, type EngineInterface } from "claude-code";
import type { Planner, PlanSlot, Specialist, TeamRole, View } from "../types";
import { hiddenCharacters } from "../shared/characters";
import { MAX_MESSAGE } from "../shared/limits";

const initial: Planner = { open: false, goal: "" };
const plan = atom({ plugin: "shipgang", key: "planner" } as const, initial, { shape: "plan-1" });
export const MAX_SLOTS = 12;
export const MAX_GOAL = 4000;
export const MAX_NAME = 24;
export function updatePlan($: EngineInterface, change: (p: Planner) => Planner) { return update($, plan, change); }
export const preferences: Record<TeamRole, Specialist[]> = {
  Builder: ["claude"], Reviewer: ["codex", "claude", "grok"], Researcher: ["grok", "claude", "codex"], Analyst: ["claude", "grok", "codex"],
};
const instructions: Record<TeamRole, string> = {
  Builder: "Implement in your assigned worktree only. Report changed files, tests to run and remaining risks. Do not publish.",
  Reviewer: "Independently review the current project. Report concrete regressions, severity and file:line evidence. Do not edit files.",
  Researcher: "Research options and trade-offs. Cite primary sources and note uncertainties. Do not edit files or share private data.",
  Analyst: "Inspect project sources independently. Cite relevant files and identify gaps. Do not edit files.",
};
export function getPlan($: EngineInterface) { return read($, plan); }
export const validBrief = (s: string) => !!s.trim() && s.length <= MAX_MESSAGE && !hiddenCharacters(s) && !/(?!\n)\p{Cc}/u.test(s);

export const validName = (name: string) => validBrief(name) && name.length <= MAX_NAME && !name.includes("\n");
export function slot(role: TeamRole, name = String(role), brief = instructions[role]): PlanSlot {
  return { id: crypto.randomUUID(), name, role, brief, model: "inherit", skipped: role === "Builder" };
}
export function lineup(p: Planner, view: View) {
  const found = (agent: Specialist) => agent === "claude" ? view.graph?.background === true
    : !!p.server && view.manager?.server === p.server && view.manager.catalog.some(v => v.agent === agent)
      && p.checks?.some(c => c.agent === agent && c.status === "found");
  const members = (p.slots ?? []).map(s => {
    const candidates = preferences[s.role].filter(found);
    const started = p.attempts?.[s.id];
    const agent = started?.started ? started.agent : s.skipped ? undefined : s.agent ? candidates.find(v => v === s.agent) : candidates[0];
    return { ...s, agent, candidates };
  });
  return { members };
}
