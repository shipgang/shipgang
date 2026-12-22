import type { EngineInterface, RenderInput } from "claude-code";
import type { Planner } from "../types";
import { ink, paneGrid, primaryAction } from "./appearance";
import { focusField } from "./form-focus";
import { beginPlan, editLineup, templateJobs, templates } from "./lineup";
import { flowTitle, proposalRows, stages } from "./plan-flow";
import { askTeam } from "./proposal";
import { MAX_GOAL, updatePlan, validBrief } from "./plan-state";
import { revise, suggest } from "./planner";
import { navigate } from "./peers";
import { enterTeam } from "./team-state";
import { mapChange } from "./map-state";
import { refresh } from "./activity";

export async function planning($: EngineInterface, focus = true) {
  await mapChange($, { menu: false, detail: false, list: false });
  await navigate($, { page: "team", board: false, peer: "" });
  const editor = crypto.randomUUID();
  const p = await updatePlan($, state => ({ ...state, open: true, offer: undefined, inventory: false, editor }));
  if (focus && !p.slots && !p.request && !p.proposal && !p.uncertain && !p.templates && !p.sources) await focusField($, "map-goal");
  await refresh($);
  if (!p.busy && !p.uncertain && !p.request && !p.checkingClis) await suggest($);
}

export async function boardPage($: EngineInterface, inbox = false) {
  await mapChange($, { menu: false });
  await navigate($, { page: "team", board: true, peer: "" });
  await enterTeam($, inbox);
}

