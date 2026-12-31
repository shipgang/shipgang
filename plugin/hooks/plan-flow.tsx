import type { EngineInterface, RenderInput, RenderNode } from "claude-code";
import type { Planner, PlanSlot, TeamSuggestion } from "../types";
import { clipLabel, ink, paneGrid } from "./appearance";
import { templateJobs, templates, type Template } from "./lineup";
import { clean } from "./model";

type Pane = RenderInput<"Pane">;
const EDGE_OVERHEAD = 6;
const DETAILED_EDGE = 40;

export function draftTemplate(p: Planner) {
  const template = templates.find(t => t.id === p.template);
  if (!template || !p.slots || p.suggested) return;
  const jobs = templateJobs(template);
  if (jobs.length === p.slots.length && p.slots.every((s, i) => s.name === jobs[i]!.name && s.role === jobs[i]!.role)) return template;
}

export function flowTitle(t: Template, tiny = false) {
  const parallel = t.stages.some(stage => stage.jobs.length > 1);
  const route = t.stages.map(stage => stage.jobs.map(job => tiny ? job.name.replace(/^Variant /, "").replace("Reviewer", "Review") : job.name).join(" + ")).join(" → ");
  return tiny ? route.replaceAll(" + ", "+").replaceAll(" → ", "→") + " · manual" : (parallel ? "Parallel: " : "In order: ") + route;
}

export function jobTitle(t: Template, seat: PlanSlot, n: number, width: number) {
  const job = templateJobs(t)[n];
  const text = seat.finalBrief ?? seat.brief;
  return clipLabel(job && text === job.brief ? job.purpose : clean(text.slice(0, width * 2)) || "Edit task", width);
}

export function stages($: EngineInterface, e: Pane, template: Template, spaced: boolean,
  render: (index: number) => RenderNode) {
  const { Box, Text } = $.ui.resolve(e);
  let index = 0;
  return template.stages.map((stage, i) => <Box key={stage.label} flexDirection="column" marginTop={spaced ? 1 : 0}>
    <Box backgroundColor={ink.surface} gap={1}>
      <Text bold color={ink.accent}>{i ? "↓ " : "  "}{i + 1}</Text><Text bold>{stage.label}</Text>
    </Box>
    {stage.jobs.map(() => render(index++))}
  </Box>);
}

// Preserve the proposal's slot numbers even when a Builder is off or names collide.
export function proposalRows({ slots, graph }: TeamSuggestion, width: number) {
  const label = (id: string, cells: number) => {
    if (id === "main") return "Main";
    const index = Number(id.slice(1));
    const tag = "#" + index;
    return width < DETAILED_EDGE ? tag : tag + " " + clipLabel(clean(slots[index - 1]?.name ?? ""), cells - tag.length - 1);
  };
  const links = [...graph.links.filter(l => l.from !== "main"), ...graph.links.filter(l => l.from === "main")];
  return links.map(({ from, to, kind }) => {
    const cells = Math.floor((width - EDGE_OVERHEAD - kind.length) / 2);
    return label(from, cells) + " → " + label(to, cells) + " · " + kind;
  });
}

export function allLinks($: EngineInterface, e: Pane, lines: string[], close: () => Promise<void>) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { inset } = paneGrid(e);
  const back = <Button plain key="flow-back" onPress={close}>‹ Plan</Button>;
  return <Box flexDirection="column" paddingX={inset}>
    <Box justifyContent="space-between">{back}<Text bold>Proposed flow</Text></Box>
    <Text dimColor>Manual · no auto-run</Text>
    {lines.map((line, i) => <Text key={String(i)}>{line}</Text>)}
    <Button plain key="flow-end" onPress={close}>‹ Plan</Button>
  </Box>;
}
