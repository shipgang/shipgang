import type { EngineInterface, RenderInput } from "claude-code";
import type { AgentRow } from "../types";
import { refresh } from "./activity";
import { clipLabel, ink, labelCells } from "./appearance";
import { mapChange } from "./map-state";
import { clean, duration, short } from "./model";
import { navigate } from "./peers";
import { revise } from "./planner";
import type { Member } from "./roster";
import type { Session } from "./session-list";

type Pane = RenderInput<"Pane">;
const WIDE = 78;
const MEDIUM = 56;
const MIN_META = 38;
const ACTION = 16;
const STATUS = 14;
const WIDE_META = 28;
const MEDIUM_META = 19;
const REF = 9;
const MIN_KIND = 5;
const MS = 1000;

export function profile(row: AgentRow) {
  const t = row.telemetry;
  const sandbox = row.sandbox === "none" ? "no sandbox" : row.sandbox;
  return [t?.model, t?.effort, t?.mode, sandbox].filter(Boolean).join(" · ");
}

// Compare measured turns only. An agent with no timing data has no bar.
function intervals(rows: AgentRow[], width: number) {
  const turns = rows.flatMap(r => {
    const start = r.telemetry?.started;
    const end = r.telemetry?.ended ?? (start !== undefined && r.seconds !== undefined ? start + r.seconds * MS : undefined);
    return start !== undefined && end !== undefined && end > start ? [{ start, end, row: r }] : [];
  });
  const bars = new Map<AgentRow, string>();
  if (turns.length < 2 || width <= 0) return bars;
  const start = Math.min(...turns.map(t => t.start));
  const span = Math.max(...turns.map(t => t.end)) - start;
  for (const t of turns) {
    const from = Math.floor((t.start - start) * width / span);
    const to = Math.ceil((t.end - start) * width / span);
    bars.set(t.row, "·".repeat(from) + "━".repeat(to - from) + "·".repeat(width - to));
  }
  return bars;
}

export function timeline($: EngineInterface, e: Pane, rows: AgentRow[], width: number) {
  const { Box, Text } = $.ui.resolve(e);
  const label = Math.floor(width / 2);
  const bars = intervals(rows, width - label - 1);
  if (!bars.size) return null;
  return <Box flexDirection="column">
    <Text bold color={ink.quiet}>TURN TIMING</Text>
    {Array.from(bars, ([row, bar]) => <Box key={row.id} gap={1}>
      <Box width={label}><Text wrap="truncate-end">{clean(row.alias || row.agent)} · {short(row)}{row.seconds !== undefined && " · " + duration(row.seconds)}</Text></Box>
      <Text color={ink.focus}>{bar}</Text>
    </Box>)}
  </Box>;
}

// Leave the first cell to the host's hover marker. Metadata and title share one hit target.
export function sessionCard($: EngineInterface, e: Pane, r: Session, inline: boolean, gap: number, open: () => Promise<void>) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const width = e.props.bodyColumns;
  const wide = width >= WIDE;
  const metaWidth = !inline ? 0 : wide ? WIDE_META : width >= MEDIUM ? MEDIUM_META : width >= MIN_META ? REF : 0;
  const statusWidth = Math.min(STATUS, Math.floor(width / 2));
  const actionWidth = inline ? wide ? ACTION : 2 : 0;
  const titleWidth = Math.max(1, width - 4 - metaWidth - statusWidth - actionWidth);
  const space = (inline ? metaWidth - 1 : width - 4 - ACTION) - labelCells(r.ref) - 3;
  const source = r.cli + " · " + r.source;
  const meta = space < MIN_KIND ? r.ref : clipLabel(!inline || wide ? source : r.cli, space) + " · " + r.ref;
  const rail = <Text color="warning">{r.ask ? "▌ " : "  "}</Text>;
  const action = <Text color={ink.focus}>{r.action} ›</Text>;
  const target = r.target;
  const key = "member" in target && target.member.row ? "row:" + target.member.row.id : "inspect:" + r.key;
  return <Box key={r.key} flexDirection="column" marginBottom={gap} hover={{ backgroundColor: ink.surface }}>
    <Button plain key={key} onPress={open}><Box flexDirection="column" width={width - 2}>
      <Box justifyContent="space-between">
        {rail}
        <Box width={titleWidth}><Text bold wrap="truncate-end" hover={{ color: ink.focus }}>{clipLabel(r.name, titleWidth - 1)}</Text></Box>
        {metaWidth > 0 && <Box width={metaWidth}><Text color={ink.quiet} wrap="truncate-end">{meta}</Text></Box>}
        <Box width={statusWidth} justifyContent={inline ? "flex-start" : "flex-end"}>
          <Text color={r.color ?? ink.quiet} bold={r.ask} wrap="truncate-end">{clipLabel(clean(r.status), statusWidth)}</Text>
        </Box>
        {inline && <Box width={actionWidth} justifyContent="flex-end">{wide ? action : <Text color={ink.focus}>›</Text>}</Box>}
      </Box>
      {!inline && <Box justifyContent="space-between">
        {rail}<Box flexGrow={1}><Text color={ink.quiet} wrap="truncate-end">{meta}</Text></Box>{action}
      </Box>}
    </Box></Button>
  </Box>;
}

export async function onMap($: EngineInterface, key?: string) {
  await mapChange($, { selected: key, detail: !!key, menu: false, list: false, alerts: false });
  await navigate($, { page: "map", peer: "" });
  if (!key) await revise($, { open: false, offer: undefined });
  await refresh($);
}

async function tasks($: EngineInterface) {
  const commands = await $.command.list().catch(() => []);
  const matches = commands.filter(c => c.name === "tasks");
  if (matches.length !== 1 || matches[0]?.source !== "builtin") {
    $.ui.toast("Check /tasks in the main prompt");
    return;
  }
  await $.command.run({ command: "tasks" }).catch(() => $.ui.toast("Open /tasks in the main prompt"));
}

export function inspector($: EngineInterface, e: Pane, m: Member, back: () => void) {
  const { Box, Text, Button } = $.ui.resolve(e);
  const native = m.source === "Claude";
  const info = [m.reported && "Last reported", m.state, m.detail, m.worktree && "Worktree"].filter(Boolean).join(" · ");
  return <Box flexDirection="column">
    <Box justifyContent="space-between">
      <Button plain key="inbox-back" onPress={back}>‹ Back</Button>
      <Text color={ink.quiet}>{native ? e.props.bodyColumns < MIN_META ? "Claude bg" : "Claude background" : "Board worker"}</Text>
    </Box>
    <Text bold wrap="truncate-end">{clean(m.name)}</Text>
    <Text wrap="truncate-end">{clean(info)}</Text>
    <Box justifyContent="space-between">
      {native ? <Button plain key="inbox-tasks" onPress={() => tasks($)}>/tasks</Button> : <Text dimColor>Board-owned</Text>}
      <Button plain key={"inbox-map:" + m.key} onPress={() => onMap($, m.key)}><Text color={ink.focus}>Map ›</Text></Button>
    </Box>
  </Box>;
}