const NARROW = 40;
const FIXED_ROWS = 7;
const INLINE_COST_WIDTH = " Ask Claude to plan ›  Draft only · may cost".length;
const CARD_DETAIL_GAPS = 4;
const GOAL_GAP = 5;
const PREVIEW_CONTROLS = 6;
const SOURCE_NOTE = 6;
const REVIEW_NOTE = 8;
const MAX_GOAL_ROWS = 6;
export async function teamGoal($: EngineInterface, e: RenderInput<"Pane">, p: Planner) {
  const { Box, Button, Text, Input, Link } = $.ui.resolve(e);
  const { scroll, placement, isFocused } = e.props;
  const { inset, width, field } = paneGrid(e);
  const available = scroll.bodyRows - (placement === "dock" ? 2 : 1) - FIXED_ROWS;
  const gaps = templates.length - 1;
  const short = width < NARROW || available < 2 * templates.length + gaps;
  const inlineCost = !short && !p.template && !p.notice && width >= INLINE_COST_WIDTH;
  const extra = available + Number(inlineCost) - gaps - 2 * templates.length;
  const full = !short && extra >= templates.length + CARD_DETAIL_GAPS;
  const spare = short ? 0 : extra - (full ? templates.length : 0);
  const ready = validBrief(p.goal) && p.goal.length <= MAX_GOAL;
  const cancel = async () => {
    const editor = crypto.randomUUID();
    await updatePlan($, now => now.editor === p.editor ? { ...now, request: undefined, proposal: undefined, editor,
      notice: p.request ? "Ticket closed · check chat before retry" : "" } : now);
    await focusField($, "map-goal");
  };
  if (p.request) return <Box flexDirection="column" paddingX={inset}>
    <Text bold>{p.request.expires <= await $.clock.now() ? "Proposal expired" : p.notice || "Waiting for Claude…"}</Text>
    <Text dimColor>Check main chat. Closing this ticket won't stop a turn.</Text>
    <Button plain key="plan-cancel" onPress={cancel}>Close ticket</Button>
  </Box>;
  if (p.proposal) return <Box flexDirection="column" paddingX={inset}>
    <Text bold color={ink.accent}>Claude proposal · not started</Text>
    <Text>{p.goal}</Text>
    {p.proposal.slots.map((s, i) => <Box flexDirection="column" key={s.id} marginTop={short ? 0 : 1}>
      <Text bold>#{i + 1} · {s.name} · {s.role} / {s.agent}</Text><Text>{s.brief}</Text>
    </Box>)}
    <Text bold>Proposed flow · no dispatch</Text>
    {proposalRows(p.proposal, width).map((line, i) => <Text key={String(i)}>{line}</Text>)}
    <Text dimColor>Edit roles before running. Builders start off.</Text>
    <Box justifyContent="space-between"><Button plain key="discard-proposal" onPress={cancel}>Discard</Button>
      <Button plain key="apply-proposal" onPress={() => beginPlan($, p, "proposal")}><Text bold color={ink.accent}>Edit this draft ›</Text></Button></Box>
  </Box>;
  const goal = (value: string) => editLineup($, p, { op: "goal", goal: value });
  const choose = async (id: string) => {
    await beginPlan($, p, id);
    if (!ready) await focusField($, "map-goal");
  };
  const selected = templates.find(t => t.id === p.template);
  const templatesOnly = short && p.templates;
  if (p.sources) return <Box flexDirection="column" paddingX={inset}>
    <Button plain key="sources-back" onPress={() => revise($, { sources: false })}>‹ Templates</Button>
    <Text dimColor>ShipGang adaptations · not official lineups</Text>
    {templates.map(t => <Box key={t.id} flexDirection="column" marginTop={1}>
      <Text bold>{t.title} · {t.author}</Text><Link href={t.source} />
    </Box>)}
  </Box>;
  const showSources = () => revise($, { sources: true });
  const sources = <Button plain key="sources" onPress={showSources}><Text color={ink.focus}>Sources ↗</Text></Button>;
  const cards = templates.map((t, index) => <Box key={t.id} flexDirection="column" backgroundColor={ink.surface}
    paddingX={short ? 0 : 1} marginTop={!short && (index > 0 || spare >= 4) ? 1 : 0}>
    <Box justifyContent="space-between">
      <Button plain key={"template:" + t.id} onPress={() => choose(t.id)}><Text bold>{t.title}</Text></Button>
      {!short && <Button plain key={"source:" + t.id} onPress={showSources}><Text color={ink.focus}>{t.author} ↗</Text></Button>}
    </Box>
    {full && <Text dimColor>{t.description}</Text>}
    {short ? <Text dimColor>{t.author}</Text> : <Button plain key={"lineup:" + t.id} onPress={() => choose(t.id)}><Text color={ink.focus}>{t.hint} ›</Text></Button>}
  </Box>);
  if (templatesOnly) return <Box flexDirection="column" paddingX={inset}><Button plain key="templates-back" onPress={() => revise($, { templates: false })}>‹ Goal</Button>{cards}{sources}</Box>;
  const board = <Button plain key="open-board" onPress={() => boardPage($)}>Task board ›</Button>;
  const manual = <Button plain key="manual-team" onPress={() => choose("manual")}><Text color={ink.focus}>{short ? "Manual" : "Build manually ›"}</Text></Button>;
  const action = p.template ? "Build manually" : short ? "Ask Claude" : "Ask Claude to plan";
  const submit = async () => {
    if (!ready) return focusField($, "map-goal");
    if (p.template) return choose(p.template);
    await askTeam($, p);
  };
  if (selected) {
    const jobs = templateJobs(selected);
    const room = available + FIXED_ROWS;
    const expanded = width >= NARROW && room >= PREVIEW_CONTROLS + 2 * jobs.length + selected.stages.length;
    const spaced = expanded && room >= PREVIEW_CONTROLS + 2 + 2 * (jobs.length + selected.stages.length);
    const gap = spaced ? 1 : 0;
    return <Box flexDirection="column">
      <Box paddingX={inset} justifyContent="space-between">
        <Text bold>{selected.title}</Text><Button plain key="cancel-template" onPress={() => revise($, { template: undefined, notice: "" })}>‹ Back</Button>
      </Box>
      <Box paddingX={inset} flexDirection="column">
        <Text bold color={ink.focus}>{flowTitle(selected, !expanded)}</Text>
        {expanded && stages($, e, selected, spaced, i => {
          const job = jobs[i]!;
          return <Box flexDirection="column" key={job.name}>
            <Box justifyContent="space-between"><Text bold>   {job.name} · {job.role}</Text><Text dimColor>{job.role === "Builder" ? "Worktree · off" : "Read-only"}</Text></Box>
            <Text wrap="truncate-end">   {width >= job.brief.length + 3 ? job.brief : job.purpose}</Text>
          </Box>;
        })}
      </Box>
      <Box backgroundColor={ink.surface} marginTop={gap} marginBottom={gap}>
        <Input key="map-goal" label={field("Goal")} value={p.goal} placeholder="Team goal" autoFocus rows={expanded ? 2 : 1} onInput={goal} onSubmit={goal} submitLabel="edit" />
      </Box>
      <Box justifyContent="space-between" paddingX={inset}>
        <Button plain key="use-template" onPress={submit}><Text bold color={ready ? ink.focus : ink.quiet}>{expanded ? "Edit team draft ›" : "Draft ›"}</Text></Button>
        <Box flexShrink={1}><Text wrap="truncate-end" color={p.notice ? "warning" : ink.quiet}>{p.notice || (ready ? "No auto-run" : "Enter a goal")}</Text></Box>
      </Box>
    </Box>;
  }
  return <Box flexDirection="column">
    {!short && <Box paddingX={inset} justifyContent="space-between"><Text bold>Plan roles</Text>{p.template !== "manual" && manual}</Box>}
    <Box flexDirection="column" backgroundColor={ink.surface} marginTop={spare >= GOAL_GAP ? 1 : 0} marginBottom={spare >= 3 ? 1 : 0}>
      <Input key="map-goal" label={inset ? field(p.goal && !isFocused ? "Click Goal" : "Goal") : undefined} value={p.goal} placeholder={isFocused ? "What should the team achieve?" : "Click to type"}
        autoFocus rows={short ? 1 : 2 + Math.min(MAX_GOAL_ROWS - 2, Math.max(0, spare - REVIEW_NOTE))} onInput={goal} onSubmit={goal} submitLabel="edit" />
    </Box>
    <Box flexDirection="column" paddingX={inset}>
      <Box gap={short || width === INLINE_COST_WIDTH ? 1 : 2} justifyContent={short ? "space-between" : "flex-start"}>
        <Button plain key={p.template ? "use-template" : "ask-team"} onPress={submit}>
          <Text {...(ready && !p.template ? primaryAction : { bold: true, color: ready ? ink.focus : ink.quiet, backgroundColor: ink.muted })}>{short ? action : " " + action + " › "}</Text>
        </Button>
        {p.template ? <Button plain key="cancel-template" onPress={() => revise($, { template: undefined, notice: "" })}><Text color={ink.focus}>Back</Text></Button>
          : short ? manual : <Text dimColor>{inlineCost ? "Draft only · may cost" : "Draft only"}</Text>}
      </Box>
      {!inlineCost && <Text wrap="truncate-end" color={p.notice ? "warning" : ink.quiet}>{p.notice || (p.template ? ready ? "Local draft · no agents start" : "Enter a goal to continue" : short ? "Chat · paid · draft only" : "Uses main chat · may cost money")}</Text>}
      {short ? <Box justifyContent="space-between"><Button plain key="templates" onPress={() => revise($, { templates: true })}>Templates</Button>{board}</Box>
        : <Box flexDirection="column" marginTop={spare > 0 ? 1 : 0}>
          <Box justifyContent="space-between"><Text bold>Start from a template</Text><Text dimColor>Draft only</Text></Box>
          {spare >= SOURCE_NOTE && <Text dimColor>Adapted from X · click a title to edit</Text>}
          {cards}
          {spare >= REVIEW_NOTE && <Box marginTop={1}><Text dimColor>Start each role separately. No auto-run.</Text></Box>}
          <Box gap={1} justifyContent="space-between" marginTop={spare >= 2 ? 1 : 0}>
            {board}{sources}<Button plain key="inventory" onPress={() => revise($, { inventory: true })}>{p.checkingClis ? "Checking…" : "CLIs ›"}</Button>
          </Box>
        </Box>}
    </Box>
  </Box>;
}
