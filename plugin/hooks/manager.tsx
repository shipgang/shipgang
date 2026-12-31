import type { EngineInterface, RenderInput } from "claude-code";
import { clipLabel, ink, paneGrid } from "./appearance";
import type { AgentRow, Manager, ManagerUI, View } from "../types";
import { changeLaunch } from "./controls";
import { cliToggle, compactForm, launch, RESET } from "./launch";
import { verticalLayout } from "./launch-layout";
import { focusField } from "./form-focus";
import { refresh, toggleAgent } from "./activity";
import { getManager } from "./manage";
import { detail } from "./manager-detail";
import { turnProblem } from "./composer";
import { location, navigate } from "./peers";
import { dashboard, sessionsOrigin } from "./dashboard";
import { isAsk } from "./session-list";
import { turnControl } from "./stop";
import { active, clean, short } from "./model";

type Pane = RenderInput<"Pane">;
const SHORT_ROWS = 10;
const PROGRESS: Record<string, string> = {
  defaults: "Saving launch defaults", create: "Starting idle agent", rename: "Saving alias", configure: "Applying setting",
  stop: "Stopping turn", close: "Closing session", revoke: "Revoking handoff",
};
function modelPicker(ui: ManagerUI, row: AgentRow): ManagerUI {
  if (ui.tab !== "settings" || !row.instance || ui.selected !== row.instance || !ui.picker?.startsWith("launch-model:") || !row.revision) return ui;
  if (ui.picker !== "launch-model:" + row.revision) return { ...ui, picker: "", notice: "Session changed · review Details" };
  const model = row.settings?.find(c => c.id === "model" && c.writable && c.options.length > 1 && c.options.some(o => o.value === c.current));
  const offered = model && !active(row) && !row.handoff && !row.uncollected && !row.accessWarning;
  return { ...ui, picker: offered ? "config:" + row.revision + ":" + model.id : "",
    notice: offered ? "Nothing sent · send from Chat when ready" : "No writable model offered · nothing sent" };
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
  const roomy = !!inset;
  const notice = !!ui.notice && <Box paddingX={inset}><Text color="warning">{ui.notice}</Text></Box>;
  const access = (manager.accessIssue || manager.configIssue) && <Text color="error">
    {[manager.accessIssue && "Check private access/defaults.json · built-in launches unavailable", manager.configIssue && clean(manager.configIssue)].filter(Boolean).join(" · ")}
  </Text>;
  if (!chosen && ui.page === "list") return dashboard($, e, view, manager, ui);
  if (chosen) {
    const asks = rows.filter(isAsk).length;
    const late = ui.tab === "chat" && e.props.scroll.bodyRows < SHORT_ROWS && turnProblem(chosen);
    return <Box flexDirection="column">
      {access && <Box paddingX={inset}>{access}</Box>}
      {!late && notice}
      {await detail($, e, ui, chosen, asks, sessionsOrigin())}
      {late && notice}
    </Box>;
  }
  const form = ui.page === "new" && !ui.defaults;
  const vertical = form && !ui.confirm ? verticalLayout(e, manager.catalog) : undefined;
  const settings = form && !ui.confirm && ui.advanced;
  const reviewing = form && !!ui.confirm;
  const fromSettings = ui.defaults && (await location($)).fromSettings;
  const back = <Button plain key="back" onPress={async () => {
    if (reviewing || settings) {
      if (await changeLaunch($, ui, settings ? { advanced: false } : {})) await focusField($, "new-prompt");
    } else if (await changeLaunch($, ui, { ...RESET, page: "list" })) {
      if (fromSettings) await navigate($, { page: "settings", peer: "" });
      else await refresh($);
    }
  }}><Text color={ink.focus}>{settings ? "‹ New agent" : reviewing ? "‹ Edit" : fromSettings ? "‹ Settings" : "‹ Sessions"}</Text></Button>;
  return <Box flexDirection="column">
    <Box gap={roomy ? 2 : 1} paddingX={inset} justifyContent="space-between" marginBottom={roomy && form ? 1 : 0}>
      {back}
      {form && !ui.confirm && !ui.advanced && compactForm(e) ? cliToggle($, e, ui) : <Box flexGrow={1} flexShrink={1}>
        <Text bold color={form ? "text" : ink.focus} wrap="truncate-end">{settings ? vertical ? "Advanced · " + clean(ui.agent) : "Advanced"
          : reviewing ? "Review task" : ui.defaults ? "Launch defaults" : "New agent"}</Text>
      </Box>}
    </Box>
    {access}
    {notice}
    {launch($, e, manager, ui, rows, vertical)}
  </Box>;
}
