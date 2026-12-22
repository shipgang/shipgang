import type { EngineInterface, RenderInput } from "claude-code";
import { clipLabel, ink, paneGrid, spacious } from "./appearance";
import type { AgentRow, MapUI, Planner, View } from "../types";
import { reviewLayout } from "./map-layout";
import { getMapUI, mapChange, stopReceipt } from "./map-state";
import { attention, roster, SOURCE, tag, title, type Member } from "./roster";
import { getView } from "./state";
import { openChat } from "./composer";
import { getManager } from "./controls";
import { navigate } from "./peers";
import { getTeam, go } from "./team-state";
import { stopNative } from "./native";
import { refresh } from "./activity";
import { planning } from "./team-goal";

type Pane = RenderInput<"Pane">;
const WIDE = 42;
const SHORT = 10;
const SMALL = 5;
const CHROME = 14;
const TREE_TAG = 5;
const TAG_WIDTH = 4;
const ROLE_WIDTH = 11;
const STATE_WIDTH = 13;
const status: Record<string, string> = {
  pending: "… Pending", running: "● Running", waiting: "? Waiting", paused: "Ⅱ Paused", idle: "○ Idle",
  completed: "✓ Turn ended", failed: "× Failed", killed: "× Stopped", starting: "… Starting",
  needs_input: "! Input", quarantined: "! Quarantined", offline: "× Offline", unavailable: "! Unavailable",
  closing: "… Closing", closed: "– Closed", lost: "× Lost", blocked: "! Blocked",
};
function label(m: Member) {
  const request = m.row?.requestKind;
  return m.reported ? "~ " + m.state : m.state === "needs_input" && request ? request === "permission" ? "! Permission" : "! Question"
    : status[m.state] ?? "? Unknown";
}
const color = (m: Member) => m.reported ? ink.quiet : m.state === "needs_input" ? ink.accent
  : attention(m) ? "warning" : m.state === "running" ? ink.running : ink.quiet;
const source = (m: Member) => m.row?.specialist ? "SP" : SOURCE[m.source];
const tree = (m: Member) => m.worktree ? " t" + m.worktree.slice(-TREE_TAG) : "";

async function openAgent($: EngineInterface, row: AgentRow) {
  const ui = await getManager($);
  if (ui.busy || ui.page === "new") { $.ui.toast("Finish the open agent form first"); return; }
  const current = (await getView($)).rows.find(r => r.id === row.id && r.instance === row.instance);
  if (!current?.instance) { $.ui.toast("Session changed · refresh Map"); return; }
  await openChat($, current, "map");
}

async function openBoard($: EngineInterface) {
  const ui = await getTeam($);
  if (ui.form || ui.busy || ui.pendingReceipt || ui.uncertain || ui.workerChoice) {
    $.ui.toast("Finish the open Team action first");
    return;
  }
  await navigate($, { page: "team", board: true });
  await go($, { tab: "workers" });
}

const stopping = new Set<string>();
async function stop($: EngineInterface, member: Member) {
  const { key, stop } = member;
  if (!stop || stopping.has(key)) return;
  stopping.add(key);
  try {
    const ui = await getMapUI($);
    if (ui.confirm !== stop.stamp || ui.selected !== key || ui.receipts?.[key]
      || !(await getView($)).graph?.native?.some(n => n.key === key && n.stop?.stamp === stop.stamp)) return;
    await stopReceipt($, key, "Stop requested · checking…");
    const text = await stopNative($, stop.id, stop.start, stop.stamp).catch(() => "Stop not confirmed · check /tasks");
    await stopReceipt($, key, text.startsWith("Not stopped") ? undefined : text);
    $.ui.toast(text);
  } finally { stopping.delete(key); await refresh($); }
}

function action($: EngineInterface, e: Pane, m: Member, ui: MapUI) {
  const { Button, Text } = $.ui.resolve(e);
  if (m.row?.instance) return <Button plain key={"map-open:" + m.row.instance} onPress={() => openAgent($, m.row!)}>Chat ›</Button>;
  if (m.source === "Board") return <Button plain key="map-team" onPress={() => openBoard($)}>Workers ›</Button>;
  if (!m.stop) return <Text dimColor>/tasks</Text>;
  if (ui.receipts?.[m.key]) return <Text color="warning">Check /tasks</Text>;
  return <Button plain key={"map-stop:" + m.stop.id} onPress={() => mapChange($, { selected: m.key, confirm: m.stop?.stamp, detail: true })}>
    <Text color="error" bold>Stop {tag(m)}…</Text></Button>;
}

