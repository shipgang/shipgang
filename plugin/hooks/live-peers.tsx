import type { EngineInterface, RenderInput } from "claude-code";
import type { AgentRow, LiveChat, LiveTarget } from "../types";
import { clipLabel, ink, paneGrid, primaryAction } from "./appearance";
import { askLive, canAsk, chooseLive, dismissLive, inviteText, liveFilter, liveKey, liveState, refreshLive, showManaged } from "./live-chat";
import { bodyRows, cardRows, terminalCard } from "./running";
import { permissionLines } from "./composer";
import { pairingBlocked } from "./connections";
import { loadPeers, navigate } from "./peers";
import { draft } from "./outbox";
import { getDraft, getView } from "./state";
import { badge, clean, short } from "./model";

type Pane = RenderInput<"Pane">;
const SHORT = 13;
const NARROW = 36;
const REF = 8;
const COMPACT_ID_SPACE = 5;
const ID_SPACE = 10;
const PAGE_MAX = 16;
const MIN_ROWS = 5;
const MIN_WIDTH = 24;
const stamp = (item: LiveTarget) => item.id.slice(0, REF);

let reading: { binding: string; page: number } | undefined;

function result($: EngineInterface, e: Pane, job: NonNullable<LiveChat["job"]>, compact: boolean) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const answered = job.state === "answered";
  const text = answered ? job.text! : job.state === "offline" ? job.text || "Select a fresh listener."
    : compact ? "Do not resend.\nCheck the recipient." : "Check with the recipient. Do not resend.";
  const lines = permissionLines(text, e.props.bodyColumns, true);
  const space = bodyRows(e) - (compact ? 2 : 4);
  const size = lines.length > space ? space - 1 : space;
  const pages = Math.ceil(lines.length / size);
  const binding = JSON.stringify([job.token, job.state, e.props.bodyColumns, size]);
  const page = reading?.binding === binding ? reading.page : 0;
  const move = (page: number) => { reading = { binding, page }; $.ui.invalidate("ui.render"); };
  return <Box flexDirection="column">
    <Box justifyContent="space-between">
      <Text bold color={answered ? ink.running : "warning"}>{answered ? "Peer reply" : job.state === "offline" ? "Not sent" : "Unconfirmed"}</Text>
      <Button key="live-done" plain onPress={() => dismissLive($, job.token)}>Dismiss</Button>
    </Box>
    {lines.slice(page * size, (page + 1) * size).map((line, i) => <Text key={String(i)} color={answered ? undefined : "warning"}>{line || " "}</Text>)}
    {pages > 1 && <Box justifyContent="space-between">
      {page > 0 && <Button key="reply-prev" plain onPress={() => move(page - 1)}>‹ Prev</Button>}
      <Text dimColor>{page + 1}/{pages}</Text>
      {page + 1 < pages && <Button key="reply-next" plain onPress={() => move(page + 1)}>Next ›</Button>}
    </Box>}
  </Box>;
}

async function chat($: EngineInterface, e: Pane, to: LiveTarget, job: LiveChat["job"]) {
  const { Box, Text, Button, Input } = $.ui.resolve(e);
  const compact = e.props.scroll.bodyRows < SHORT || e.props.bodyColumns < NARROW;
  const key = liveKey(to);
  const value = await getDraft($, key);
  const issue = value && !canAsk(value);
  const cells = e.props.bodyColumns - REF - (compact ? COMPACT_ID_SPACE : ID_SPACE);
  const cli = compact && to.cli ? clipLabel(to.cli, Math.floor(cells / 2)) + " " : "";
  const target = cli + clipLabel(to.name, cells - cli.length) + " · " + stamp(to);
  return <Box flexDirection="column">
    <Box justifyContent="space-between">
      <Button plain key="live-back" onPress={() => chooseLive($)}>{compact ? "‹" : "‹ List"}</Button>
      <Button key="live-id" plain onPress={async press => {
        const copied = await $.ui.copy({ text: to.id, surface: press.surface });
        $.ui.toast(copied.isCopied ? "Full reference copied" : "Clipboard unavailable");
      }}><Text color={ink.focus} bold>{target}</Text></Button>
    </Box>
    {!compact && <Text dimColor>{clipLabel(to.cli || "CLI", e.props.bodyColumns - " · One-time listener".length)} · One-time listener</Text>}
    {job ? <Box flexDirection="column" marginTop={compact ? 0 : 1}>
      {job.state === "waiting" ? <Box flexDirection="column">
        <Text color={ink.focus}>Waiting for reply…</Text>
        <Text dimColor maxLines={compact ? 2 : 4}>{value}</Text>
        {!compact && <Text dimColor>You can leave this view while waiting.</Text>}
      </Box> : result($, e, job, compact)}
    </Box> : <Box flexDirection="column" marginTop={compact ? 0 : 1}>
      <Text color="warning">{compact ? "Unverified · no recall" : "Unverified · cannot recall this ask"}</Text>
      <Input key={key} rows={compact ? 1 : 3} value={value} placeholder="Ask a question…" submitLabel={e.props.bodyColumns < NARROW ? "" : "keep draft"}
        onInput={text => draft($, key, text)} onSubmit={text => draft($, key, text)} />
      {issue ? <Text color="warning">Plain text · 4000 max</Text> : <Box gap={1}>
        {canAsk(value) ? <Button key="live-send" plain onPress={() => askLive($, to, value)}>
          <Text {...primaryAction}> Ask once </Text>
        </Button> : <Text dimColor>Ask once</Text>}
        <Text dimColor>2m wait</Text>
      </Box>}
      {!compact && <Text dimColor>One question · never send secrets.</Text>}
    </Box>}
  </Box>;
}

