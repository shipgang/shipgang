import type { EngineInterface, RenderInput } from "claude-code";
import { clipLabel, ink, labelCells } from "./appearance";
import { clean } from "./model";
import type { Member } from "./roster";
import { memberStatus, type Session } from "./session-list";

type Pane = RenderInput<"Pane">;
const MIN_META = 38;
const CLI_WIDTH = 12;
const SHORT_CLI = 6;
const STATUS_WIDTH = 14;
const SHORT_STATUS = 7;
const TINY = 32;
const MIN_TITLE = 9;

// The terminal paints our status marks in one cell; keep wide user text conservative.
const statusCells = (s: string) => labelCells(s.replace(/^[●✓○×–]/u, "*"));
export function sessionRows($: EngineInterface, e: Pane, rows: Session[], open: (r: Session) => Promise<void>) {
  const { Button, Text } = $.ui.resolve(e);
  const width = e.props.bodyColumns;
  const narrow = width < MIN_META;
  const labels = rows.map(r => {
    const cli = r.name === r.cli ? "" : r.cli;
    const agent = narrow || r.source === "Agent" ? cli : !cli ? r.source : r.source === "Background" ? "Claude bg" : cli + " · " + r.source;
    const status = width >= TINY ? r.status : r.kind === "Closed" ? "Closed" : r.status === "Permission" ? "Review"
      : r.status.replace(/^([●✓○×–!…Ⅱ?]) .*/u, "$1");
    return { agent, status: clipLabel(clean(status), width < TINY ? SHORT_STATUS : STATUS_WIDTH) };
  });
  const rail = narrow ? 1 : 2;
  const maxStatus = Math.max(0, ...labels.map(l => statusCells(l.status)));
  const maxCli = Math.min(narrow ? SHORT_CLI : CLI_WIDTH, Math.max(0, ...labels.map(l => labelCells(l.agent))));
  const columns = labels.map(({ agent, status }, i) => {
    const statusWidth = width < TINY ? statusCells(status) : maxStatus;
    const room = width - rail - statusWidth - "  › ".length;
    const cliWidth = width >= TINY ? maxCli : room > MIN_TITLE + labelCells(agent) ? labelCells(agent) : 0;
    const titleWidth = Math.max(1, room - cliWidth - Number(!!cliWidth));
    return { status, statusWidth, cli: clipLabel(agent, cliWidth), cliWidth, title: clipLabel(rows[i]!.name, titleWidth), titleWidth };
  });
  return rows.map((r, i) => {
    const { cli, cliWidth, status, statusWidth, titleWidth } = columns[i]!;
    let title = columns[i]!.title;
    if (columns.some((c, j) => j !== i && c.title === title && c.cli === cli)) {
      const room = titleWidth - labelCells(r.ref) - 1;
      title = room > 0 ? clipLabel(title, room) + " " + r.ref : clipLabel(r.ref.slice(-titleWidth), titleWidth);
    }
    const target = r.target;
    const key = "member" in target && target.member.row ? "row:" + target.member.row.id : "inspect:" + r.key;
    const done = r.status.startsWith("✓") || r.kind === "Closed";
    return <Button plain key={key} onPress={() => open(r)}>
      <Text wrap="truncate-end">
        <Text color="warning">{(r.ask ? "▌" : " ").padEnd(rail)}</Text>
        <Text bold={!done} dimColor={done}>{title}{" ".repeat(titleWidth - labelCells(title))} </Text>
        {cliWidth > 0 && <Text dimColor>{cli}{" ".repeat(cliWidth - labelCells(cli))} </Text>}
        <Text color={done ? ink.quiet : r.color} bold={r.ask}>{" ".repeat(statusWidth - statusCells(status))}{status} ›</Text>
      </Text>
    </Button>;
  });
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
  const narrow = e.props.bodyColumns < MIN_META;
  const info = [m.reported && "Last reported", memberStatus(m), m.detail, m.worktree && "Worktree"].filter(Boolean).join(" · ");
  return <Box flexDirection="column">
    <Box justifyContent="space-between">
      <Button plain key="inbox-back" onPress={back}>‹ Back</Button>
      <Text color={ink.quiet}>{e.props.bodyColumns < MIN_META ? "Claude bg" : "Claude background"}</Text>
    </Box>
    <Text bold wrap="truncate-end">{clean(m.name)}</Text>
    <Text wrap="truncate-end">{clean(info)}</Text>
    <Box justifyContent="space-between">
      <Button plain key="inbox-tasks" onPress={() => tasks($)}><Text color={ink.focus}>{narrow ? "Manage in /tasks ›" : "Stop or view in /tasks ›"}</Text></Button>
    </Box>
  </Box>;
}
