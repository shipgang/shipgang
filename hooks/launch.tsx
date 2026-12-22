import type { EngineInterface, RenderInput } from "claude-code";
import type { AgentRow, Manager, ManagerUI } from "../types";
import { permissionLabel } from "../shared/access";
import { MAX_MESSAGE } from "../shared/limits";
import { accessPicker, editable, elevatedAccess, launchKey, sandboxLabel } from "./access";
import { clipLabel, ink, labelCells, paneGrid, primaryAction } from "./appearance";
import { submit } from "./composer";
import { beginLaunch, changeLaunch, editLaunch } from "./controls";
import { refresh } from "./activity";
import { deliveryReceipt } from "./deadline";
import { focusField } from "./form-focus";
import { handoff } from "./handoff";
import { agentList, pagedLaunch, type VerticalLayout } from "./launch-layout";
import { manage } from "./manage";
import { clean, PANE, quotedPath, short } from "./model";
import { location } from "./peers";
import { getView } from "./state";

type Pane = RenderInput<"Pane">;
type Vendor = Manager["catalog"][number];
const SHORT_ROWS = 10;
const TASK_GAP_ROWS = 18;
const ROUTE_GAP_ROWS = 17;
const ACCESS_GAP_ROWS = 19;
const MODE_GAP_ROWS = 20;
const TALL_ROWS = 21;
const WIDE_ACTIONS = 56;
const NARROW = 38;
const PROMPT = "new-prompt";
const ROUTES = {
  via: ["Claude adds context", "Claude", "Main chat delegates · uses both models"],
  direct: ["Send as written", "As is", "Only your task goes to the agent"],
  draft: ["Edit in main chat", "Draft", "Draft only · nothing sent or reserved"],
} as const;
export const RESET = { defaults: false, permission: "", agent: "", alias: "", sandbox: "", cwd: "", confirm: "", rename: "",
  option: "", notice: "", prompt: "", route: "via", advanced: false, acknowledged: false, fullTask: false, formId: "", cliOpen: false } as const;

export async function startForm($: EngineInterface, manager: Manager, entry: Vendor, defaults = false) {
  const cwd = await $.session.cwd();
  if ((await location($)).page !== "agents" || !await beginLaunch($, {
    ...RESET, cliOpen: undefined, cwd, defaults, agent: entry.agent, option: launchKey(manager.server, entry),
  })) return;
  if (!defaults) await focusField($, PROMPT);
  await refresh($);
}

export function compactForm(e: Pane) {
  return e.props.scroll.bodyRows < SHORT_ROWS || e.props.bodyColumns < NARROW;
}

export function cliToggle($: EngineInterface, e: Pane, ui: ManagerUI) {
  const { Button, Text } = $.ui.resolve(e);
  const compact = compactForm(e);
  const label = clipLabel(ui.agent, e.props.bodyColumns - "‹ Back   ▾ +".length);
  const expanded = ui.cliOpen ?? (!compact || !ui.prompt);
  return <Button key="toggle-cli" plain onPress={async () => { await changeLaunch($, ui, { cliOpen: !expanded }); }}>
    <Text color={ink.focus}>{compact ? label : expanded ? "Hide CLIs" : "Change CLI"}{expanded ? " ▴" : " ▾"}</Text>
  </Button>;
}

async function appendDraft($: EngineInterface, ui: ManagerUI) {
  const view = await getView($);
  const entry = view.manager?.catalog.find(v => v.agent === ui.agent);
  if (!view.shown || !entry || !view.manager || launchKey(view.manager.server, entry) !== ui.option || (await location($)).page !== "agents") return;
  const pending = await changeLaunch($, ui, { confirm: "appending" });
  if (!pending) return;
  const text = "\n\n---\n\nAsk " + ui.agent + " to: " + ui.prompt;
  const result = await deliveryReceipt($, $.prompt.fill({ mode: "append", text })).catch(() => undefined);
  const notice = result?.isFilled ? "Draft appended in main chat · nothing sent or reserved"
    : result?.refusal === "dialog" || result?.refusal === "no_composer" ? "Main chat unavailable · draft kept here"
    : "Draft unconfirmed · check main chat before retrying";
  await changeLaunch($, pending, result?.isFilled ? { ...RESET, page: "list", notice } : { notice });
}

