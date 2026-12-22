import type { EngineInterface, RenderInput } from "claude-code";
import { clipLabel, ink, paneGrid } from "./appearance";
import type { AgentRow, Manager, ManagerUI, View } from "../types";
import { changeLaunch } from "./controls";
import { cliToggle, compactForm, launch, RESET } from "./launch";
import { verticalLayout } from "./launch-layout";
import { focusField } from "./form-focus";
import { refresh, toggleAgent } from "./activity";
import { getManager, patchManager, resize } from "./manage";
import { copyPath, detail, transcriptGap } from "./manager-detail";
import { turnProblem } from "./composer";
import { dashboard } from "./dashboard";
import { turnControl } from "./stop";
import { active, clean, short } from "./model";

type Pane = RenderInput<"Pane">;
const FULL_WIDTH = 38;
const INSTANCE_SUFFIX = 8;
const SHORT_ROWS = 10;
const PROGRESS: Record<string, string> = {
  defaults: "Saving launch defaults", create: "Starting idle agent", rename: "Saving alias", configure: "Applying setting",
  stop: "Stopping turn", close: "Closing session", revoke: "Revoking handoff",
};
function modelPicker(ui: ManagerUI, row: AgentRow): ManagerUI {
  if (ui.tab !== "settings" || !row.instance || ui.selected !== row.instance || !ui.picker?.startsWith("launch-model:") || !row.revision) return ui;
  if (ui.picker !== "launch-model:" + row.revision) return { ...ui, picker: "", notice: "Session changed · review Manage" };
  const model = row.settings?.find(c => c.id === "model" && c.writable && c.options.length > 1 && c.options.some(o => o.value === c.current));
  const offered = model && !active(row) && !row.handoff && !row.uncollected && !row.accessWarning;
  return { ...ui, picker: offered ? "config:" + row.revision + ":" + model.id : "",
    notice: offered ? "Nothing sent · send from Chat when ready" : "No writable model offered · nothing sent" };
}

function history($: EngineInterface, e: Pane, manager: Manager) {
  const { Box, Text } = $.ui.resolve(e);
  if (!manager.history.length) return <Text dimColor>No closed sessions on this server.</Text>;
  return <Box flexDirection="column">
    {manager.history.map(item => <Box key={item.instance} flexDirection="column" marginTop={1}>
      <Text bold>{item.alias ? clean(item.alias) + " · " : ""}{clean(item.agent)}</Text>
      <Text dimColor>Closed by {clean(item.by)} · {clean(item.instance).slice(-INSTANCE_SUFFIX)}</Text>
      <Text wrap="truncate-start">{clean(item.transcript)}</Text>
      {transcriptGap($, e, item.transcriptIncomplete)}
      {copyPath($, e, "copy:" + item.instance, item.transcript)}
    </Box>)}
  </Box>;
}

export async function managerPage($: EngineInterface, e: Pane, manager: Manager, view: View, chosen?: AgentRow) {
  const { rows } = view;
  const { Box, Button, Progress, Text } = $.ui.resolve(e);
  const { inset, width } = paneGrid(e);
  const current = await getManager($);
  const ui = chosen ? modelPicker(current, chosen) : current;
  if (ui.busy) return <Box flexDirection="column" paddingX={inset}>
    <Progress label={ui.busy === "create" && ui.prompt ? "Starting agent" : PROGRESS[ui.busy] || "Updating session"} />
    {chosen ? <Box flexDirection="column">
      <Button plain key={"row:" + chosen.id} onPress={() => toggleAgent($, chosen.id)}>‹ All · {clean(short(chosen))}</Button>
      {active(chosen) && chosen.revision && await turnControl($, e, chosen, "busy-stop")}
    </Box> : rows.filter(active).map(r => <Button plain key={"row:" + r.id} onPress={() => toggleAgent($, r.id)}>
      {clipLabel("› " + clean(short(r)) + " · " + clean(r.alias || r.agent), width)}
    </Button>)}
  </Box>;
  const narrow = e.props.bodyColumns < FULL_WIDTH;
  const size = <Button plain dimColor key="resize" onPress={() => resize($)}>
    {ui.large ? narrow ? "−" : "Compact" : narrow ? "+" : "Expand"}
  </Button>;
  const roomy = !!inset;
  const notice = !!ui.notice && <Box paddingX={inset}><Text color="warning">{ui.notice}</Text></Box>;
  const access = (manager.accessIssue || manager.configIssue) && <Text color="error">
    {[manager.accessIssue && "Check private access/defaults.json · built-in launches unavailable", manager.configIssue && clean(manager.configIssue)].filter(Boolean).join(" · ")}
  </Text>;
  if (!chosen && ui.page === "list") return dashboard($, e, view, manager, ui);
  const editorFirst = chosen && ui.tab === "chat" && e.props.scroll.bodyRows < SHORT_ROWS && turnProblem(chosen);
  const form = !chosen && ui.page === "new" && !ui.defaults;
  const vertical = form && !ui.confirm ? verticalLayout(e, manager.catalog) : undefined;
  const settings = form && !ui.confirm && ui.advanced;
  const reviewing = form && !!ui.confirm && ui.confirm !== "appending";
  const back = <Button plain key={chosen ? "row:" + chosen.id : "back"} onPress={async () => {
    if (chosen) return toggleAgent($, chosen.id);
    if (reviewing || settings) {
      if (await changeLaunch($, ui, settings ? { advanced: false } : {})) await focusField($, "new-prompt");
    } else if (ui.page === "new") {
      if (await changeLaunch($, ui, { ...RESET, page: "list" })) await refresh($);
    } else await patchManager($, { ...RESET, page: "list" });
  }}><Text color={ink.focus}>{settings && vertical ? "‹ New agent" : reviewing ? "‹ Edit" : "‹ Back"}</Text></Button>;
  return <Box flexDirection="column">
    <Box gap={roomy ? 2 : 1} paddingX={inset} justifyContent="space-between" marginBottom={roomy && form ? 1 : 0}>
      {back}
      {form && !ui.confirm && compactForm(e) ? cliToggle($, e, ui) : <Box flexGrow={1} flexShrink={1}>
        <Text bold color={form ? "text" : ink.focus} wrap="truncate-end">{chosen ? clean(chosen.alias || chosen.agent)
          : settings && vertical ? "Advanced · " + clean(ui.agent) : reviewing ? "Review task" : ui.page === "new" ? ui.defaults ? "Launch defaults" : "New agent" : "History"}</Text>
      </Box>}
      {chosen && !narrow && <Text dimColor>{clean(short(chosen))}</Text>}
      {form && !ui.confirm && !(vertical && settings) && !compactForm(e) && cliToggle($, e, ui)}
      {size}
    </Box>
    {access}
    {!editorFirst && notice}
    {chosen ? await detail($, e, ui, chosen) : ui.page === "new" ? launch($, e, manager, ui, rows, vertical)
      : ui.page === "history" ? <Box flexDirection="column" paddingX={inset}>{history($, e, manager)}</Box> : null}
    {editorFirst && notice}
  </Box>;
}