function detail($: EngineInterface, e: Pane, m: Member, ui: MapUI, full: boolean) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const back = () => mapChange($, { detail: false });
  const compact = e.props.scroll.bodyRows <= SMALL;
  const receipt = ui.receipts?.[m.key];
  if (!full && spacious(e)) {
    const rail = <Text color={ink.focus} dimColor>│ </Text>;
    return <Box flexDirection="column" marginTop={ui.grouped ? 0 : 1}>
      <Box justifyContent="space-between" gap={1} paddingRight={2}>
        <Box flexShrink={1}>{rail}<Text bold color={ink.focus} wrap="truncate-end">{tag(m)}  ·  {m.source} {title(m)}</Text></Box>
        <Button plain dimColor key="map-more" onPress={() => mapChange($, { detail: true })}>Details ›</Button>
      </Box>
      <Box>{rail}<Text wrap="truncate-end" color={receipt ? "warning" : ink.quiet}>
        {receipt || [m.worktree && "Worktree" + tree(m), m.reported && "Last reported", m.detail || m.name].filter(Boolean).join(" · ")}
      </Text></Box>
      <Box justifyContent="space-between" paddingRight={2}>
        <Box>{rail}<Text color={color(m)}>{label(m)}</Text></Box>
        {action($, e, m, ui)}
      </Box>
    </Box>;
  }
  if (m.stop && ui.confirm === m.stop.stamp) return <Box flexDirection="column">
    <Text bold color="warning">Stop Claude · {tag(m)}?</Text>
    <Text wrap="truncate-end">{m.name}</Text>
    <Text wrap="truncate-end">{m.worktree ? "Tree" + tree(m) : label(m)} · no undo</Text>
    {!compact && m.worktree && <Text>{m.worktree}</Text>}
    <Box justifyContent="space-between">
      <Button plain key={"stop-confirm:" + m.key} onPress={() => stop($, m)}><Text bold color="error">Stop {tag(m)}</Text></Button>
      <Button plain key="stop-back" onPress={back}>Cancel</Button>
    </Box>
  </Box>;
  return <Box flexDirection="column">
    <Box justifyContent="space-between">
      {full ? <Button plain key="member-back" onPress={back}>‹ Map</Button> : <Text bold color={ink.focus}>{m.source}</Text>}
      <Text color={color(m)}>{label(m)}</Text>
    </Box>
    <Text bold color={ink.focus} wrap="truncate-end">{m.name}{tree(m)}</Text>
    {(!compact || !receipt) && <Text dimColor wrap="truncate-end">{m.reported ? "Last reported · " : ""}{m.detail || m.source}</Text>}
    {receipt && <Text color="warning" wrap="truncate-end">{receipt}</Text>}
    {full && !compact && m.worktree && <Text>Reported · {m.worktree}</Text>}
    <Box justifyContent="space-between">
      {full ? <Text dimColor>{m.source}</Text> : <Button plain key="map-more" onPress={() => mapChange($, { detail: true })}>Details ›</Button>}
      {action($, e, m, ui)}
    </Box>
  </Box>;
}

function pin($: EngineInterface, e: Pane, id: string, all: Member[], small: boolean) {
  const { Box, Text, Button } = $.ui.resolve(e);
  const m = all.find(item => item.key === id);
  if (!m || !attention(m)) return <Text key={id} dimColor>{m ? "✓ Cleared" : "– Not visible"} · refresh</Text>;
  const click = () => m.row?.instance ? openAgent($, m.row) : mapChange($, { selected: id, detail: true });
  return <Box key={id} gap={1} justifyContent="space-between">
    <Box flexShrink={1}><Text color={color(m)} bold wrap="truncate-end">{label(m)}{!small && <Text color="text"> · {title(m)}</Text>}</Text></Box>
    <Button plain key={"pin:" + id} onPress={click}><Text bold>{source(m)} {tag(m)}{!small && m.row?.instance ? " · Chat" : ""} ›</Text></Button>
  </Box>;
}

