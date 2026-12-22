import type { EngineInterface, RenderInput } from "claude-code";
import type { Planner, PlanSlot, Specialist, TeamRole, View } from "../types";
import { MAX_MESSAGE } from "../shared/limits";
import { clipLabel, ink, paneGrid, primaryAction } from "./appearance";
import { permissionLines } from "./composer";
import { readWithDeadline, singleRead } from "./deadline";
import { onMap } from "./inbox";
import { allLinks, draftTemplate, flowTitle, jobTitle, proposalRows, stages } from "./plan-flow";
import { planGuide, roleAction, runGuide } from "./plan-guide";
import { boardPage } from "./team-goal";
import { focusField } from "./form-focus";
import { editLineup, insertRole } from "./lineup";
import { MAP_MS } from "./map-data";
import { DRAFT_ONLY_ROWS } from "./map-layout";
import { mapChange } from "./map-state";
import { clean, quotedPath } from "./model";
import { elevated, permissionMode } from "./native";
import { MAX_GOAL, MAX_NAME, MAX_SLOTS, validBrief, validName } from "./plan-state";
import { lineup, prepareMember, revise, suggest } from "./planner";

type Pane = RenderInput<"Pane">;
type Seat = ReturnType<typeof lineup>["members"][number];
const ROLES: TeamRole[] = ["Builder", "Reviewer", "Researcher", "Analyst"];
const MODELS: PlanSlot["model"][] = ["inherit", "opus", "sonnet", "haiku"];
const names: Record<Specialist, string> = { claude: "Claude", codex: "Codex", grok: "Grok" };
const GRID_WIDTH = 40;
const FIXED_ROWS = 8;
const MIN_BRIEF_ROWS = 2;
const MAX_VISIBLE_BEFORE_HEADER = 3;
const AGENT_WIDTH = 9;
const ACCESS_WIDTH = 13;
const FOOTER_GAP = 5;
const TEMPLATE_NAME = 12;
const FULL_HEADER = 59;
const GAP_BUDGET = 6;
const MAX_BRIEF_ROWS = 7;
const STATE_WIDTH = 7;
const CHECK_WIDTH = 4;
const SUMMARY_GAP = 5;
const modeRead = singleRead();

function problem(m: Seat, goal: string) {
  if (!validName(m.name)) return "Invalid name · 24 max";
  if (m.finalBrief !== undefined) return validBrief(m.finalBrief) ? "" : "Invalid final task · " + MAX_MESSAGE + " max";
  if (!validBrief(m.brief)) return "Invalid brief · " + MAX_MESSAGE + " max";
  return m.brief.length + "\n\nGoal: ".length + goal.length > MAX_MESSAGE ? "Shorten goal and brief · " + MAX_MESSAGE + " total" : "";
}

function policy(role: TeamRole, agent: Specialist | undefined, mark: string) {
  if (!agent) return role === "Builder" ? "Claude background unavailable" : "Missing · choose an agent or skip";
  if (agent === "codex") return "Read-only · npx download possible";
  if (agent === "grok") return "Read-only sandbox · network allowed";
  return (mark === "?" ? "? Mode unknown" : mark ? "! Elevated" : "Background") + (role === "Builder" ? " · new Git worktree" : " · read tools only");
}

