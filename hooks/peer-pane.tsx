import type { EngineInterface, RenderInput } from "claude-code";
import { clipLabel, ink, labelCells, paneGrid, primaryAction } from "./appearance";
import { address, loadPeers, location, members, navigate, peerPending, peerRevision, runningKey, sendPeer } from "./peers";
import { deliveryState, getDraft } from "./state";
import { openLive } from "./live-chat";
import { backFromPeer, bodyRows, cardRows, matchingRunning, runningDetail, runningRows, pairButton, sessionTag, terminalCard } from "./running";
import { livePage } from "./live-peers";
import { openSettings, settingsPage } from "./auto-settings";
import type { AutoCLI } from "../shared/auto-connect";
import { appsPage } from "./apps";
import { deliver, draft } from "./outbox";
import { permissionLines } from "./composer";
import { refresh as refreshSessions } from "./activity";
import { focusField } from "./form-focus";

const FILTER_MAX = 96;
const SHORT_PANEL = 9;
const MIN_HEADER = 40;
const TOOLS_WIDTH = "Pair by copy ›  Ask once  Setup".length;
const MIN_ROWS = 5;
const MIN_COLUMNS = 24;
const OPEN_HINT = "Open a CLI in another terminal. It shows here.";
type Pane = RenderInput<"Pane">;

const searchKey = (cli: string | undefined, filter: string) => JSON.stringify([cli, filter]);
const REF_SUFFIX = " [abcdef]".length;
let reading: { key: string; page: number } | undefined;

export async function openNative($: EngineInterface, peer: string, fromSessions = false) {
  await navigate($, fromSessions ? { page: "peers", peer, fromSessions } : { peer });
  const key = "peer:" + peer;
  const [last, list] = await Promise.all([deliveryState($, key), members($)]);
  const target = list.items.find(p => address(p) === peer);
  if (target && !peerPending(target.ref) && last?.state !== "sending" && last?.state !== "unknown") await focusField($, key);
}

async function compose($: EngineInterface, e: Pane, target: string) {
  const { Box, Button, Text, Input } = $.ui.resolve(e);
  const width = e.props.bodyColumns;
  const compact = bodyRows(e) < SHORT_PANEL || width < MIN_HEADER;
  const key = "peer:" + target;
  const revision = peerRevision();
  const binding = JSON.stringify([key, revision, width, bodyRows(e)]);
  const read = (page?: number) => {
    reading = page === undefined ? undefined : { key: binding, page };
    $.ui.invalidate("ui.render");
  };
  if (reading?.key === binding) {
    const lines = permissionLines(target, width);
    const size = Math.max(1, bodyRows(e) - 1);
    const page = reading.page;
    return <Box flexDirection="column">
      {lines.slice(page * size, (page + 1) * size).map((line, i) => <Text key={String(i)}>{line}</Text>)}
      <Box justifyContent="space-between">
        <Button plain key="peer-compose" onPress={() => read()}>‹ Message</Button>
        {page > 0 && <Button plain key="address-prev" onPress={() => read(page - 1)}>Prev</Button>}
        {(page + 1) * size < lines.length && <Button plain key="address-next" onPress={() => read(page + 1)}>Next</Button>}
      </Box>
    </Box>;
  }
  const [value, previous, list] = await Promise.all([getDraft($, key), deliveryState($, key), members($)]);
  const recipient = list.items.find(peer => address(peer) === target);
  const receipt = recipient && peerPending(recipient.ref) && previous?.state !== "sending"
    ? { state: "unknown" as const, message: "Check · do not resend" } : previous;
  const locked = receipt?.state === "sending" || receipt?.state === "unknown";
  const send = async () => {
    const current = await deliveryState($, key);
    if (reading?.key === binding || current?.state === "unknown" || current?.state === "sending" || await getDraft($, key) !== value || revision !== peerRevision()) return;
    await deliver($, key, value, async () => revision === peerRevision() ? sendPeer($, target, value)
      : { state: "error", message: "Not sent · check recipient" });
  };
  return <Box flexDirection="column">
    <Box justifyContent="space-between">
      <Button plain key="back" onPress={() => backFromPeer($)}>‹ Back</Button>
      <Text color="warning">{compact ? "Claude · may cost" : "May start a paid Claude turn"}</Text>
    </Box>
    {labelCells(target) + 4 <= width ? <Text color={ink.focus} bold>To  {target}</Text>
      : <Button plain key="peer-address" onPress={() => read(0)}><Text color={ink.focus} bold>
        {clipLabel(target.slice(0, -REF_SUFFIX), width - REF_SUFFIX - 2) + target.slice(-REF_SUFFIX)} ›
      </Text></Button>}
    {!compact && <Text dimColor>Native Claude · replies in main chat</Text>}
    {!locked && <Input key={key} rows={compact ? 1 : 3} value={value} label="You" placeholder={width < MIN_HEADER ? "Message…" : "Write a message…"}
      submitLabel={width < MIN_HEADER ? "" : "keep draft"} onInput={text => draft($, key, text)} onSubmit={text => draft($, key, text)} />}
    <Box gap={1}>
      {!locked && (value.trim() ? <Button plain key={"send:" + key} onPress={send}><Text {...primaryAction}> Send </Text></Button> : <Text dimColor>Send</Text>)}
      {receipt && (receipt.state !== "queued" || !value) && <Box flexShrink={1}>
        <Text color={receipt.state === "queued" ? ink.running : "warning"} wrap="truncate-end">
          {receipt.state === "unknown" ? "Check · do not resend" : receipt.message}
        </Text>
      </Box>}
    </Box>
  </Box>;
}

