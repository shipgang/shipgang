import type { EngineInterface, RenderInput } from "claude-code";
import type { AgentRow, Manager, ManagerUI } from "../types";
import { permissionLabel } from "../shared/access";
import { MAX_MESSAGE } from "../shared/limits";
import { accessPicker, editable, elevatedAccess, launchKey, sandboxLabel } from "./access";
import { clipLabel, ink, labelCells, paneGrid, primaryAction } from "./appearance";
import { submit } from "./composer";
import { beginLaunch, changeLaunch, editLaunch, getManager } from "./controls";
import { refresh } from "./activity";
import { focusField, moveRing, onEnter } from "./form-focus";
import { handoff } from "./handoff";
import { agentList, pagedLaunch, type VerticalLayout } from "./launch-layout";
import { inventory } from "./inventory";
import { manage } from "./manage";
import { clean, PANE, quotedPath, short } from "./model";
import { location } from "./peers";
import { ALLOW_DWELL_MS } from "./permission-state";

type Pane = RenderInput<"Pane">;
type Vendor = Manager["catalog"][number];
const SHORT_ROWS = 10;
const REVIEW_ROWS = 20;
const TASK_GAP_ROWS = 18;
const ROUTE_GAP_ROWS = 17;
const ACCESS_GAP_ROWS = 19;
const MODE_GAP_ROWS = 20;
const TALL_ROWS = 21;
const WIDE_ACTIONS = 56;
const NARROW = 38;
const PROMPT = "new-prompt";
const ROUTES = {
  via: ["Claude adds context", "Claude", "Uses both models"],
  direct: ["Send as written", "As is", "Only your task goes to the agent"],
} as const;
// An unsent task survives Back until the agent is created.
export const RESET = { defaults: false, permission: "", agent: "", alias: "", sandbox: "", cwd: "", confirm: "", rename: "",
  option: "", notice: "", route: "direct", advanced: false, acknowledged: false, fullTask: false, formId: "", cliOpen: false } as const;

