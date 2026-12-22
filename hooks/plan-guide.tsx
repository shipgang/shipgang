import type { EngineInterface, RenderInput } from "claude-code";
import type { Planner, PlanSlot } from "../types";
import { clipLabel, ink, paneGrid } from "./appearance";
import { proposalStart } from "./lineup";
import { draftTemplate } from "./plan-flow";
import { clean } from "./model";

type Pane = RenderInput<"Pane">;
const FULL_TITLE = 59;
const ROLE_LABEL = 12;
const EDGE_LABEL = 9;
const GUIDE_ROWS = 20;
const SHORT_GUIDE = 14;
const GUIDE_WIDTH = 40;
const GUIDE_FIXED_ROWS = 10;
const GENERIC = {
  title: "Team", order: "Choose a role and edit its brief.", handoff: "Pass results to the next role yourself.",
};

function workflow(p: Planner) {
  if (!p.suggested || !p.slots) return draftTemplate(p) ?? GENERIC;
  const first = proposalStart(p.suggested);
  const source = p.slots[first];
  if (!source) return GENERIC;
  const edge = p.suggested.links.find(l => l.from === "n" + (first + 1));
  const to = edge && Number(edge.to.slice(1));
  const target = to && p.slots[to - 1];
  return { title: "Claude plan", order: "Suggested first: #" + (first + 1) + " " + clipLabel(clean(source.name), ROLE_LABEL),
    handoff: target && edge ? "Manual: #" + (first + 1) + " → #" + to + " " + clipLabel(clean(target.name), EDGE_LABEL) + " · " + edge.kind
      : "Start each role yourself." };
}

export function planGuide(p: Planner, width: number) {
  const steps = workflow(p);
  const started = (p.slots ?? []).filter(s => p.attempts?.[s.id]?.started).length;
  const title = width >= FULL_TITLE ? steps.title + " · " : "";
  const heading = title + (started ? started + " started" : "Draft · 0 started");
  return { heading, steps, started };
}

export function roleAction(seat: PlanSlot, index: number) {
  const name = clean(seat.name) || seat.role;
  return clipLabel(name, ROLE_LABEL) === name ? name : "#" + (index + 1);
}

export function runGuide($: EngineInterface, e: Pane, p: Planner, close: () => Promise<void>, select: (id: string) => Promise<void>, reset: () => Promise<void>) {
  const { Box, Text, Button } = $.ui.resolve(e);
  const { inset, width } = paneGrid(e);
  const { heading, steps } = planGuide(p, width);
  const rows = e.props.scroll.bodyRows;
  const back = <Button plain key="guide-back" onPress={close}>‹ Plan</Button>;
  if (rows < SHORT_GUIDE || width < GUIDE_WIDTH) return <Box flexDirection="column">
    <Box justifyContent="space-between">{back}<Button plain key="map-back" onPress={reset}>New plan</Button></Box>
    <Text>Enable if off</Text>
    <Text>Edit brief → Review</Text>
    <Text>Check access → Run</Text>
    <Text>One role. No auto-run.</Text>
  </Box>;
  const gap = rows >= GUIDE_ROWS ? inset : 0;
  const room = rows - (e.props.placement === "dock" ? 2 : 1) - GUIDE_FIXED_ROWS - inset - 2 * gap;
  const shortcuts = p.slots && p.slots.length <= room;
  return <Box flexDirection="column" paddingX={inset}>
    <Box justifyContent="space-between">{back}<Text bold>How to run</Text></Box>
    <Box marginTop={gap}><Text bold color={ink.accent}>{heading}</Text></Box>
    <Text>1. Select a role. Enable it if off.</Text>
    <Text>2. Edit its brief, then click Review.</Text>
    <Text>3. Preview access. Run starts one role.</Text>
    <Box marginTop={inset}><Text bold>{steps.title} · suggested order</Text></Box>
    <Text>{steps.order}</Text>
    <Text>{steps.handoff}</Text>
    <Text dimColor>Results: Claude → /tasks · ACP → Sessions</Text>
    {shortcuts ? <Box marginTop={gap}><Text bold>Go to role</Text></Box> : <Text dimColor>Return to Plan to select a role.</Text>}
    {shortcuts && p.slots?.map((s, i) => <Button plain key={"guide-role:" + i} onPress={() => select(s.id)}>
      <Text color={ink.focus}>#{i + 1} {clipLabel(clean(s.name) || s.role, width - ROLE_LABEL)} ›</Text>
    </Button>)}
  </Box>;
}