function addForm($: EngineInterface, e: Pane, p: Planner, small: boolean) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const { inset, field } = paneGrid(e);
  const profile = p.profile ?? "Researcher";
  const name = p.customName ?? "";
  const edit = (customName: string) => editLineup($, p, { op: "fields", patch: { customName: customName.slice(0, MAX_NAME + 1) } });
  const choose = (role: TeamRole) => editLineup($, p, { op: "fields", patch: { profile: role } });
  const add = async (role: TeamRole, custom?: string) => {
    const added = await insertRole($, p, { op: "add", role, name: custom });
    if (added && !small) await focusField($, "role-brief:" + added);
  };
  const cancel = <Button plain key="cancel-add" onPress={() => editLineup($, p, { op: "menu", pop: undefined })}>{small ? "Back" : "Cancel"}</Button>;
  const presets = ROLES.map(role => <Button plain key={"add:" + role} onPress={() => add(role)}>{role}</Button>);
  const custom = <Input key="custom-name" label={field("Custom")} value={name} placeholder="Role name" submitLabel="edit" onInput={edit} onSubmit={edit} />;
  const save = !validName(name)
    ? <Text color={name ? "warning" : ink.quiet}>{name ? small ? "Invalid" : "Invalid name · 24 max" : "Name?"}</Text>
    : <Button plain key="add:custom" onPress={() => add(profile, name.trim())}><Text bold color={ink.accent}>{small ? "Add" : "Add custom role"}</Text></Button>;
  if (small) return <Box flexDirection="column">
    <Box justifyContent="space-between">{cancel}{presets.slice(0, 2)}</Box>
    <Box justifyContent="space-between">{presets.slice(2)}</Box>
    {custom}
    <Box justifyContent="space-between"><Button plain key="profile-next" onPress={() => choose(ROLES[(ROLES.indexOf(profile) + 1) % ROLES.length]!)}>As {profile} ▸</Button>{save}</Box>
    {p.notice && <Text color="warning">{p.notice}</Text>}
  </Box>;
  return <Box flexDirection="column">
    <Box paddingX={inset} justifyContent="space-between"><Text bold>Add role</Text>{cancel}</Box>
    <Box paddingX={inset} marginTop={inset} gap={2} flexWrap="wrap">{presets}</Box>
    <Box marginTop={1} backgroundColor={ink.surface}>{custom}</Box>
    <Box flexDirection="column" marginTop={inset} paddingX={inset}>
      <Text dimColor>Use access profile</Text>
      <Box justifyContent="space-between">{ROLES.map(role => <Button plain key={"profile:" + role} onPress={() => choose(role)}>
        <Text bold={profile === role} color={profile === role ? ink.focus : "text"}>{profile === role ? "● " : ""}{role}</Text></Button>)}</Box>
      <Text color={profile === "Builder" ? "warning" : ink.quiet}>{profile === "Builder" ? "Claude only · new Git worktree · off" : "Project read-only"}</Text>
      {p.notice && <Text color="warning">{p.notice}</Text>}
      <Box marginTop={inset}>{save}</Box>
    </Box>
  </Box>;
}