export async function startForm($: EngineInterface, manager: Manager, entry: Vendor, defaults = false) {
  const cwd = await $.session.cwd();
  const installed: string[] = defaults ? [] : await inventory($).then(
    checks => checks.filter(c => c.status === "found").map(c => c.agent), () => [],
  );
  const first = manager.catalog.find(v => installed.includes(v.agent)) ?? entry;
  if ((await location($)).page !== "agents" || !await beginLaunch($, {
    ...RESET, cliOpen: undefined, cwd, defaults, installed, agent: first.agent, option: launchKey(manager.server, first),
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
  const label = clipLabel(ui.agent, e.props.bodyColumns - "‹ Sessions  To  ▾".length);
  const expanded = ui.cliOpen ?? (!compact || !ui.prompt);
  return <Button key="toggle-cli" plain onPress={async () => { await changeLaunch($, ui, { cliOpen: !expanded }); }}>
    <Text color={ink.focus}>To {label}{expanded ? " ▴" : " ▾"}</Text>
  </Button>;
}

export function launch($: EngineInterface, e: Pane, manager: Manager, ui: ManagerUI, rows: AgentRow[], vertical?: VerticalLayout) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const entry = manager.catalog.find(item => item.agent === ui.agent);
  const compact = compactForm(e);
  const { inset, width, field } = paneGrid(e);
  const adjust = async (patch: Partial<ManagerUI>) => { await changeLaunch($, ui, patch); };
  const edit = async (patch: Partial<ManagerUI> = {}) => {
    if (await changeLaunch($, ui, patch)) await focusField($, PROMPT);
  };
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
  const picker = accessPicker($, e, entry, ui, ui.defaults ? adjust : patch => adjust({ ...patch, confirm: ui.confirm }));
  const choose = (v: Vendor) => adjust({
    agent: v.agent, sandbox: "", permission: "", option: launchKey(manager.server, v), cliOpen: compact ? false : undefined,
  });
  const installed = ui.installed ?? [];
  const catalog = installed.length ? [...manager.catalog].sort((a, b) =>
    Number(installed.includes(b.agent)) - Number(installed.includes(a.agent))) : manager.catalog;
  const vendors = !vertical && <Box flexWrap="wrap" columnGap={width < WIDE_ACTIONS ? 1 : 2} rowGap={0}>
    {catalog.filter(v => !ui.defaults || editable(v)).map(v => v.agent === agent
      ? <Text key={v.agent} bold backgroundColor={ink.surface}>● {v.agent}</Text>
      : <Button plain key={"vendor:" + v.agent} onPress={() => choose(v)}><Text color={ink.focus}>{v.agent}</Text></Button>)}
  </Box>;
  const saveDefault = () => manage($, { op: "defaults", server: manager.server, agent, permission: permission!, sandbox }, undefined, ui);
  if (ui.defaults) return <Box flexDirection="column" paddingX={inset}>
    {vendors}
    <Text dimColor>New sessions only · New agent, Workers and agent_new</Text>
    <Text>Saved · {[entry.sandbox, entry.permission].filter(Boolean).join(" · ")}</Text>
    {picker}
    {/* Saved access also applies to agents Claude starts with agent_new, so elevated access keeps its own confirm. */}
    {changed && permission && (!elevated ? <Button key="save-default" onPress={saveDefault}>Save default · {agent} · {access}</Button>
      : ui.confirm === "defaults" ? <Box flexDirection="column" marginTop={1}>
      <Text bold color="warning">Save for {agent} · {access}?</Text>
      <Box gap={1} flexWrap="wrap">
        <Button key="cancel-default" onPress={() => adjust({})}>Cancel</Button>
        <Button key="save-default" onPress={saveDefault}>Save default</Button>
      </Box>
    </Box> : <Button key="review-default" onPress={() => adjust({ confirm: "defaults" })}>Review default…</Button>)}
    <Button key="new-with-access" plain onPress={() => edit({ defaults: false, advanced: false })}>‹ New agent</Button>
  </Box>;

  const prompt = ui.prompt ?? "";
  const task = !!prompt.trim();
  const route = ui.route === "via" ? "via" : "direct";
  const valid = ui.cwd.startsWith("/") && prompt.length <= MAX_MESSAGE;
  const review = async (confirm: string, from = ui) => {
    if (!await changeLaunch($, from, { confirm, reviewAt: await $.clock.now(), fullTask: false, picker: "", offset: 0 })) return;
    if (e.props.scroll.offset) await $.ui.scroll({ in: PANE, to: "start" }).catch(() => undefined);
    if (!compact && e.props.placement !== "inline") {
      // Focusing a button scrolls it into view. Keep the recipient and task visible on short docks.
      const key = e.props.scroll.bodyRows < REVIEW_ROWS ? "back" : elevated ? "ack-access" : "start:" + confirm;
      if ((await $.ui.focus({ requestId: PANE, key }).catch(() => ({ deny: "" }))).deny === undefined) moveRing(key);
    }
  };
  const choice = ui.confirm;
  const idle = choice === "model";
  if (valid && (idle || (task && choice === route))) {
    const text = task ? quotedPath(prompt) : "None";
    const preview = clipLabel(text, 2 * width - "Task · ".length);
    const start = async () => {
      if (await $.clock.now() - (ui.reviewAt ?? 0) < ALLOW_DWELL_MS) { $.ui.toast("Review the task first"); return; }
      await create();
    };
    const create = () => manage($, {
      op: "create", server: manager.server, agent, alias: ui.alias.trim(), cwd: ui.cwd,
      ...(ui.sandbox && { sandbox: ui.sandbox }), ...(permission && { permission }),
    }, idle ? undefined : async binding => {
      const key = "acp:" + binding.instance + ":prompt";
      if (choice === "direct") await submit($, { ...binding, agent }, key, prompt, false);
      else await handoff($, binding, key, prompt);
    }, ui);
    const recipient = "To · " + agent + " · CLI default" + (ui.alias.trim() ? " · " + quotedPath(ui.alias.trim()) : "");
    const delivery = idle ? "Choose a model if offered. Nothing sent."
      : choice === "via" ? "Claude adds context and delegates. Uses both models."
      : "Only this task goes to " + agent + ". No main chat context.";
    const excerpt = preview !== text && !ui.fullTask;
    const gap = e.props.scroll.bodyRows >= REVIEW_ROWS + 2 ? 1 : 0;
    const canChooseAccess = editable(entry) || entry.sandboxes.length > 0;
    if (canChooseAccess && ui.picker === "review-access") return <Box flexDirection="column" paddingX={inset}>
      {picker}
      <Button plain key="access-done" onPress={() => adjust({ confirm: choice, picker: "", offset: 0 })}>Done</Button>
    </Box>;
    if (compact || e.props.placement === "inline") return pagedLaunch($, e, ui, [recipient,
      excerpt ? "Task excerpt · " + preview : "Task · " + text, delivery,
      ...(idle && task ? ["Task kept in Chat · send it yourself"] : []),
      "Project · " + quotedPath(ui.cwd), "Access · " + (access || policy),
      ...(agent === "grok" && entry.permission ? [sandboxLabel(sandbox)] : []),
      ...(access ? [policy] : []), ...(elevated ? ["▲ Elevated access"] : []),
    ], elevated, start, () => edit(), preview !== text, canChooseAccess);
    return <Box flexDirection="column" paddingX={inset}>
      <Text bold>{recipient}</Text>
      <Text>Task · {ui.fullTask ? text : preview}</Text>
      {preview !== text && <Button plain key="show-task" onPress={() => adjust({ confirm: choice, acknowledged: ui.acknowledged, fullTask: !ui.fullTask })}>
        {ui.fullTask ? "Collapse task ▴" : "Show full task ▾"}
      </Button>}
      <Text>{delivery}</Text>
      {idle && task && <Text dimColor>Task kept in Chat · send it yourself</Text>}
      <Box marginTop={gap}><Text>Project · {quotedPath(ui.cwd)}</Text></Box>
      {(!canChooseAccess || entry.locked) && <Text color={elevated ? "warning" : "text"}>Access · {access || policy}</Text>}
      {canChooseAccess ? picker : access && <Text color="warning">{policy}</Text>}
      {elevated && <Box flexDirection="column">
        <Text bold color="warning">▲ Elevated access</Text>
        <Button plain key="ack-access" onPress={() => adjust({ confirm: choice, acknowledged: !ui.acknowledged })}>
          {ui.acknowledged ? "[x]" : "[ ]"} I reviewed access
        </Button>
      </Box>}
      <Text bold color="warning">{idle ? "Opening an agent may cost money." : "┆ May cost money. Check Chat for delivery."}</Text>
      <Box flexWrap="wrap" justifyContent="space-between" gap={2} marginTop={gap}>
        <Button plain key="edit-launch" onPress={() => edit()}>‹ Edit</Button>
        {(!elevated || ui.acknowledged) && <Button plain key={"start:" + choice} onPress={start}>
          {idle ? <Text color={ink.focus}>Open {agent} without sending</Text>
            : <Text {...primaryAction}> {choice === "via" ? "Ask Claude to brief " + agent : "Send to " + agent} </Text>}
        </Button>}
      </Box>
    </Box>;
  }

  const changePrompt = (text: string) => editLaunch($, ui, { prompt: text.slice(0, MAX_MESSAGE + 1), ...(compact && { cliOpen: false }) });
  const reviewPrompt = async () => {
    const { prompt: text } = await getManager($);
    if (text?.trim() && text.length <= MAX_MESSAGE && ui.cwd.startsWith("/")) await review(route, { ...ui, prompt: text });
  };
  onEnter(PROMPT, reviewPrompt);
  const submitPrompt = async (text: string) => {
    await changePrompt(text);
    await reviewPrompt();
  };
  const changeAlias = (alias: string) => editLaunch($, ui, { alias });
  const changeCwd = (cwd: string) => editLaunch($, ui, { cwd });
  const advanced = <Button plain key="advanced" onPress={async () => {
    if (await changeLaunch($, ui, { advanced: !ui.advanced }) && !ui.advanced) {
      if (vertical) return focusField($, "new-alias");
      await $.ui.scroll({ in: PANE, to: { key: "new-alias" }, block: "center" }).catch(() => undefined);
    }
  }}>
    <Text color={ink.focus}>Advanced{ui.advanced ? " ▴" : " ▾"}</Text>
  </Button>;
  const action = "Review before sending ›";
  const primary = !task || !valid ? compact ? null : <Text backgroundColor={ink.muted} bold>{action}</Text>
    : <Button plain key="review-launch" onPress={reviewPrompt}><Text bold color={ink.focus}>{action}</Text></Button>;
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
      {valid && <Box flexDirection="column">
        <Box flexWrap="wrap" justifyContent="space-between" columnGap={1}>
          <Text>Model · CLI default</Text>
          <Button plain key="choose-model" onPress={() => review("model")}><Text color={ink.focus}>Open to choose ›</Text></Button>
        </Box>
        <Text dimColor>Opens the agent without sending. May cost money. Your task stays as a draft.</Text>
      </Box>}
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
  const inlineActions = compact && width >= action.length + "  Advanced ▾".length;
  return <Box flexDirection="column">
    <Box flexDirection="column" backgroundColor={ink.surface} marginBottom={height >= TASK_GAP_ROWS ? inset : 0}>
      <Input key={PROMPT} autoFocus label={inset ? field(prompt && !e.props.isFocused ? "Click Task" : "Task") : undefined} value={prompt} rows={taskRows}
        placeholder={e.props.isFocused ? "What should the agent do?" : vertical ? "Click to describe the task" : "Click to type"}
        submitLabel="review" onInput={changePrompt} onSubmit={submitPrompt} />
    </Box>
    <Box flexDirection="column" paddingX={inset}>
      {!compact && <Box justifyContent={vertical ? "flex-start" : "space-between"}>
        <Button plain key="pick-agent" onPress={() => adjust({ cliOpen: !open })}>
          <Text bold color={ink.focus}>To {agent}{open ? " ▴" : " ▾"}</Text></Button>
        {!vertical && !access && advanced}
      </Box>}
      {vertical && open && agentList($, e, catalog, ui, choose)}
      {compact && !inlineActions && primary}
      {!vertical && open && <Box marginTop={height >= MODE_GAP_ROWS ? inset : 0}>{vendors}</Box>}
      {vertical && <Box flexDirection="column" marginTop={1}>
        {advanced}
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
        flexDirection={compact ? "row" : "column"} columnGap={2} rowGap={vertical?.spaced ? 1 : 0} flexWrap={compact ? "wrap" : "nowrap"}>
        {(["direct", "via"] as const).map(id => {
          const label = id === "via" && !compact ? "Claude adds context · uses both models" : ROUTES[id][compact ? 1 : 0];
          const selected = id === route;
          const choice = selected ? <Box backgroundColor={ink.surface}><Text bold>● {label}</Text></Box>
            : <Button plain key={"route:" + id} onPress={() => adjust({ route: id })}><Text color={ink.focus}>○ {label}</Text></Button>;
          if (!selected && !vertical) return choice;
          return <Box key={id} flexDirection="column" width={compact ? undefined : "100%"} backgroundColor={vertical && selected ? ink.surface : undefined}>
            {choice}
            {!compact && id !== "via" && <Text dimColor>  {ROUTES[id][2]}</Text>}
          </Box>;
        })}
        {compact && !inlineActions && <Box flexGrow={1} justifyContent="flex-end">{advanced}</Box>}
      </Box>
      {inlineActions && <Box justifyContent="space-between">{primary}{advanced}</Box>}
      {compact && <Text dimColor>{ROUTES[route][2]}</Text>}
      {!vertical && <Box gap={1} justifyContent="space-between" flexWrap="wrap">
        <Text color={elevated ? "warning" : ink.quiet}>{elevated ? "▲ " : ""}{access || policy}</Text>
        {!compact && !!access && advanced}
      </Box>}
      {!vertical && access && <Text color={elevated ? "warning" : ink.quiet}>{policy}</Text>}
      {prompt.length > MAX_MESSAGE && <Text color="warning">Prompt too long · shorten before starting</Text>}
      {!ui.cwd.startsWith("/") && <Text color="warning">Enter an absolute project path</Text>}
      {!compact && <Box marginTop={height >= ROUTE_GAP_ROWS - 1 ? inset : 0}>{primary}</Box>}
    </Box>
    {fields}
  </Box>;
}