export async function live($: EngineInterface, e: Pane, view: View, p: Planner) {
  const { Box, Button, Text } = $.ui.resolve(e);
  if (!reviewLayout()) return <Text>Map needs 24 × 5</Text>;
  const { graph, notice } = view;
  const ui = await getMapUI($);
  const rows = e.props.scroll.bodyRows;
  const small = rows <= SHORT || e.props.bodyColumns < WIDE;
  const compact = rows <= SMALL;
  const { inset, width } = paneGrid(e);
  const roomy = !!inset;
  const all = roster(view);
  const alerts = all.filter(attention);
  const visible = ui.alerts ? alerts : all;
  const selected = all.find(m => m.key === ui.selected);
  const show = (m: Member) => mapChange($, { selected: m.key, detail: small });
  const lost = !graph || !graph.native || !!notice || !!graph.workerIssue;
  const missing = !graph ? "Refreshing Map…" : [!graph.native && "Claude", notice && "ACP", graph.workerIssue && "Board"].filter(Boolean).join(" + ") + " unavailable";
  const running = all.filter(m => !m.reported && m.state === "running").length;
  const total = all.length + (graph?.more ?? 0);
  const counts = "CL " + (graph?.native ? graph.native.length + (graph.more ?? 0) : "?") + "  AC " + (notice || !graph ? "?" : view.rows.length)
    + "  BW " + (graph?.workerIssue ? "?" : graph?.workers?.length ?? "–");
  const retry = <Button plain dimColor key="map-refresh" onPress={() => refresh($)}>Refresh</Button>;
  const message = p.busy ? "Starting · check Map" : p.uncertain ? "Outcome unknown · " + (p.uncertain.role ?? "check tasks") : undefined;
  const pins = graph?.pins ?? [];
  if (ui.detail && ui.selected) {
    if (selected) return detail($, e, selected, ui, true);
    return <Box flexDirection="column"><Text color="warning">Member unavailable</Text>
      <Box gap={1}><Button plain key="member-back" onPress={() => mapChange($, { detail: false, selected: undefined })}>‹ Map</Button>{retry}</Box></Box>;
  }
  const overflow = alerts.some(m => !pins.includes(m.key));
  const heading = ui.alerts ? small ? "All " : "All members · " : small ? "!" : "Needs you · ";
  const toggle = !ui.alerts && !alerts.length ? <Text color={ink.quiet}>{small ? "!0" : lost ? "Partial roster" : "No requests"}</Text>
    : <Button plain key="map-alerts" onPress={() => mapChange($, { alerts: !ui.alerts, page: 0 })}>
      <Text bold color={ink.accent}>{heading}{ui.alerts ? total : alerts.length}{lost ? "+?" : ""}{!ui.alerts && overflow && " ›"}</Text>
    </Button>;
  const start = !p.busy && <Button plain key="suggest-team" onPress={() => planning($)}>
    <Text bold color={p.uncertain ? "warning" : "text"}>{p.uncertain ? small ? "Check" : "Check launch" : small ? "Team" : "Plan in Team ›"}</Text>
  </Button>;
  const pageSize = small ? 2 : Math.max(2, rows - CHROME - (ui.grouped ? Object.keys(SOURCE).length : 0));
  const page = Math.max(0, Math.min(ui.page ?? 0, Math.ceil(visible.length / pageSize) - 1));
  const slice = visible.slice(page * pageSize, (page + 1) * pageSize);
  const prev = page > 0;
  const next = (page + 1) * pageSize < visible.length;
  const pages = <Box justifyContent="space-between">
    {prev ? <Button plain key="map-prev" onPress={() => mapChange($, { page: page - 1 })}>‹ Prev</Button> : <Text dimColor>First</Text>}
    <Text dimColor wrap="truncate-end">{page * pageSize + slice.length}/{visible.length}{!small && !!graph?.more && " · +" + graph.more + " Claude /tasks"}</Text>
    {next ? <Button plain key="map-next" onPress={() => mapChange($, { page: page + 1 })}>Next ›</Button> : <Text dimColor>End</Text>}
  </Box>;
  const row = (m: Member) => {
    const focused = ui.selected === m.key;
    const stateLabel = label(m);
    const statusWidth = roomy ? STATE_WIDTH : stateLabel.length;
    const lead = roomy ? focused ? "› " : "  " : focused ? "›" : "";
    const indent = roomy ? "  " : " ";
    const badge = source(m) + indent;
    const id = roomy ? tag(m).padEnd(TAG_WIDTH) : tag(m);
    const available = width - statusWidth - 1 - lead.length - badge.length - id.length;
    const suffix = tree(m).length <= available ? tree(m) : "";
    const cells = available - suffix.length - indent.length;
    const branch = ui.grouped && m.branch.length < cells ? m.branch : "";
    const name = title(m) || m.source;
    const role = clipLabel(roomy && !ui.grouped ? name.padEnd(ROLE_WIDTH) : name, cells - branch.length);
    return <Box key={m.key} gap={1} paddingX={inset}>
      <Box flexGrow={1} flexShrink={1}>
        <Button plain key={"member:" + m.key} onPress={() => show(m)}>
          <Text wrap="truncate-end">
            <Text bold color={ink.focus}>{lead}</Text>
            <Text color={ink.quiet}>{badge}</Text>
            <Text bold color={focused ? ink.focus : "text"}>{id}</Text>
            {!!role && indent}{branch}
            <Text bold={focused} color={focused ? ink.focus : "text"}>{role}</Text>
            <Text color={ink.quiet}>{suffix}</Text>
          </Text>
        </Button>
      </Box>
      <Box width={statusWidth} flexShrink={0}>
        {roomy && !m.reported && m.state === "running" ? <Text><Text color={ink.running}>● </Text><Text color={ink.quiet}>Running</Text></Text>
          : <Text color={color(m)} bold={attention(m)} wrap="truncate-end">{stateLabel}</Text>}
      </Box>
    </Box>;
  };
  if (compact && !ui.list) {
    const focus = ui.selected ? selected : all[0];
    const open = (alerts: boolean) => mapChange($, { alerts, list: true, page: 0 });
    return <Box flexDirection="column">
      <Box justifyContent="space-between">
        <Button plain key="map-menu" onPress={() => mapChange($, { menu: true })}>Menu</Button>
        {pins.length === 2 && retry}
        {!p.busy && <Button plain key="suggest-team" onPress={() => planning($)}>{p.uncertain ? "Check" : "Team"}</Button>}
      </Box>
      {pins[0] ? pin($, e, pins[0], all, true) : <Text wrap="truncate-end">{counts}</Text>}
      {pins[1] ? pin($, e, pins[1], all, true) : <Box justifyContent="space-between" gap={1}>
        <Text color={lost || message ? "warning" : "inactive"} wrap="truncate-end">{p.busy ? "Starting…" : p.uncertain ? "Unknown · check" : lost ? missing : message || running + " running"}</Text>{retry}
      </Box>}
      {pins.length === 2 && (message || lost) ? <Text color="warning" wrap="truncate-end">{message || missing}</Text> : focus ? <Box justifyContent="space-between">
        <Button plain key={"member:" + focus.key} onPress={() => show(focus)}>{source(focus)} {tag(focus)}{tree(focus)}</Button>
        <Text color={color(focus)}>{label(focus)}</Text>
      </Box> : <Text dimColor>{ui.selected ? "Member unavailable" : "No visible members"}</Text>}
      <Box justifyContent="space-between">
        <Button plain key="map-all" onPress={() => open(false)}>All {all.length}{graph?.more || lost ? "+" : ""}</Button>
        {alerts.length ? <Button plain key="map-alerts" onPress={() => open(true)}>!{alerts.length}{alerts.some(m => !pins.includes(m.key)) ? ">" : ""}</Button> : <Text dimColor>!0</Text>}
        {focus && !(pins.length === 2 && (message || lost)) && action($, e, focus, ui)}
      </Box>
    </Box>;
  }
  if (small) return <Box flexDirection="column">
    {compact ? <Box justifyContent="space-between">
      <Button plain key="map-back" onPress={() => mapChange($, { list: false, alerts: false, page: 0 })}>‹ Map</Button>{retry}{toggle}
    </Box> : <Box justifyContent="space-between">{retry}{toggle}{start}</Box>}
    {!compact && <Text dimColor wrap="truncate-end">{p.uncertain ? message : lost ? missing : message || counts}</Text>}
    {slice.length ? slice.map(row) : <Text dimColor>{ui.alerts ? "No visible alerts" : "No visible members"}</Text>}
    {pages}
  </Box>;
  if (roomy && !total && !lost && !pins.length && !ui.alerts && !ui.selected && !message) {
    const sources = [
      [SOURCE.Claude, "Claude", "Native agents"], [SOURCE.ACP, "ACP", "Managed sessions"],
      ["SP", "Specialist", "Restricted ACP sessions"], [SOURCE.Board, "Worker", "Current board only"],
    ];
    return <Box flexDirection="column">
      <Box flexDirection="column" padding={inset} backgroundColor={ink.surface}>
        <Box justifyContent="space-between">
          <Text bold color={ink.accent}>No members yet</Text>{retry}{start}
        </Box>
        <Text>Watch sessions and background agents here.</Text>
        <Text color={ink.quiet}>Choose New agent or Plan roles in Sessions.</Text>
      </Box>
      <Box flexDirection="column" marginTop={1} paddingX={inset}>
        <Text bold>Member sources</Text>
        {sources.map(([code, name, description]) => <Box key={code} gap={2}>
          <Text color={ink.quiet}>{code}</Text>
          <Box width={ROLE_WIDTH}><Text>{name}</Text></Box>
          <Text color={ink.quiet}>{description}</Text>
        </Box>)}
      </Box>
    </Box>;
  }
  const issue = p.uncertain ? message : lost ? graph?.workerIssue || missing : message;
  const specialists = view.rows.filter(r => r.specialist).length;
  const summary = lost ? counts : [
    (graph?.native?.length ?? 0) + (graph?.more ?? 0) + " Claude", (view.rows.length - specialists) + " ACP",
    specialists && specialists + " SP",
    graph?.workers && graph.workers.length + " BW",
  ].filter(Boolean).join("    ");
  return <Box flexDirection="column">
    <Box flexDirection="column" padding={inset} backgroundColor={roomy ? ink.surface : undefined}>
      <Box justifyContent="space-between" gap={1}>{toggle}{retry}{start}</Box>
      {pins.map(id => pin($, e, id, all, false))}
      {!pins.length && <Text color={ink.quiet}>{lost ? "Some sources unavailable" : all.length ? "No pending input in view" : "Start in Sessions"}</Text>}
      {pins.length < 2 && <Text color={ink.quiet} wrap="truncate-end">{summary}</Text>}
    </Box>
    <Box paddingX={inset}><Text color="warning" wrap="truncate-end">{issue || " "}</Text></Box>
    <Box paddingX={inset} justifyContent="space-between">
      <Text wrap="truncate-end"><Text bold>{ui.alerts ? "Alerts" : "Team"} · {ui.alerts ? alerts.length : total}{lost ? "+?" : ""}</Text>
        <Text color={running ? ink.running : ink.quiet}>   {running} running{graph?.more ? " shown" : ""}</Text>
      </Text>
      <Button plain dimColor key="map-group" onPress={() => mapChange($, { grouped: !ui.grouped })}>{ui.grouped ? "Flat list" : "Group by source"} ›</Button>
    </Box>
    {!slice.length && <Box paddingX={inset}><Text dimColor>{ui.alerts ? "No visible alerts" : lost ? "No visible members" : "No members yet"}</Text></Box>}
    {slice.map((m, i) => <Box key={m.key} flexDirection="column">
      {ui.grouped && slice[i - 1]?.source !== m.source && <Box paddingX={inset}><Text bold wrap="truncate-end">{m.source}{m.source === "Board" && " · " + graph?.board}</Text></Box>}
      {row(m)}
    </Box>)}
    {(next || prev) && <Box flexDirection="column" paddingX={inset}>{pages}</Box>}
    {!next && !prev && !!graph?.more && <Box paddingX={inset}><Text dimColor>+{graph.more} Claude · see /tasks</Text></Box>}
    {selected ? detail($, e, selected, ui, false) : <Box paddingX={inset}><Text dimColor>{ui.selected ? "Selection unavailable" : "CL Claude · AC ACP · SP Restricted · BW Board"}</Text></Box>}
  </Box>;
}
