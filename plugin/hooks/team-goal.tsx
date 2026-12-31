import type { EngineInterface, RenderInput } from "claude-code";
import type { Planner } from "../types";
import { clipLabel, ink, paneGrid, primaryAction } from "./appearance";
import { focusField } from "./form-focus";
import { beginPlan, editLineup, templateJobs, templates } from "./lineup";
import { flowTitle, proposalRows, stages } from "./plan-flow";
import { askTeam } from "./proposal";
import { MAX_GOAL, updatePlan, validBrief } from "./plan-state";
import { revise, suggest } from "./planner";
import { navigate } from "./peers";
import { enterTeam, getTeam, go } from "./team-state";
import { refresh } from "./activity";

export async function planning($: EngineInterface, focus = true) {
  await navigate($, { page: "team", board: false, peer: "" });
  const editor = crypto.randomUUID();
  const p = await updatePlan($, state => ({ ...state, open: true, offer: undefined, inventory: false, editor }));
  if (focus && !p.slots && !p.request && !p.proposal && !p.uncertain && !p.templates) await focusField($, "map-goal");
  await refresh($);
  if (!p.busy && !p.uncertain && !p.request && !p.checkingClis) await suggest($);
}

// The Board already says what a worker is doing, so its row opens the task, or Workers when it has none.
export async function boardWorker($: EngineInterface, task?: number) {
  const ui = await getTeam($);
  if (ui.form || ui.busy || ui.pendingReceipt || ui.uncertain || ui.workerChoice) {
    $.ui.toast("Finish the open Board action first");
    return;
  }
  await navigate($, { page: "team", board: true, peer: "" });
  await go($, task ? { tab: "board", id: task } : { tab: "workers" }, [], task ? { query: { tab: "workers" }, offsets: [] } : undefined);
}

export async function boardPage($: EngineInterface, inbox = false) {
  await navigate($, { page: "team", board: true, peer: "" });
  await enterTeam($, inbox);
}

const NARROW = 40;
const FIXED_ROWS = 7;
const INLINE_COST_WIDTH = " Ask Claude to plan ›  Draft only · may cost".length;
const GOAL_GAP = 5;
const PREVIEW_CONTROLS = 6;
const REVIEW_NOTE = 8;
const MAX_GOAL_ROWS = 6;
export async function teamGoal($: EngineInterface, e: RenderInput<"Pane">, p: Planner) {
  const { Box, Button, Text, Input } = $.ui.resolve(e);
  const { scroll } = e.props;
  const { inset, width, field } = paneGrid(e);
  const available = scroll.bodyRows - FIXED_ROWS - templates.length;
  const short = width < NARROW || available < 0;
  const inlineCost = !short && !p.notice && width >= INLINE_COST_WIDTH;
  const spare = short ? 0 : available + Number(inlineCost);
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
  const cards = templates.map(t => <Button plain key={"template:" + t.id} onPress={() => choose(t.id)}>
    <Text color={ink.focus}>{short ? t.title : clipLabel(t.title + " · " + t.hint, width - 3)} ›</Text>
  </Button>);
  if (templatesOnly) return <Box flexDirection="column" paddingX={inset}><Button plain key="templates-back" onPress={() => revise($, { templates: false })}>‹ Goal</Button>{cards}</Box>;
  const action = short ? "Plan with Claude" : "Ask Claude to plan";
  const submit = async () => {
    if (!ready) return focusField($, "map-goal");
    if (selected) return choose(selected.id);
    await askTeam($, p);
  };
  if (selected) {
    const jobs = templateJobs(selected);
    const room = scroll.bodyRows;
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
    <Box paddingX={inset} justifyContent="space-between">
      <Button plain key="open-board" onPress={() => boardPage($)}>‹ Board</Button>
      {!short && <Text bold>Plan roles</Text>}
      <Button plain key="inventory" onPress={() => revise($, { inventory: true })}>{p.checkingClis ? "Checking…" : "CLIs ›"}</Button>
    </Box>
    <Box flexDirection="column" backgroundColor={ink.surface} marginTop={spare >= GOAL_GAP ? 1 : 0} marginBottom={spare >= 3 ? 1 : 0}>
      <Input key="map-goal" label={field("Goal")} value={p.goal} placeholder={short ? "Team goal" : "What should the team achieve?"}
        autoFocus rows={short ? 1 : 2 + Math.min(MAX_GOAL_ROWS - 2, Math.max(0, spare - REVIEW_NOTE))} onInput={goal} onSubmit={goal} submitLabel={short ? "" : "edit"} />
    </Box>
    <Box flexDirection="column" paddingX={inset}>
      <Box gap={short || width === INLINE_COST_WIDTH ? 1 : 2} justifyContent={short ? "space-between" : "flex-start"}>
        <Button plain key="ask-team" onPress={submit}>
          <Text {...(ready ? primaryAction : { bold: true, color: ready ? ink.focus : ink.quiet, backgroundColor: ink.muted })}>{short ? action : " " + action + " › "}</Text>
        </Button>
        {!short && <Text dimColor>{inlineCost ? "Draft only · may cost" : "Draft only"}</Text>}
      </Box>
      {!inlineCost && <Text wrap="truncate-end" color={p.notice ? "warning" : ink.quiet}>{p.notice || (short ? "Draft only · may cost" : "Uses main chat · may cost money")}</Text>}
      {short ? <Button plain key="templates" onPress={() => revise($, { templates: true })}>Templates ›</Button>
        : <Box flexDirection="column" marginTop={spare > 0 ? 1 : 0}>
          <Text bold>Or start from a template</Text>
          {cards}
          {spare >= REVIEW_NOTE && <Box marginTop={1}><Text dimColor>Start each role separately. No auto-run.</Text></Box>}
        </Box>}
    </Box>
  </Box>;
}