// Keep a record key rather than a page number when a refresh changes the order.
let browser: { query: string; first?: string } = { query: "" };

export async function searchPeers($: EngineInterface, terminal: boolean) {
  browser = { query: searchKey(undefined, "") };
  await loadPeers($, terminal);
}

async function reviewRule($: EngineInterface, cli: string) {
  await navigate($, { inspect: undefined });
  await openSettings($, undefined, cli as AutoCLI, true);
}

export async function peersPage($: EngineInterface, e: Pane, terminal: boolean, waiting: number) {
  const { Box, Button, Text, Input } = $.ui.resolve(e);
  const { peer, filter, apps, appsAlias, live, inspect, settings, setupCli } = await location($);
  if (terminal && settings) return settingsPage($, e, settings);
  if (terminal && inspect) return runningDetail($, e, inspect, await members($), cli => reviewRule($, cli));
  if (terminal && live) return livePage($, e);
  if (terminal && apps) return appsPage($, e, apps, appsAlias);
  if (peer) return compose($, e, peer);
  const { items, loading, notice, running, scanIssue, rulesOff } = await members($);
  const { width, inset } = paneGrid(e);
  const rows = e.props.scroll.bodyRows;
  const back = <Button plain key="agents" onPress={async () => {
    await navigate($, { page: "agents", peer: "" });
    await refreshSessions($);
  }}>‹ Sessions{waiting > 0 && width >= MIN_HEADER && <Text color="warning"> · {waiting}{waiting === 1 ? " ask" : " asks"}</Text>}</Button>;
  if (width < MIN_COLUMNS || rows < MIN_ROWS) return <Box>{back}<Text> Need 24 × 5</Text></Box>;
  const roomy = rows >= SHORT_PANEL;
  const narrow = width < MIN_HEADER;
  const tight = rows === MIN_ROWS;
  const claudeOnly = setupCli === "claude";
  const standalone = !!setupCli && !claudeOnly;
  const terminals = terminal && !claudeOnly ? matchingRunning(running, filter).filter(r => !setupCli || r.cli === setupCli) : [];
  const needle = filter.trim().toLowerCase();
  const matches = standalone ? [] : items.filter(p => "claude".includes(needle) || address(p).toLowerCase().includes(needle));
  const issue = [!standalone && notice, terminal && !claudeOnly && scanIssue].filter(Boolean).join(" · ");
  const keys = [...terminals.map(runningKey), ...matches.map(m => address(m))];
  const query = searchKey(setupCli, filter);
  if (browser.query !== query) browser = { query };
  const update = (text: string) => navigate($, { filter: text.slice(0, FILTER_MAX) });
  const search = !setupCli && (!!filter || !!keys.length);
  const stride = cardRows(e);
  const tools = terminal && !setupCli;
  const toolsRows = !tools ? 0 : roomy ? 4 : 1;
  const controls = 1 + toolsRows + Number(search) + Number(!!setupCli && roomy);
  const space = rows - controls - Number(!!issue && !tight);
  const pages = keys.length * stride + Number(!!issue && tight) > space;
  const limit = Math.max(1, Math.floor((space - Number(pages)) / stride));
  const start = Math.max(0, keys.indexOf(browser.first ?? ""));
  const end = Math.min(keys.length, start + limit);
  const page = (at: number) => { browser.first = keys[Math.max(0, at)]; $.ui.invalidate("ui.render"); };
  const tags = new Set(terminals.map(sessionTag));
  const hint = claudeOnly ? "Native Claude messages · not helper chat" : tags.has("Check") || tags.has("Joining")
    ? "Check the existing request · don’t resend" : tags.has("Chat") ? "Open Chat to continue a connection."
    : tags.has("Manual") ? "Manual: select a session to pair by copy." : "Select a session to review the invitation.";
  const refresh = <Button plain key="refresh" onPress={() => loadPeers($, terminal)}><Text {...primaryAction}> Refresh </Text></Button>;
  const input = <Input key="filter" value={filter} placeholder={narrow ? "CLI, name or ID" : "Filter by CLI, name or ID"} submitLabel={narrow ? "" : "filter"}
    onInput={update} onSubmit={update} />;
  const localStart = Math.max(0, start - terminals.length);
  return <Box flexDirection="column">
    <Box justifyContent="space-between" paddingX={inset}>
      {setupCli ? <Button plain key="setup-all" onPress={() => navigate($, { setupCli: undefined })}>‹ All</Button> : back}
      {!narrow && (!waiting || setupCli) && <Text bold>{setupCli || (terminal ? "Find terminal" : "Claude sessions")}</Text>}
      {refresh}
    </Box>
    {search && input}
    {roomy && setupCli && <Box paddingX={inset}><Text dimColor wrap="truncate-end">{hint}</Text></Box>}
    {!!issue && (!tight || !keys.length || !pages || keys.length === 1) && <Text color="warning" wrap="truncate-end">{tight ? "Partial · check terminal" : issue}</Text>}
    {!keys.length && <Box flexDirection="column" paddingX={inset}>
      {loading ? <Text dimColor>Finding sessions…</Text> : !issue && <Text>{needle ? "No matches" : claudeOnly ? "No other Claude sessions" : narrow ? "No other terminals" : "No other terminals found."}</Text>}
      {!loading && !setupCli && terminal && !needle && !issue && space >= 2 && <Text dimColor>{width >= OPEN_HINT.length ? OPEN_HINT : "Open a CLI · it shows here"}</Text>}
      {!loading && standalone && <Box flexDirection="column"><Text dimColor>Open CLI · it shows here</Text>{pairButton($, e)}</Box>}
    </Box>}
    {runningRows($, e, terminals.slice(start, end), rulesOff ?? [], cli => reviewRule($, cli))}
    {end > terminals.length && <Box flexDirection="column" paddingX={inset}>
      {matches.slice(localStart, end - terminals.length).map(p => terminalCard($, e, {
        key: "choose:" + p.ref, title: p.name, cli: "Claude", source: "Native", ref: "[" + p.ref + "]",
        state: peerPending(p.ref) ? "Check" : p.status, warn: peerPending(p.ref),
        action: peerPending(p.ref) ? "Check status" : "Message", open: () => openNative($, address(p)),
      }))}
    </Box>}
    {(start > 0 || end < keys.length) && <Box justifyContent="space-between" paddingX={inset}>
      {start > 0 && <Button plain key="peers-prev" onPress={() => page(start - limit)}>‹ Prev</Button>}
      <Text color={issue ? "warning" : ink.quiet}>{issue && tight ? "Partial" : start + 1 + "–" + end + "/" + keys.length}</Text>
      {end < keys.length && <Button plain key="peers-next" onPress={() => page(end)}>Next ›</Button>}
    </Box>}
    {tools && <Box flexDirection={roomy ? "column" : "row"} justifyContent="space-between" paddingX={inset}>
      {roomy && <Text dimColor>Other ways to connect</Text>}
      {pairButton($, e, !roomy && width < TOOLS_WIDTH)}
      <Button plain key="live-open" onPress={() => openLive($)}>{roomy ? "Ask once ›" : "Ask once"}</Button>
      <Button plain key="peer-settings" onPress={() => openSettings($)}>{roomy ? "Auto-connect rules ›" : "Setup"}</Button>
    </Box>}
  </Box>;
}