export function launch($: EngineInterface, e: Pane, manager: Manager, ui: ManagerUI, rows: AgentRow[], vertical?: VerticalLayout) {
  const { Box, Button, Input, Progress, Text } = $.ui.resolve(e);
  const entry = manager.catalog.find(item => item.agent === ui.agent);
  const compact = compactForm(e);
  const { inset, width, field } = paneGrid(e);
  const adjust = async (patch: Partial<ManagerUI>) => { await changeLaunch($, ui, patch); };
  const edit = async (patch: Partial<ManagerUI> = {}) => {
    if (await changeLaunch($, ui, patch)) await focusField($, PROMPT);
  };
  if (ui.confirm === "appending") return <Progress label="Appending draft in main chat" />;
  if (!entry || !ui.formId || launchKey(manager.server, entry) !== ui.option || (ui.sandbox && !entry.sandboxes.includes(ui.sandbox))
    || (ui.permission && (!editable(entry) || !permissionLabel(entry.agent, ui.permission))) || (ui.defaults && !editable(entry))) {
    return <Box flexDirection="column" paddingX={inset}>
      <Text color="warning">Launch changed. Check Sessions before retrying.</Text>
      {entry && <Button key="review-form" onPress={() => adjust({
        sandbox: "", permission: "", option: launchKey(manager.server, entry), notice: "Review project and launch profile before starting",
      })}>Review form</Button>}
    </Box>;
  }
  const agent = entry.agent;
  const sandbox = ui.sandbox || entry.sandbox;
  const permission = ui.permission || entry.permission;
  const changed = permission !== entry.permission || sandbox !== entry.sandbox;
  const elevated = elevatedAccess(entry, sandbox, permission);
  const access = [sandbox, permission].filter(Boolean).join(" · ");
  const policy = permission !== entry.permission && permissionLabel(agent, permission!) || entry.policy;
  const picker = accessPicker($, e, entry, ui, adjust);
  const choose = (v: Vendor) => adjust({
    agent: v.agent, sandbox: "", permission: "", option: launchKey(manager.server, v), cliOpen: !compact,
  });
  const vendors = !vertical && <Box flexWrap="wrap" columnGap={width < WIDE_ACTIONS ? 1 : 2} rowGap={0}>
    {manager.catalog.filter(v => !ui.defaults || editable(v)).map(v => v.agent === agent
      ? <Text key={v.agent} bold backgroundColor={ink.surface}>● {v.agent}</Text>
      : <Button plain key={"vendor:" + v.agent} onPress={() => choose(v)}><Text color={ink.focus}>{v.agent}</Text></Button>)}
  </Box>;
  if (ui.defaults) return <Box flexDirection="column" paddingX={inset}>
    {vendors}
    <Text dimColor>New sessions only · New agent, Workers and agent_new</Text>
    <Text>Saved · {[entry.sandbox, entry.permission].filter(Boolean).join(" · ")}</Text>
    {picker}
    {changed && permission && (ui.confirm === "defaults" ? <Box flexDirection="column" marginTop={1}>
      <Text bold color="warning">Save for {agent} · {access}?</Text>
      <Box gap={1} flexWrap="wrap">
        <Button key="cancel-default" onPress={() => adjust({})}>Cancel</Button>
        <Button key="save-default" onPress={() => manage($, { op: "defaults", server: manager.server, agent, permission, sandbox }, undefined, ui)}>Save default</Button>
      </Box>
    </Box> : <Button key="review-default" onPress={() => adjust({ confirm: "defaults" })}>Review default…</Button>)}
    <Button key="new-with-access" plain onPress={() => edit({ defaults: false, advanced: false })}>‹ New agent</Button>
  </Box>;

  const prompt = ui.prompt ?? "";
  const task = !!prompt.trim();
  const route = ui.route ?? "via";
  const valid = ui.cwd.startsWith("/") && prompt.length <= MAX_MESSAGE;
  const review = async (confirm: string) => {
    if (await changeLaunch($, ui, { confirm, fullTask: false, picker: "", offset: 0 }) && e.props.scroll.offset) {
      await $.ui.scroll({ in: PANE, to: "start" }).catch(() => undefined);
    }
  };
  const choice = ui.confirm;
  const idle = choice === "idle" || choice === "model";
  if (valid && (idle || (task && route !== "draft" && choice === route))) {
    const text = task ? quotedPath(prompt) : "None";
    const preview = clipLabel(text, 2 * width - "Task · ".length);
    const start = () => manage($, {
      op: "create", server: manager.server, agent, alias: ui.alias.trim(), cwd: ui.cwd,
      ...(ui.sandbox && { sandbox: ui.sandbox }), ...(permission && { permission }),
    }, idle ? undefined : async binding => {
      const key = "acp:" + binding.instance + ":prompt";
      if (choice === "direct") await submit($, { ...binding, agent }, key, prompt, false);
      else await handoff($, binding, key, prompt, "via");
    }, ui);
    const recipient = "To · " + agent + " · CLI default" + (ui.alias.trim() ? " · " + quotedPath(ui.alias.trim()) : "");
    const delivery = choice === "model" ? "Start idle. Choose a model in Manage if offered. Nothing sent."
      : idle ? "Start idle · nothing sent" : choice === "via" ? "Claude adds context and delegates. Uses both models."
      : "Only this task goes to " + agent + ". No main chat context.";
    const excerpt = preview !== text && !ui.fullTask;
    if (compact || e.props.placement === "inline") return pagedLaunch($, e, ui, [recipient,
      excerpt ? "Task excerpt · " + preview : "Task · " + text, delivery,
      ...(idle && task ? ["Task kept in Chat · send it yourself"] : []),
      "Project · " + quotedPath(ui.cwd), "Access · " + (access || policy),
      ...(agent === "grok" && entry.permission ? [sandboxLabel(sandbox)] : []),
      ...(access ? [policy] : []), ...(elevated ? ["▲ Elevated access"] : []),
    ], elevated, start, () => edit(), preview !== text);
    return <Box flexDirection="column" paddingX={inset}>
      <Text bold>{recipient}</Text>
      <Text>Task · {ui.fullTask ? text : preview}</Text>
      {preview !== text && <Button plain key="show-task" onPress={() => adjust({ confirm: choice, acknowledged: ui.acknowledged, fullTask: !ui.fullTask })}>
        {ui.fullTask ? "Collapse task ▴" : "Show full task ▾"}
      </Button>}
      <Text>{delivery}</Text>
      {idle && task && <Text dimColor>Task kept in Chat · send it yourself</Text>}
      <Box marginTop={e.props.scroll.bodyRows >= ACCESS_GAP_ROWS ? inset : 0}><Text>Project · {quotedPath(ui.cwd)}</Text></Box>
      <Text color={elevated ? "warning" : "text"}>Access · {access || policy}</Text>
      {agent === "grok" && entry.permission && <Text>{sandboxLabel(sandbox)}</Text>}
      {access && <Text color="warning">{policy}</Text>}
      {elevated && <Box flexDirection="column">
        <Text bold color="warning">▲ Elevated access</Text>
        <Button plain key="ack-access" onPress={() => adjust({ confirm: choice, acknowledged: !ui.acknowledged })}>
          {ui.acknowledged ? "[x]" : "[ ]"} I reviewed access
        </Button>
      </Box>}
      {!idle && <Text bold color="warning">┆ May cost money. Check Chat for delivery.</Text>}
      <Box flexWrap="wrap" justifyContent="space-between" gap={2} marginTop={1}>
        <Button plain key="edit-launch" onPress={() => edit()}>‹ Edit</Button>
        {(!elevated || ui.acknowledged) && <Button plain key={choice === "idle" ? "start" : "start:" + choice} onPress={start}>
          {idle ? <Text color={ink.focus}>{choice === "model" ? "Start idle · Manage" : "Start " + agent + " idle"}</Text>
            : <Text {...primaryAction}> {choice === "via" ? "Ask Claude to brief " + agent : "Send to " + agent} </Text>}
        </Button>}
      </Box>
    </Box>;
  }

  const changePrompt = (text: string) => editLaunch($, ui, { prompt: text.slice(0, MAX_MESSAGE + 1) });
  const changeAlias = (alias: string) => editLaunch($, ui, { alias });
  const changeCwd = (cwd: string) => editLaunch($, ui, { cwd });
  const advanced = <Button plain key="advanced" onPress={async () => {
    if (await changeLaunch($, ui, { advanced: !ui.advanced }) && !ui.advanced) {
      if (vertical) return focusField($, "new-alias");
      await $.ui.scroll({ in: PANE, to: { key: "new-alias" }, block: "center" }).catch(() => undefined);
    }
  }}>
    <Text color={ink.focus}>{compact ? "Access" : "Advanced"}{ui.advanced ? " ▴" : " ▾"}</Text>
  </Button>;
  const idleButton = valid && <Button plain dimColor key="review-idle" onPress={() => review("idle")}>{!compact && width < WIDE_ACTIONS ? "Idle…" : "Start idle…"}</Button>;
  const target = width < WIDE_ACTIONS ? (route === "via" ? "via Claude" : "direct") : (route === "via" ? "Claude briefs " : "send to ") + agent;
  const action = route === "draft" ? "Edit draft" : compact ? "Review ›" : "Review · " + target;
  const actionable = task && prompt.length <= MAX_MESSAGE && (route === "draft" || valid);
  const primary = !actionable ? compact ? !task && idleButton : <Text backgroundColor={ink.muted} bold> {action} </Text>
    : <Button plain key={route === "draft" ? "edit-draft" : "review-launch"} onPress={() => route === "draft" ? appendDraft($, ui) : review(route)}>
      <Text bold color={ink.focus}> {action} </Text>
    </Button>;
  const cancel = async () => {
    if (await changeLaunch($, ui, { ...RESET, page: "list" })) await refresh($);
  };
  const presets = ui.advanced && rows.flatMap(row => {
    const vendor = manager.catalog.find(item => item.agent === row.agent);
    if (!vendor || !row.cwd.startsWith("/") || (!vendor.sandboxes.includes(row.sandbox)
      && row.sandbox !== (vendor.sandbox || "none"))) return [];
    return [<Button key={"preset:" + row.id} plain onPress={() => edit({
      ...(vertical && { advanced: false }), alias: "", agent: vendor.agent, option: launchKey(manager.server, vendor), cwd: row.cwd,
      sandbox: row.sandbox === (vendor.sandbox || "none") ? "" : row.sandbox, permission: "",
    })}>{clean(row.alias || row.agent)} · {clean(short(row))}</Button>];
  });
  const fields = ui.advanced && <Box flexDirection="column" gap={vertical ? 1 : 0}>
    <Input key="new-alias" autoFocus={vertical ? true : undefined} label={field("Name")} value={ui.alias} placeholder="Optional name" submitLabel="edit" onInput={changeAlias} onSubmit={changeAlias} />
    <Input key="new-cwd" label={field("Project")} value={ui.cwd} placeholder="Absolute path" submitLabel="edit"
      rows={compact ? 1 : 2} onInput={changeCwd} onSubmit={changeCwd} />
    <Box flexDirection="column" paddingX={inset} gap={vertical ? 1 : 0}>
      <Box gap={2} flexWrap="wrap">
        <Button plain key="current-project" onPress={async () => adjust({ cwd: await $.session.cwd() })}>Use current project</Button>
        <Button plain key="clear-project" onPress={() => adjust({ cwd: "" })}>Clear path</Button>
      </Box>
      {picker}
      {editable(entry) && <Button plain key="edit-default" onPress={() => adjust({ defaults: true })}>
        {changed ? "Set as default…" : "Edit defaults…"}
      </Button>}
      {presets && !!presets.length && <Box flexDirection="column" marginTop={1}>
        <Text dimColor>Reuse project &amp; sandbox · not model or chat</Text>
        {presets}
      </Box>}
    </Box>
  </Box>;
  if (vertical && ui.advanced) return <Box flexDirection="column">
    {fields}
    <Box paddingX={inset} marginTop={1}>
      <Button plain key="advanced" onPress={() => edit({ advanced: false })}><Text bold color={ink.focus}> Done </Text></Button>
    </Box>
  </Box>;
  // Reserve wrapped policy lines before assigning optional gaps and the third input row.
  const policyRows = Math.ceil((labelCells(policy) + Number(!access && elevated) * 2) / width) + Number(!!access);
  const height = e.props.scroll.bodyRows - Math.max(0, policyRows - 2);
  const taskRows = vertical?.taskRows ?? (compact ? 1 : height >= TALL_ROWS ? 3 : 2);
  const open = ui.cliOpen ?? (!compact || !prompt);
  const inlineActions = compact && width >= WIDE_ACTIONS;
  const model = valid && <Button plain key="choose-model" onPress={() => review("model")}>
    <Text color={ink.focus}>{compact ? "Choose model first…" : "CLI default ▾"}</Text></Button>;
  return <Box flexDirection="column">
    <Box flexDirection="column" backgroundColor={ink.surface} marginBottom={height >= TASK_GAP_ROWS ? inset : 0}>
      <Input key={PROMPT} autoFocus label={inset ? field(prompt && !e.props.isFocused ? "Click Task" : "Task") : undefined} value={prompt} rows={taskRows}
        placeholder={e.props.isFocused ? "What should the agent do?" : vertical ? "Click to describe the task" : "Click to type"}
        submitLabel="edit" onInput={changePrompt} onSubmit={changePrompt} />
    </Box>
    <Box flexDirection="column" paddingX={inset}>
      {vertical && open ? agentList($, e, manager.catalog, ui, choose) : !compact && <Box justifyContent={vertical ? "flex-start" : "space-between"}>
        <Box gap={1}><Text dimColor>To</Text><Button plain key="pick-agent" onPress={() => adjust({ cliOpen: ui.cliOpen === false })}>
          <Text bold color={ink.focus}>{agent} ▾</Text></Button></Box>
        {!vertical && !access && advanced}
        {!vertical && <Box gap={1}>{(access || width >= WIDE_ACTIONS) && <Text dimColor>Model</Text>}{model || <Text>CLI default</Text>}</Box>}
      </Box>}
      {!vertical && open && <Box marginTop={height >= MODE_GAP_ROWS ? inset : 0}>{vendors}</Box>}
      {vertical && <Box flexDirection="column" marginTop={1}>
        <Box gap={2}><Text bold>Model  </Text>{model || <Text>CLI default</Text>}{advanced}</Box>
        <Box gap={2}>
          <Box flexShrink={0}><Text bold>Project</Text></Box>
          <Box flexShrink={1}><Text wrap="truncate-start">{quotedPath(ui.cwd)}</Text></Box>
        </Box>
        <Box gap={2}><Text bold>Access </Text>
          <Text color={elevated ? "warning" : "text"}>{elevated ? "▲ " : ""}{access || "Agent policy"}</Text>
        </Box>
        <Text color={elevated ? "warning" : ink.quiet}>{policy}</Text>
        <Box marginTop={1}><Text bold>Delivery</Text></Box>
      </Box>}
      <Box marginTop={!vertical && height >= ROUTE_GAP_ROWS ? inset : 0} marginBottom={!vertical && height >= ACCESS_GAP_ROWS ? inset : 0}
        flexDirection={compact ? "row" : "column"} gap={compact || vertical?.spaced ? 1 : 0} flexWrap={compact ? "wrap" : "nowrap"}>
        {(["via", "direct", "draft"] as const).map(id => {
          const label = ROUTES[id][compact ? 1 : 0];
          const selected = id === route;
          const choice = selected ? <Box backgroundColor={ink.surface}><Text bold>{compact ? "●" : "● "}{label}</Text></Box>
            : <Button plain key={"route:" + id} onPress={() => adjust({ route: id })}><Text color={ink.focus}>{compact ? "" : "○ "}{label}</Text></Button>;
          if (!selected && !vertical) return choice;
          return <Box key={id} flexDirection="column" width={compact ? undefined : "100%"} backgroundColor={vertical && selected ? ink.surface : undefined}>
            {choice}
            {!compact && <Text dimColor>  {ROUTES[id][2]}</Text>}
          </Box>;
        })}
        {inlineActions && <Box flexGrow={1} gap={2} justifyContent="flex-end">{primary}{advanced}</Box>}
      </Box>
      {compact && !inlineActions && <Box justifyContent="space-between">{primary}{advanced}</Box>}
      {compact && <Text dimColor>{ROUTES[route][2]}</Text>}
      {!vertical && <Box gap={1} justifyContent="space-between" flexWrap="wrap">
        <Text color={elevated ? "warning" : ink.quiet}>{elevated ? "▲ " : ""}{access || policy}</Text>
        {!compact && !!access && advanced}
      </Box>}
      {!vertical && access && <Text color={elevated ? "warning" : ink.quiet}>{policy}</Text>}
      {prompt.length > MAX_MESSAGE && <Text color="warning">Prompt too long · shorten before starting</Text>}
      {route !== "draft" && !ui.cwd.startsWith("/") && <Text color="warning">Enter an absolute project path</Text>}
      {compact ? <Box columnGap={2} flexWrap="wrap">
        {task && idleButton}{model}<Text dimColor>Model · CLI default</Text>
      </Box> : <Box marginTop={height >= ROUTE_GAP_ROWS - 1 ? inset : 0} columnGap={2} flexWrap="wrap" justifyContent={vertical ? "flex-start" : "space-between"}>
        <Box columnGap={2} flexWrap="wrap">{primary}
          <Button plain key="cancel-new" onPress={cancel}><Text color={ink.focus}>Cancel</Text></Button>
        </Box>
        {idleButton}
      </Box>}
    </Box>
    {fields}
  </Box>;
}