type Row = { name: string; tag: string; ref: string; key: string; target?: LiveTarget; managed?: AgentRow };
function choices(state: LiveChat, agents: AgentRow[]) {
  const rows: Row[] = state.items.map(target => ({ name: target.name, tag: (target.cli ? target.cli + " · " : "") + "Listening",
    ref: stamp(target), key: liveKey(target), target }));
  for (const row of agents) {
    if (!row.instance || row.origin === "team" || row.status === "closed") continue;
    rows.push({ name: clean(row.alias || row.agent), tag: (row.alias ? clean(row.agent) + " · " : "") + "ShipGang", ref: short(row), key: "shipgang:" + row.instance, managed: row });
  }
  const query = state.filter.trim().toLowerCase();
  return rows.filter(r => [r.name, r.ref, r.tag, r.target?.id, r.managed?.id, r.managed?.cwd].some(v => v?.toLowerCase().includes(query)));
}

export async function livePage($: EngineInterface, e: Pane) {
  const { Box, Text, Button, Input } = $.ui.resolve(e);
  const { width, inset } = paneGrid(e);
  const height = e.props.scroll.bodyRows;
  const small = height < SHORT || width < NARROW;
  const [state, view] = await Promise.all([liveState($), getView($)]);
  const back = async () => { await navigate($, { live: false }); await loadPeers($); };
  if (width < MIN_WIDTH || height < MIN_ROWS) return <Button plain key="live-exit" onPress={back}>‹ Back · need 24×5</Button>;
  if (state.chosen) return chat($, e, state.chosen, state.job);
  const rows = choices(state, view.manager && !view.notice ? view.rows : []);
  const job = state.job;
  const blocked = job || pairingBlocked();
  const available = bodyRows(e);
  const notes = !small && available >= SHORT;
  const size = Math.min(PAGE_MAX, Math.max(1, Math.floor((available - 3 - Number(notes) - Number(!!state.notice && available > 4)) / cardRows(e))));
  const start = Math.min(state.offset, Math.max(0, rows.length - 1));
  const end = Math.min(rows.length, start + size);
  const invite = !blocked && <Button key="live-invite" plain onPress={async press => {
    if ((await liveState($)).job || pairingBlocked()) return;
    try {
      const { name, text } = inviteText($);
      const copied = await $.ui.copy({ text, surface: press.surface });
      if (copied.isCopied) await liveFilter($, name, 0, true);
      $.ui.toast(copied.isCopied ? "Paste into the other CLI · it shows here by itself" : "Clipboard unavailable");
    } catch { $.ui.toast("Could not copy invitation"); }
  }}><Text color={ink.focus} bold>{small ? "Invite" : "Copy invite"}</Text></Button>;
  const clear = <Button plain key="live-clear" onPress={() => liveFilter($, "")}>Clear</Button>;
  return <Box flexDirection="column">
    <Box justifyContent="space-between" paddingX={inset}>
      <Button plain key="live-exit" onPress={back}>{small ? "‹ Back" : "‹ Terminals"}</Button>
      {job ? <Button key="live-result" plain onPress={() => chooseLive($, job.to)}>
        <Text bold color={job.state === "unknown" ? "warning" : ink.focus}>{job.state === "waiting" ? "Waiting" : job.state === "unknown" ? "Check" : "Result"} ›</Text>
      </Button> : state.invited ? clear : invite}
      <Button key="live-refresh" plain dimColor onPress={() => refreshLive($)}>{state.scan ? "…" : "Refresh"}</Button>
    </Box>
    {notes && <Text dimColor wrap="truncate-end">{state.invited ? "Paste once in the CLI · it shows here by itself." : "Ask a listener once or open an agent."}</Text>}
    <Input key="live-search" value={state.filter} placeholder={small ? "Search…" : "CLI, name, ID or project"} submitLabel="filter"
      onInput={value => liveFilter($, value)} onSubmit={value => liveFilter($, value)} />
    {!!state.notice && (available > 4 || rows.length <= 1) && <Text color="warning">{state.notice}</Text>}
    {!rows.length && !state.scan && !state.notice && (state.invited ? <Text>Paste once in the other CLI</Text>
      : state.filter.trim() ? <Box gap={1}><Text>No matches</Text>{clear}</Box>
      : <Box flexDirection="column" paddingX={inset}>
        <Text bold>No reachable listeners</Text>
        {!blocked && <Text dimColor>Invite → paste in the other CLI</Text>}
      </Box>)}
    <Box flexDirection="column" paddingX={inset}>
      {rows.slice(start, end).map(row => terminalCard($, e, {
        key: "pick:" + row.key, title: row.name, cli: row.target?.cli ?? row.managed?.agent ?? "CLI", ref: row.ref,
        source: row.managed ? "Agent" : "Listener", state: row.managed ? badge(row.managed).text : "Listening",
        action: row.managed ? "Open agent" : job ? "In use" : "Ask once", warn: row.managed?.status === "needs_input",
        ask: row.managed?.status === "needs_input" && !!row.managed.pending,
        open: row.managed ? () => showManaged($, row.managed!) : job ? undefined : () => chooseLive($, row.target),
      }))}
    </Box>
    {(start > 0 || end < rows.length) && <Box justifyContent="space-between">
      {start > 0 && <Button plain key="live-prev" onPress={() => liveFilter($, state.filter, Math.max(0, start - size))}>‹ Prev</Button>}
      <Text dimColor>{state.notice && available === 4 ? "Partial" : start + 1 + "–" + end + "/" + rows.length}</Text>
      {end < rows.length && <Button plain key="live-next" onPress={() => liveFilter($, state.filter, end)}>Next ›</Button>}
    </Box>}
  </Box>;
}