export async function proposed($: EngineInterface, e: Pane, p: Planner, view: View) {
  const { Box, Button, Text, Input } = $.ui.resolve(e);
  const { members } = lineup(p, view);
  const seat = members.find(m => m.id === p.selected) ?? members[0];
  const { scroll, placement } = e.props;
  const { inset, width, field } = paneGrid(e);
  const rows = scroll.bodyRows - (scroll.bodyRows <= DRAFT_ONLY_ROWS ? 0 : placement === "dock" ? 2 : 1);
  const small = width < GRID_WIDTH || rows < FIXED_ROWS + 4;
  const { heading, started } = planGuide(p, width);
  const template = draftTemplate(p);
  const compactHeader = template && !small && width < FULL_HEADER;
  const links = p.suggested && p.slots && p.suggested.nodes.length === members.length + 1
    ? proposalRows({ slots: p.slots, graph: p.suggested }, width) : [];
  const validGoal = validBrief(p.goal) && p.goal.length <= MAX_GOAL;
  const menu = async (pop?: Planner["pop"], id?: string, field?: string) => {
    await editLineup($, p, { op: "menu", pop, id });
    if (field) await focusField($, field);
  };
  const close = () => menu();
  if (p.pop === "flow") return allLinks($, e, links, close);
  if (p.pop === "guide") return runGuide($, e, p, close, id => editLineup($, p, { op: "select", id }), () => menu("reset"));
  if (p.pop === "reset") return <Box flexDirection="column" paddingX={inset}>
    <Text color="warning" bold>Discard this plan?</Text>
    <Text>Sessions stay open.</Text>
    <Box justifyContent="space-between"><Button plain key="keep-plan" onPress={close}>Keep</Button>
      <Button plain key="reset-plan" onPress={async () => { await editLineup($, p, { op: "reset" }); await focusField($, "map-goal"); }}>Discard plan</Button></Box>
  </Box>;
  if (p.pop === "goal" && !started) {
    const goal = (text: string) => editLineup($, p, { op: "goal", goal: text.slice(0, MAX_GOAL + 1) });
    return <Box flexDirection="column">
      <Box paddingX={inset} marginBottom={inset} justifyContent="space-between"><Text bold>Edit team goal</Text><Button plain key="goal-done" onPress={close}>Done</Button></Box>
      <Input key="map-goal" label={field("Goal")} value={p.goal} rows={2} submitLabel="edit" onInput={goal} onSubmit={goal} />
      <Box paddingX={inset} marginTop={inset}>{validGoal ? <Text dimColor>Goal follows each brief</Text> : <Text color="warning">Invalid goal · 4000 max</Text>}</Box>
    </Box>;
  }
  if (p.pop === "add") return addForm($, e, p, small);
  const board = <Button plain key="open-board" onPress={() => boardPage($)}>Board ›</Button>;
  const back = <Button plain key="map-back" onPress={() => menu("reset")}><Text color={ink.focus}>{small ? "‹ Team" : "New plan"}</Text></Button>;
  const check = <Button plain key="inventory" onPress={() => revise($, { inventory: true })}>CLIs ›</Button>;
  const retry = !p.checkingClis && <Button plain key="suggest-team" onPress={() => suggest($)}>Recheck</Button>;
  const full = members.length >= MAX_SLOTS;
  const add = full ? <Text dimColor>{MAX_SLOTS} max</Text> : <Button plain key="add-role" onPress={() => menu("add", undefined, "custom-name")}><Text color={ink.focus}>{small ? "+Add" : "+ Add role"}</Text></Button>;
  const goal = !started && <Button plain key="edit-goal" onPress={() => menu("goal", undefined, "map-goal")}><Text color={ink.focus}>{small ? "Goal" : "Edit goal"}</Text></Button>;
  const tabs = scroll.bodyRows <= DRAFT_ONLY_ROWS && <Button plain key="plan-tabs" onPress={() => mapChange($, { menu: true })}>Tabs</Button>;
  const guide = <Button plain key="run-guide" onPress={() => menu("guide")}><Text color={ink.focus}>{small || compactHeader ? "Guide" : "How to run ›"}</Text></Button>;
  const header = small ? <Box justifyContent="space-between">{seat ? guide : back}{tabs || goal}{add}</Box>
    : compactHeader ? <Box justifyContent="space-between"><Text bold>{template.title} · {heading}</Text>{guide}</Box>
    : <Box justifyContent="space-between"><Text bold>{heading}</Text>{seat ? guide : back}</Box>;
  const preview = <Box gap={1} justifyContent="space-between"><Box flexShrink={1}><Text wrap="truncate-end">Goal: {clean(p.goal)}</Text></Box>{(!small || tabs) && goal}</Box>;
  const notice = p.checkingClis ? "Checking CLIs…" : p.notice || (!validGoal ? "Invalid goal · 4000 max" : p.checks && p.server !== view.manager?.server
    ? "ShipGang changed · recheck CLIs" : !p.checks ? "CLI check unavailable · recheck CLIs" : "");
  if (!seat) return <Box flexDirection="column" paddingX={inset}>
    {header}{preview}<Box justifyContent="space-between">{!small && add}<Text dimColor>Start with Add role.</Text></Box>
    <Box justifyContent="space-between">{small && check}{retry}</Box>
    {notice && <Text color="warning">{notice}</Text>}
  </Box>;

  const { id, role } = seat;
  const last = p.attempts?.[id];
  const locked = !!last?.started;
  const receipt = last?.instance && view.rows.find(r => r.instance === last.instance);
  const report = last?.report ? "Report · " + last.report : receipt && (receipt.reportFailed ? "Report failed" : typeof receipt.report === "string" && receipt.report ? "Report · " + quotedPath(receipt.report) : "");
  const key = last?.nativeKey ?? (last?.instance && "acp:" + last.instance);
  const locate = locked && key && <Button plain key="locate-role" onPress={() => onMap($, key)}>Show on Map ›</Button>;
  const builder = role === "Builder";
  const assigned = (m: Seat) => {
    if (!m.skipped || m.agent) return m.agent;
    const saved = p.slots?.find(s => s.id === m.id)?.agent;
    return saved ? m.candidates.find(a => a === saved) : m.candidates[0];
  };
  const agent = assigned(seat);
  const mode = members.some(m => assigned(m) === "claude")
    ? await readWithDeadline($, modeRead(() => permissionMode($)), MAP_MS).catch(() => undefined) : undefined;
  const mark = !mode ? "?" : elevated(mode) ? "!" : "";
  const warning = !locked && agent === "claude" && !!mark || builder && !seat.skipped;
  const access = policy(role, agent, locked ? "" : mark);
  const issue = problem(seat, p.goal);
  const notes = [report, last && "Last · " + last.agent + " · " + last.result, notice, issue].filter(Boolean).join("\n");
  const index = members.indexOf(seat);
  const select = (m: Seat) => editLineup($, p, { op: "select", id: m.id });
  const next = members.length > 1 && <Button plain key="next-seat" onPress={() => select(members[(index + 1) % members.length]!)}>{small ? "Next " + (index + 1) + "/" + members.length : "Next role ›"}</Button>;
  const toggle = (m: Seat) => editLineup($, p, { op: "toggle", id: m.id });
  const patch = (change: Partial<PlanSlot>) => editLineup($, p, { op: "patch", id, patch: change });
  const open = (pop: Planner["pop"], m = seat) => menu(m === seat && p.pop === pop ? undefined : pop, m.id);
  const vendors = p.pop === "vendor" && !locked && !builder && !p.checkingClis && <Box justifyContent="space-between">
    {seat.candidates.map(a => <Button plain key={"pick:" + a} onPress={() => a === agent ? close() : patch({ agent: a })}>
      <Text color={a === agent ? ink.focus : "text"}>{a === agent ? "● " : ""}{names[a]}</Text></Button>)}
    {!seat.candidates.length && <Text color="warning">No agents available</Text>}
  </Box>;
  const flow = links.length > 0 && <Button plain key="all-links" onPress={() => menu("flow")}>
    <Text color={ink.focus}>{small ? "Flow · " + links.length + " links ›" : "Proposed flow · " + links.length + " links · manual ›"}</Text>
  </Button>;
  function row(m: Seat, n: number, describe = false) {
    const active = m === seat;
    const inlineJob = template && !small && !describe;
    const nameWidth = inlineJob ? TEMPLATE_NAME : width - CHECK_WIDTH - AGENT_WIDTH - (small ? 0 : ACCESS_WIDTH + STATE_WIDTH);
    const jobWidth = width - CHECK_WIDTH - nameWidth - AGENT_WIDTH;
    const compactRow = small || inlineJob;
    const name = template && nameWidth < "Variant A".length + 2 ? m.name.replace(/^Variant /, "Alt ") : clean(m.name);
    const prefix = p.suggested ? "#" + (n + 1) + " " : "";
    const running = !!p.attempts?.[m.id]?.started;
    const vendor = assigned(m);
    const write = m.role === "Builder";
    const canPick = !running && !write && !p.checkingClis;
    const label = vendor ? names[vendor] : "Missing";
    const flag = !running && vendor === "claude" && mark || (write && !m.skipped ? "▲" : " ");
    const state = running ? "started" : m.skipped ? "off" : !vendor ? "missing" : !validGoal || (active ? issue : problem(m, p.goal)) ? "edit" : "enabled";
    const summaryWidth = width - CHECK_WIDTH - m.role.length - SUMMARY_GAP;
    const description = describe ? clean((m.finalBrief ?? m.brief).slice(0, width * 2)) || "Edit task" : "";
    return <Box flexDirection="column" key={m.id}>
      <Box backgroundColor={active ? ink.surface : undefined}>
        <Box width={CHECK_WIDTH}>{running ? <Text color={ink.running}>●</Text> : <Button plain key={"toggle:" + n} onPress={() => toggle(m)}>{m.skipped ? "[ ]" : "[x]"}</Button>}</Box>
        <Box width={nameWidth}><Button plain key={"seat:" + n} onPress={() => select(m)}>
          <Text bold={active} color={active ? "text" : m.skipped ? ink.quiet : "text"}>{active ? "›" : " "}{prefix}{clipLabel(name || m.role, nameWidth - 2 - prefix.length)}</Text>
        </Button></Box>
        {inlineJob && <Box width={jobWidth}><Button plain key={"summary:" + n} onPress={() => select(m)}>
          <Text>{jobTitle(template, m, n, jobWidth - 1)}</Text>
        </Button></Box>}
        <Box width={AGENT_WIDTH}>{canPick ? <Button plain key={"vendor:" + n} onPress={() => open("vendor", m)}>
          <Text color={!vendor || compactRow && flag !== " " ? "warning" : ink.focus}>{label}{compactRow && flag !== " " ? flag : " "}▾</Text></Button>
          : <Text color={vendor ? "text" : "warning"}>{label}{compactRow && flag !== " " ? " " + flag : ""}</Text>}</Box>
        {!compactRow && <Box width={ACCESS_WIDTH}><Text color={flag !== " " ? "warning" : ink.quiet}>{flag} {write ? "Worktree" : "Read-only"}</Text></Box>}
        {!compactRow && <Text color={running ? ink.running : !vendor && !m.skipped ? "warning" : ink.quiet}>{state}</Text>}
      </Box>
      {describe && <Box paddingLeft={CHECK_WIDTH + 1}>
        <Button plain key={"summary:" + n} onPress={() => select(m)}>
          <Text>{m.role} · {template && description.length > summaryWidth ? jobTitle(template, m, n, summaryWidth) : clipLabel(description, summaryWidth)}</Text>
        </Button>
      </Box>}
      {active && vendors}
    </Box>;
  }

  const native = agent === "claude";
  const canReport = !!agent && !builder;
  const model = native && !locked ? <Button plain key="role-model" onPress={() => open("model")}>{small ? "Model" : seat.model + " ▾"}</Button>
    : <Text dimColor>{native ? seat.model : canReport ? "CLI default" : "Unavailable"}</Text>;
  const output = canReport && !locked ? <Button plain key="role-output" onPress={() => open("output")}>{seat.report ? "Report" : "Reply"}{small ? "" : " ▾"}</Button>
    : <Text dimColor>{builder ? "Worktree" : canReport && seat.report ? "Report" : "Reply"}</Text>;
  const options = !locked && (p.pop === "model" && native ? <Box flexWrap="wrap" gap={1}>
    {MODELS.map(value => <Button plain key={"model:" + value} onPress={() => value === seat.model ? close() : patch({ model: value })}>
      <Text color={value === seat.model ? ink.focus : "text"}>{value === seat.model ? "● " : ""}{value}</Text></Button>)}
  </Box> : p.pop === "output" && canReport && <Box gap={2}>
    <Button plain key="output:report" onPress={() => patch({ report: true })}>Report</Button>
    <Button plain key="output:reply" onPress={() => patch({ report: false })}>Reply only</Button>
  </Box>);
  const actionName = roleAction(seat, index);
  const include = !locked && seat.skipped && <Button plain key="include-role" onPress={() => toggle(seat)}>
    {small ? "Enable" : <Text {...primaryAction}> Enable {actionName} </Text>}</Button>;
  const review = !locked && p.selected === id && !seat.skipped && seat.agent && validGoal && !issue && !p.checkingClis && !p.busy && !p.uncertain
    && <Button plain key="review-role" onPress={() => prepareMember($, p, id)}>
      {small ? <Text bold color={ink.accent}>Review</Text> : <Text {...primaryAction}> Review {actionName} › </Text>}</Button>;
  const duplicate = !locked && !full && <Button plain key="duplicate-role" onPress={async () => {
    const added = await insertRole($, p, { op: "duplicate", id });
    if (added && !small) await focusField($, "role-brief:" + added);
  }}><Text color={ink.focus}>{small ? "Duplicate" : "Duplicate +"}</Text></Button>;
  const remove = !locked && <Button plain key="remove-role" onPress={() => editLineup($, p, { op: "remove", id })}>Remove</Button>;
  const title = clean(seat.name) || role;
  const changeBrief = (text: string) => patch({ brief: text.slice(0, MAX_MESSAGE + 1) });
  const label = seat.finalBrief !== undefined ? "Full task" : "Brief";
  const brief = (height: number) => <Input key={"role-brief:" + id} label={field(e.props.isFocused ? label : "Click " + label)} value={seat.finalBrief ?? seat.brief} placeholder="Role brief" rows={height}
    autoFocus={p.pop !== "rename" || small ? true : undefined} submitLabel="edit" onInput={changeBrief} onSubmit={changeBrief} />;
  if (p.pop === "rename" && !locked) {
    const changeName = (name: string) => patch({ name: name.slice(0, MAX_NAME + 1) });
    return <Box flexDirection="column">
      <Box paddingX={inset} marginBottom={inset} justifyContent="space-between"><Button plain key="role-done" onPress={close}>Done</Button>{duplicate}{remove}</Box>
      <Input key="role-name" label={field("Name")} value={seat.name} placeholder={role} submitLabel="edit" onInput={changeName} onSubmit={changeName} />
      <Box flexDirection="column" marginTop={inset} backgroundColor={ink.surface}>{brief(small ? 2 : 3)}</Box>
      {(p.notice || issue) && <Box paddingX={inset}><Text color="warning">{p.notice || issue}</Text></Box>}
    </Box>;
  }
  const edit = !locked && <Button plain key="rename-role" onPress={() => menu("rename", id, small ? "role-brief:" + id : "role-name")}>{small ? "Edit" : "Rename"}</Button>;
  const info = (message: string) => <Button plain key="draft-info" onPress={() => revise($, { draftInfo: true })}>
    <Text color={warning || notes ? "warning" : ink.quiet}>{clipLabel(clean(message), width - 2)} ›</Text></Button>;
  if (p.draftInfo) return <Box flexDirection="column" paddingX={inset}>
    <Box justifyContent="space-between"><Button plain key="draft-back" onPress={() => revise($, { draftInfo: false })}>‹ Plan</Button>{small && guide}{check}</Box>
    <Box justifyContent="space-between">{tabs && board}{retry}</Box>
    {small && <Box justifyContent="space-between">{tabs && goal}{agent && model}{output}</Box>}
    <Text bold>{title} · {role}</Text>
    <Text color={warning ? "warning" : ink.quiet}>{access}</Text>
    {notes && <Text color="warning">{notes}</Text>}
    <Text>{agent ? names[agent] : "Missing"} · {native ? seat.model : canReport ? "CLI default" : "Unavailable"}</Text>
    <Text>{builder ? "New Git worktree" : canReport && seat.report ? "ShipGang report" : "Reply only"}</Text>
    {locate}{(small || locked) && <Text>{seat.finalBrief ?? seat.brief}</Text>}
  </Box>;
  if (small) {
    if (options) return <Box flexDirection="column">
      <Box justifyContent="space-between"><Button plain key="options-back" onPress={close}>‹ Plan</Button>{native ? <Text>Model · {seat.model}</Text> : model}</Box>
      <Text bold wrap="truncate-end">{title}</Text>
      {options}
    </Box>;
    const message = report || notice || issue || (last && last.agent === agent ? "Last " + names[last.agent] + ": " + last.result
      : template && agent && !warning ? jobTitle(template, seat, index, width - 2)
      : seat.skipped ? "Excluded · " + access : access);
    const route = template ? <Text bold color={ink.focus}>{flowTitle(template, true)}</Text> : flow;
    return <Box flexDirection="column">
      {header}
      {route}
      {row(seat, index)}
      {!vendors && info(message)}
      <Box justifyContent="space-between">{next}{edit}{include || review}</Box>
      {(!route || rows > DRAFT_ONLY_ROWS - 1) && <Box justifyContent="space-between">{tabs && goal}{agent && model}{output}{!tabs && native && check}</Box>}
    </Box>;
  }

  // Budget controls and a multiline brief first. Page long rosters around the selected seat.
  const lines = notes ? permissionLines(notes, width, true) : [];
  const available = rows - FIXED_ROWS - (vendors || options ? 1 : 0);
  const overflow = lines.length > available - MIN_BRIEF_ROWS - 1;
  const space = available - (overflow ? 1 : lines.length);
  const budget = space - MIN_BRIEF_ROWS;
  const route = !!(template || links.length) && budget > 1;
  const labels = !route && budget > Math.min(members.length, MAX_VISIBLE_BEFORE_HEADER);
  const size = Math.max(1, budget - Number(route || labels));
  const start = Math.floor(index / size) * size;
  const visible = members.slice(start, start + size);
  let extra = budget - visible.length - Number(route || labels);
  const grouped = template && visible.length === members.length && extra >= template.stages.length + members.length;
  const handoff = !!template && !grouped && extra > 0;
  const shownLinks = links.slice(0, Math.max(0, extra));
  extra -= grouped ? template.stages.length : Number(handoff) + shownLinks.length;
  const describe = extra >= visible.length;
  if (describe) extra -= visible.length;
  const spaced = !!grouped && extra >= template.stages.length + GAP_BUDGET;
  if (spaced) extra -= template.stages.length;
  const hint = locked ? "Check Map. Start other roles yourself."
    : !agent ? builder ? "Builder needs Claude background agents." : "Check CLIs or pick another agent."
    : seat.skipped ? "Enable first. Only Run starts the role."
    : !review ? "" : role === "Reviewer" && started ? "Paste prior results here if needed."
    : "Edit the brief, then review this role.";
  const showHint = !!hint && extra > 0 && !notice && !issue;
  const free = MIN_BRIEF_ROWS + extra - Number(showHint);
  const height = Math.min(MAX_BRIEF_ROWS, Math.max(Math.min(free, 3), free - FOOTER_GAP));
  const spare = free - height;
  const count = members.filter(m => m.agent && !m.skipped).length;
  return <Box flexDirection="column">
    <Box flexDirection="column" paddingX={inset}>
      {header}{preview}
      {route && template && <Box flexDirection="column" marginTop={spare >= 4 ? 1 : 0}>
        <Box justifyContent="space-between">
          <Text color={ink.focus} bold>{flowTitle(template)}</Text>
          {width >= FULL_HEADER && <Text dimColor>Manual · no auto-run</Text>}
        </Box>
        {handoff && <Text>{template.handoff}</Text>}
      </Box>}
      {route && flow}
      {shownLinks.map((line, i) => <Text key={String(i)}>{line}</Text>)}
      {labels && <Box marginTop={spare >= 4 ? 1 : 0}><Box width={width - AGENT_WIDTH - ACCESS_WIDTH - STATE_WIDTH}><Text dimColor>     ROLE</Text></Box>
        <Box width={AGENT_WIDTH}><Text dimColor>AGENT</Text></Box><Box width={ACCESS_WIDTH}><Text dimColor>  ACCESS</Text></Box><Text dimColor>STATE</Text></Box>}
      {grouped ? stages($, e, template, spaced, i => row(members[i]!, i, true)) : visible.map((m, i) => row(m, start + i, describe))}
      <Box justifyContent="space-between">{add}<Box gap={2}><Text dimColor>{count}/{members.length} included</Text>{next}</Box></Box>
      {spare > 0 && <Text color={ink.quiet}>{"─".repeat(width)}</Text>}
      <Box gap={2} justifyContent="space-between">
        <Box flexShrink={1}><Text bold color="text" wrap="truncate-end">#{index + 1} {title}{title !== role ? " · " + role : ""}</Text></Box>
        <Box gap={2}>{edit}{duplicate}{locate}</Box>
      </Box>
      <Text color={warning ? "warning" : ink.quiet}>{access}</Text>
      <Box justifyContent="space-between"><Box gap={1}><Text dimColor>Model</Text>{model}</Box>{output}</Box>
      {options}
    </Box>
    <Box flexDirection="column" backgroundColor={ink.surface} marginTop={spare >= 2 ? 1 : 0} marginBottom={spare > 2 ? 1 : 0}>
      {locked ? <Text wrap="truncate-end">{field(clean(seat.finalBrief ?? seat.brief))}</Text> : brief(height)}
    </Box>
    <Box flexDirection="column" paddingX={inset}>
      {overflow ? info(notes) : lines.map((line, i) => <Text key={String(i)} color="warning">{line}</Text>)}
      {showHint && <Text dimColor>{hint}</Text>}
      <Box gap={2}>
        {locked ? !overflow && info("Started · details") : include || review}
        {!locked && !seat.skipped && <Button plain key="skip-role" onPress={() => toggle(seat)}>Skip</Button>}
        {remove}
      </Box>
      <Box justifyContent="space-between" marginTop={spare >= FOOTER_GAP ? 1 : 0}>
        {back}<Box gap={2}>{check}{retry}</Box>
      </Box>
    </Box>
  </Box>;
}
