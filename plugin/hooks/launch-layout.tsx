import type { EngineInterface, RenderInput } from "claude-code";
import type { Manager, ManagerUI } from "../types";
import { clipLabel, ink, labelCells, paneGrid, primaryAction } from "./appearance";
import { elevatedAccess } from "./access";
import { changeLaunch } from "./controls";
import { permissionLines } from "./composer";
import { clean } from "./model";

type Pane = RenderInput<"Pane">;
type Vendor = Manager["catalog"][number];
export type VerticalLayout = { spaced: boolean; taskRows: number };
const SHORT_ROWS = 5;
const MIN_REVIEW_WIDTH = 24;
const NAME_WIDTH = 15;
const MAX_TASK_ROWS = 9;
const MIN_TASK_ROWS = 4;
// Leave room for the longest built-in warning, not just the selected profile.
const SETTINGS_ROWS = 6;
const DELIVERY_ROWS = 7;
const FORM_ROWS = 4 + 4 + SETTINGS_ROWS + DELIVERY_ROWS + 2;
const ROUTE_GAPS = 2;
const ROOM_FOR_GAPS = 8;

export function verticalLayout(e: Pane, catalog: Vendor[]): VerticalLayout | undefined {
  const { inset } = paneGrid(e);
  if (!inset || e.props.placement !== "dock") return;
  // Budget the whole catalog even when collapsed, so switches never move the task field.
  const available = e.props.scroll.bodyRows - FORM_ROWS - catalog.length;
  if (available < MIN_TASK_ROWS || catalog.some(v => labelCells(v.agent) > NAME_WIDTH - 3)) return;
  const spaced = available >= ROOM_FOR_GAPS;
  const taskRows = spaced ? Math.min(MAX_TASK_ROWS, available - ROUTE_GAPS) : Math.min(available, ROOM_FOR_GAPS - ROUTE_GAPS);
  return { spaced, taskRows };
}

export function agentList($: EngineInterface, e: Pane, catalog: Vendor[], ui: ManagerUI, choose: (v: Vendor) => Promise<void>) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { width } = paneGrid(e);
  return <Box flexDirection="column">
    <Box><Box width={NAME_WIDTH}><Text bold>Agent</Text></Box><Text dimColor>Launch profile</Text></Box>
    {catalog.map(v => {
      const selected = v.agent === ui.agent;
      const sandbox = selected ? ui.sandbox || v.sandbox : v.sandbox;
      const permission = selected ? ui.permission || v.permission : v.permission;
      const profile = [sandbox, permission].filter(Boolean).join(" · ") || clean(v.policy).split(" · ")[0]!;
      const warning = elevatedAccess(v, sandbox, permission) ? " ▲" : "";
      const label = <Text>
        <Text color={selected ? "text" : ink.focus} bold={selected}>{selected ? "● " : "○ "}{v.agent}{" ".repeat(NAME_WIDTH - 2 - labelCells(v.agent))}</Text>
        <Text color={selected ? "text" : ink.quiet}>{clipLabel(profile, width - NAME_WIDTH - 1 - warning.length)}{warning}</Text>
      </Text>;
      return selected ? <Box key={v.agent} backgroundColor={ink.surface}>{label}</Box>
        : <Box key={"group:" + v.agent} hover={{ backgroundColor: ink.surface }}><Button plain key={"vendor:" + v.agent} onPress={() => choose(v)}>{label}</Button></Box>;
    })}
  </Box>;
}

// The host and the parent form each own a row. Only the last page has a launch action.
export function pagedLaunch($: EngineInterface, e: Pane, ui: ManagerUI, fields: string[], elevated: boolean,
  start: () => Promise<void>, edit: () => Promise<void>, expandable: boolean, canChooseAccess: boolean) {
  const { Box, Text, Button } = $.ui.resolve(e);
  const { width, inset } = paneGrid(e);
  const { placement, scroll } = e.props;
  const height = scroll.bodyRows - 2 - inset - Number(placement === "dock" && scroll.bodyRows > SHORT_ROWS);
  const choice = ui.confirm;
  const idle = choice === "model";
  const lines = fields.flatMap(line => permissionLines(line, Math.max(2, width - 2), true));
  if (height < 3 || width < MIN_REVIEW_WIDTH) return <Text color="warning">Enlarge to review launch</Text>;
  const size = height - 1;
  const total = Math.ceil(lines.length / size) + 1;
  const picker = "review:" + width + ":" + height;
  const page = ui.picker === picker && ui.offset && ui.offset < total ? ui.offset : 0;
  const move = async (offset: number, acknowledged = false) => {
    await changeLaunch($, ui, { confirm: choice, picker, offset, acknowledged });
  };
  const counter = (page + 1) + "/" + total;
  const controls = "Edit Next".length + (canChooseAccess ? " Access".length : 0) + (!page && expandable ? " Full".length : 0);
  const prev = page > 0 ? <Button plain key="launch-prev" onPress={() => move(page - 1)}>Prev</Button>
    : <Button plain key="edit-launch" onPress={edit}>Edit</Button>;
  if (page < total - 1) return <Box flexDirection="column" paddingX={inset}>
    <Box height={size} flexDirection="column" key="launch-page">
      {lines.slice(page * size, (page + 1) * size).map(line => <Text>{line || " "}</Text>)}
    </Box>
    <Box gap={1}>
      {prev}
      <Button plain key="launch-next" onPress={() => move(page + 1)}><Text color={ink.focus}>Next</Text></Button>
      {canChooseAccess && <Button plain key="review-access" onPress={async () => {
        await changeLaunch($, ui, { confirm: choice, picker: "review-access" });
      }}><Text color={ink.focus}>Access</Text></Button>}
      {!page && expandable && <Button plain key="show-task" onPress={async () => {
        await changeLaunch($, ui, { confirm: choice, picker, offset: 0, fullTask: !ui.fullTask });
      }}>{ui.fullTask ? "Less" : "Full"}</Button>}
      {width > controls + counter.length && <Text dimColor>{counter}</Text>}
    </Box>
  </Box>;
  const label = idle ? "Open agent" : choice === "via" ? "Ask Claude" : "Send task";
  return <Box flexDirection="column" paddingX={inset}>
    <Text color={idle ? ink.quiet : "warning"} bold wrap="truncate-end">
      {idle ? "No task sent" : "May cost money"} · {ui.agent}
    </Text>
    {elevated ? <Button plain key="ack-access" onPress={() => move(page, !ui.acknowledged)}>
      {ui.acknowledged ? "[x]" : "[ ]"} I reviewed access
    </Button> : <Text wrap="truncate-end">{fields.at(-1)}</Text>}
    <Box justifyContent="space-between">
      {prev}
      {(!elevated || ui.acknowledged) && <Button plain key={"start:" + choice} onPress={start}>
        <Text {...(idle ? { color: ink.focus } : primaryAction)}> {label} </Text>
      </Button>}
    </Box>
  </Box>;
}
