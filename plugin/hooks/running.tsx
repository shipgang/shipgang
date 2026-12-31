import type { EngineInterface, RenderInput } from "claude-code";
import type { PeerList, RunningPeer } from "../types";
import { clipLabel, ink, labelCells, paneGrid, primaryAction } from "./appearance";
import { canAsk } from "./live-chat";
import { connectedRows, connection, connectPeer, disconnect, needsCheck, pairByCopy, pairingBlocked, post, type Link } from "./connections";
import { refresh } from "./activity";
import { draft } from "./outbox";
import { getDraft } from "./state";
import { conversationKey, loadRunning, location, navigate, peerRevision, runningKey } from "./peers";
import { ALLOW_DWELL_MS } from "./permission-state";
import { permissionLines } from "./composer";
import { focusField } from "./form-focus";

type Pane = RenderInput<"Pane">;
const REF = 8;
const SMALL = 38;
const BADGE = 12;
const TALL = 16;
const PREVIEW_ROWS = 13;
const PREVIEW_COLUMNS = 42;
const WIDE = 72;
const MIN_ROWS = 5;
const MIN_COLUMNS = 24;

export function bodyRows(e: Pane) {
  const { placement, scroll: { bodyRows: rows } } = e.props;
  return rows - (placement === "dock" && rows > MIN_ROWS ? 2 : 1);
}

export function cardRows(e: Pane) {
  return e.props.placement === "dock" && e.props.scroll.bodyRows >= TALL && e.props.bodyColumns >= SMALL ? 3 : 1;
}

export function matchingRunning(rows: RunningPeer[] | undefined, filter: string) {
  const query = filter.trim().toLowerCase().split(/\s+/);
  const all = new Map(connectedRows().map(row => [conversationKey(row), row]));
  for (const row of rows ?? []) if (!all.has(conversationKey(row))) all.set(conversationKey(row), row);
  return Array.from(all.values()).filter(row => query.every(term => [row.name, row.cli, row.id, row.route ?? "manual"].some(value => value.toLowerCase().includes(term))));
}

export function sessionTag(row: RunningPeer) {
  const link = connection(runningKey(row));
  if (needsCheck(row) || link?.unknown || (link?.closed && (link.pending || link.busy || (!link.connected && link.copied))) || (link?.failed && !link.refused)) return "Check";
  return link ? link.closed ? "Closed" : link.connected ? "Chat" : "Joining"
    : row.blocked ? "Busy" : !row.route || row.noSender ? "Manual" : row.route === "orca" ? "Orca" : "Native";
}

const routeName = (row: RunningPeer) => !row.route || row.noSender ? "Manual"
  : row.route === "orca" ? "Orca" : row.route === "queue" ? "Queue" : "Muse";

type Card = {
  key: string; title: string; cli: string; ref: string; source: string; state: string; action: string;
  warn?: boolean; ask?: boolean; connected?: boolean; open?: () => Promise<unknown>;
  extra?: { key: string; label: string; onPress: () => Promise<unknown> };
};

const RULE_LABEL = "Auto-connect ›";
const SEND_LABEL = " Send invitation ";
const PAIR_LABEL = "Pair by copy ›";
type OpenRule = (cli: string) => Promise<unknown>;

export function terminalCard($: EngineInterface, e: Pane, card: Card) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const full = paneGrid(e).width;
  const dock = cardRows(e) > 1;
  const action = card.action + " ›";
  const wide = full >= WIDE;
  const compact = full < SMALL;
  const fit = (width: number) => {
    const status = clipLabel(card.ask ? "? Ask" : card.state, Math.max(4, width - card.ref.length - "    …  ".length));
    const remaining = width - 2 - status.length - 1 - Number(!!card.ask);
    const meta = wide ? card.cli + " · " + card.source : width >= SMALL ? card.cli : "";
    const identity = meta ? clipLabel(meta, remaining - card.ref.length - " ·   ".length - (wide ? action.length + 1 : 0)) + " · " + card.ref : card.ref;
    return { width, status, identity, nameCells: remaining - (dock ? 0 : identity.length + 1 + (wide ? action.length + 1 : 0)) };
  };
  // A dock card puts the second button in its spacer row; a one-line row only when the whole name still fits, else it stays on the invitation page.
  const room = card.extra && !dock && !compact ? fit(full - card.extra.label.length - 1) : undefined;
  const beside = room && labelCells(card.title) <= room.nameCells ? card.extra : undefined;
  const below = dock ? card.extra : undefined;
  const { width, status, identity, nameCells } = beside ? room! : fit(full);
  const color = card.warn ? "warning" : card.connected ? ink.running : ink.quiet;
  const first = compact && card.source !== "Native" && nameCells >= "ab… c…".length
    ? clipLabel(card.cli, Math.floor(nameCells / 2)) + " " + card.title : card.title;
  const row = <Box flexDirection="column" width={width - 2}>
    <Box justifyContent="space-between">
      {card.ask && <Text color="warning">▌</Text>}
      <Box flexGrow={1} flexShrink={1}>
        <Text bold wrap="truncate-end" hover={{ color: ink.focus }}>{clipLabel(first, nameCells)}</Text>
      </Box>
      {!dock && <Text dimColor>{identity} </Text>}
      <Text color={color} bold={card.warn}>{status}</Text>
      {!dock && wide && <Text color={ink.focus}> {action}</Text>}
    </Box>
    {dock && <Box justifyContent="space-between">
      <Text dimColor>{clipLabel(card.cli + " · " + card.source, width - action.length - card.ref.length - "   ·  ".length)} · {card.ref}</Text>
      <Text color={ink.focus}>{action}</Text>
    </Box>}
  </Box>;
  const main = card.open ? <Button key={card.key} plain onPress={card.open}>{row}</Button> : row;
  const pick = beside || below;
  const extra = pick && <Button key={pick.key} plain onPress={pick.onPress}><Text color={ink.focus}>{pick.label}</Text></Button>;
  return <Box key={"group:" + card.key} flexDirection="column" marginBottom={dock && !below ? 1 : 0} hover={card.open ? { backgroundColor: ink.surface } : undefined}>
    {beside ? <Box gap={1}>{main}{extra}</Box> : main}
    {below && <Box justifyContent="flex-end" width={width - 2}>{extra}</Box>}
  </Box>;
}

export function runningRows($: EngineInterface, e: Pane, rows: RunningPeer[], rulesOff: string[], openRule: OpenRule) {
  if (!rows.length) return null;
  const { Box } = $.ui.resolve(e);
  const { inset } = paneGrid(e);
  return <Box flexDirection="column" paddingX={inset}>
    {rows.map(row => {
      const inspect = runningKey(row);
      const link = connection(inspect);
      const tag = sessionTag(row);
      const descriptive = cardRows(e) > 1 || e.props.bodyColumns >= WIDE;
      const state = tag === "Chat" && link?.pending ? link.taken ? "Picked up" : "Queued"
        : descriptive && (tag === "Native" || tag === "Orca") ? "○ Not linked" : descriptive && tag === "Chat" ? "● Connected" : tag;
      const action = tag === "Check" ? "Check status" : link ? link.closed ? "Inspect" : link.connected ? "Open chat" : "View invite"
        : row.blocked ? "Inspect" : tag === "Manual" ? "Pair by copy" : "Review invite";
      return terminalCard($, e, { key: "inspect:" + inspect, title: row.name, cli: row.cli, ref: row.id.slice(0, REF),
        source: routeName(row), state, action, warn: tag === "Check", connected: tag === "Chat",
        open: () => openTerminal($, e, inspect),
        extra: !link && !row.blocked && tag !== "Check" && rulesOff.includes(row.cli)
          ? { key: "auto-rule:" + inspect, label: RULE_LABEL, onPress: () => openRule(row.cli) } : undefined });
    })}
  </Box>;
}

export function pairButton($: EngineInterface, e: Pane, short = false) {
  if (pairingBlocked()) return null;
  const { Button } = $.ui.resolve(e);
  return <Button plain key="pair-copy" onPress={() => pairByCopy($)}>{short ? "Pair ›" : "Pair by copy ›"}</Button>;
}

function delivery(link: Link, short: boolean) {
  if (link.unknown || link.closed && (link.pending || link.busy)) return short ? "Check · do not resend" : "Delivery unconfirmed · do not resend";
  if (link.pending) return link.taken ? short ? "Picked up · waiting" : "Picked up · awaiting answer" : "Queued · awaiting pickup";
  if ((link.failed || (link.closed && link.copied)) && !link.refused && !link.connected) return short ? "Check · do not resend" : "Request unconfirmed · do not resend";
  if (link.refused && short) return link.status.startsWith("Orca rejected") ? "Not sent · pair by copy" : "Not sent · check target";
  if (link.manual && !link.connected && !link.closed) return link.copied ? "Paste once · unverified" : "Manual · unverified";
  if (short && !link.connected && !link.closed) return "Waiting for join";
  if (link.manual && link.connected && !link.closed) return "Connected · unverified";
  return link.status;
}

export async function backFromPeer($: EngineInterface) {
  const nav = await location($);
  if (nav.page !== "peers") return;
  if (nav.fromSessions) {
    await navigate($, { page: "agents", peer: "" });
    await refresh($);
  } else await navigate($, { inspect: undefined, peer: "" });
}

function history($: EngineInterface, e: Pane, link: Link, height: number, reply: boolean) {
  const { Box, Text, Button } = $.ui.resolve(e);
  const size = Math.max(1, height - 1);
  const pages = [...link.lines].reverse().flatMap(entry => {
    const lines = permissionLines(entry.text, e.props.bodyColumns, true);
    return Array.from({ length: Math.ceil(lines.length / size) }, (_, i) => ({
      from: entry.from, reply: entry.reply, text: lines.slice(i * size, (i + 1) * size),
    }));
  });
  const page = Math.min(link.transcript ?? 0, pages.length - 1);
  const move = (to: number) => { link.transcript = to; $.ui.invalidate("ui.render"); };
  const visible = pages[page]!;
  return <Box flexDirection="column">
    <Box justifyContent="space-between">
      <Text dimColor>{visible.from === "You" ? "You" : visible.reply ? "Reply" : "Note"}</Text>
      {reply && <Button plain key="link-compose" onPress={() => {
        link.composing = true;
        $.ui.invalidate("ui.render");
        return focusField($, link.field);
      }}><Text color={ink.focus}>Write</Text></Button>}
      {page > 0 && <Button plain key="link-newer" onPress={() => move(page - 1)}>‹</Button>}
      {pages.length > 1 && <Text dimColor>{page + 1}/{pages.length}</Text>}
      {page + 1 < pages.length && <Button plain key="link-older" onPress={() => move(page + 1)}>›</Button>}
    </Box>
    {visible.text.map((line, i) => <Text key={String(i)} color={visible.from === "Peer" ? ink.focus : ink.quiet}>{line || " "}</Text>)}
  </Box>;
}

function linkEditor(e: Pane, link: Link) {
  const compact = bodyRows(e) < BADGE || paneGrid(e).width < SMALL;
  const canWrite = link.connected && !link.closed && !link.pending && !link.unknown;
  const switchable = compact && canWrite && link.lines.at(-1)?.from === "Peer";
  return { compact, canWrite, switchable, showReply: switchable && !link.composing };
}

export async function openTerminal($: EngineInterface, e: Pane, inspect: string, fromSessions = false) {
  await navigate($, fromSessions ? { page: "peers", peer: "", inspect, fromSessions } : { inspect });
  const link = connection(inspect);
  if (!link || link.busy || paneGrid(e).width < MIN_COLUMNS || bodyRows(e) < 4) return;
  const { canWrite, showReply } = linkEditor(e, link);
  if (canWrite && !showReply) await focusField($, link.field);
}

async function linked($: EngineInterface, e: Pane, link: Link) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const { width } = paneGrid(e);
  const rows = bodyRows(e);
  const { compact, canWrite, switchable, showReply } = linkEditor(e, link);
  const short = width < SMALL;
  const value = await getDraft($, link.field);
  const invitation = link.invitation;
  const ref = link.row.id.slice(0, REF);
  const disconnectLabel = link.closed ? "Dismiss" : link.connected ? "Disconnect" : "Close link";
  const latest = link.lines.at(-1);
  const title = compact ? ref : clipLabel(link.row.name, width - disconnectLabel.length - 4);
  const status = clipLabel(delivery(link, short), width);
  const remind = link.idle && !link.closed && !link.unknown && !link.taken;
  const revision = peerRevision();
  const active = async () => (await location($)).inspect === link.key && revision === peerRevision() && connection(link.key) === link;
  const copy = async (surface: Pane["surface"]) => {
    if (!invitation || !(await active()) || link.invitation !== invitation || link.copied || pairingBlocked()) return;
    link.copied = true;
    try {
      const copied = await $.ui.copy({ text: invitation, surface });
      if (!copied.isCopied) link.copied = false;
      $.ui.toast(copied.isCopied ? "Paste once in the selected conversation" : "Clipboard unavailable");
    } catch { $.ui.toast("Copy unconfirmed · check clipboard"); }
    $.ui.invalidate("ui.render");
  };
  return <Box flexDirection="column">
    <Box justifyContent="space-between">
      <Button plain key="inspect-back" onPress={() => backFromPeer($)}>{"‹ " + title}</Button>
      <Button plain key="link-end" onPress={async () => {
        if (!await active()) return;
        await Promise.all([backFromPeer($), disconnect($, link)]);
      }}>{disconnectLabel}</Button>
    </Box>
    {!compact && <Text dimColor>{link.manual ? "Unverified · " : ""}{link.row.cli} · {ref} · {routeName(link.row)}</Text>}
    {(!remind || !compact) && <Text color={link.unknown || link.failed || link.closed ? "warning" : link.connected ? ink.running : ink.focus}>{status}</Text>}
    {remind && <Button key="link-resume" plain onPress={async press => {
      if (!await active() || !link.idle || link.closed || link.unknown) return;
      const copy = await $.ui.copy({ text: "Please read our existing ShipGang connection with the same trusted helper and read HANDLE 120, using the exact handle from this conversation. Do not join again or repeat a send.", surface: press.surface });
      $.ui.toast(copy.isCopied ? "Paste in the connected CLI" : "Clipboard unavailable");
    }}><Text color={ink.focus}>{compact ? link.pending ? "Queued · Copy reminder" : link.manual ? "Unverified · Copy nudge" : "No wake · Copy reminder" : "No automatic wake · Copy read reminder"}</Text></Button>}
    {!link.manual && !link.connected && !link.closed && !link.failed && <Button plain key="link-path" onPress={async press => {
      if (!await active() || link.connected || link.closed || link.failed) return;
      const copy = await $.ui.copy({ text: $.plugin.root + "/skills/live-chat/scripts/live.mjs", surface: press.surface });
      $.ui.toast(copy.isCopied ? "Verify the path before sharing it with the CLI" : "Clipboard unavailable");
    }}><Text color={ink.focus}>{compact ? "Copy helper path" : "Asked for the helper? Copy path"}</Text></Button>}
    {!!invitation && !link.copied && (pairingBlocked() ? <Text color="warning">Check previous request</Text> : <Button key="link-copy" plain onPress={press => copy(press.surface)}>
      <Text color={ink.focus} bold>Copy connection request</Text></Button>)}
    {!link.connected && !link.closed && <Text dimColor>{link.manual ? "3 min to join · no undo" : compact ? "Closing cannot recall" : "Up to 3 min to join. Closing cannot recall."}</Text>}
    {canWrite && !showReply && <Box flexDirection="column" marginTop={compact ? 0 : 1}>
      <Input key={link.field} rows={compact ? 1 : 2} value={value} placeholder="Write a message…" submitLabel={short ? "" : "keep draft"}
        onInput={text => draft($, link.field, text)} onSubmit={text => draft($, link.field, text)} />
      <Box justifyContent="space-between">
        {switchable && <Button key="link-latest" plain onPress={() => { link.composing = false; $.ui.invalidate("ui.render"); }}>‹ Reply</Button>}
        {link.busy || !canAsk(value) ? <Text dimColor>{link.busy ? "Sending…" : value ? "Plain text only" : "Send"}</Text>
          : <Button key="link-send" plain onPress={() => post($, link, value)}><Text {...primaryAction}> Send </Text></Button>}
      </Box>
    </Box>}
    {!compact && link.connected && !link.closed && <Text dimColor>30 min idle limit · plain text only</Text>}
    {!!latest && (!compact || !canWrite || showReply) && history($, e, link,
      rows - (compact ? 2 : 4 + Number(!!remind) + (canWrite ? 4 : 0)), !!showReply)}
  </Box>;
}

// Discard the review on navigation, resize or a changed route, including a return to the same geometry.
let review: { binding: string; since: number } | undefined;
export async function runningDetail($: EngineInterface, e: Pane, selected: string, { running, scanIssue, rulesOff }: PeerList, openRule: OpenRule) {
  const link = connection(selected);
  const { Box, Button, Text } = $.ui.resolve(e);
  const { inset, width } = paneGrid(e);
  const rows = bodyRows(e);
  const row = running?.find(item => runningKey(item) === selected);
  const back = <Button plain key="inspect-back" onPress={() => backFromPeer($)}>‹ Back</Button>;
  const refresh = <Button plain key="inspect-refresh" onPress={() => loadRunning($)}>Refresh</Button>;
  if (!row || link || row.blocked || needsCheck(row) || width < MIN_COLUMNS || rows < 4) {
    review = undefined;
    if (link && width >= MIN_COLUMNS && rows >= 4) return linked($, e, link);
    if (!row || width < MIN_COLUMNS || rows < 4 || needsCheck(row)) return <Box flexDirection="column" paddingX={inset}>
      <Box justifyContent="space-between">{back}{refresh}</Box>
      <Text color="warning">{!row ? scanIssue || "Session changed. Select it again." : needsCheck(row) ? "Check the previous request in the target CLI. Do not resend." : "Need 24 × 5"}</Text>
    </Box>;
  }
  const direct = !!row.route && !row.noSender;
  const previous = connectedRows().find(item => conversationKey(item) === conversationKey(row));
  if (previous || (!direct && pairingBlocked())) {
    review = undefined;
    return <Box flexDirection="column" paddingX={inset}>
      <Box justifyContent="space-between">{back}{refresh}</Box>
      <Text color="warning">Check previous request</Text>
      {previous && <Button plain key="inspect-existing" onPress={() => openTerminal($, e, runningKey(previous))}>Open existing link ›</Button>}
    </Box>;
  }
  const source = routeName(row);
  const ref = row.id.slice(0, REF);
  const compact = rows < PREVIEW_ROWS || width < PREVIEW_COLUMNS;
  const tight = rows === 4;
  const sep = width < "opencode · Manual · 12345678".length ? " " : " · ";
  const identity = clipLabel(row.cli, width - source.length - REF - 2 * sep.length) + sep + source + sep + ref;
  const cost = row.route === "queue" || row.route === "orca" ? "May queue a paid turn" : "May start a paid turn";
  const binding = JSON.stringify([selected, row.name, row.noSender, row.blocked, row.mapped, width, rows, e.props.placement, peerRevision()]);
  if (review?.binding !== binding) review = { binding, since: await $.clock.now() };
  const frame = review;
  const revision = peerRevision();
  const send = async () => {
    const now = await $.clock.now();
    if (frame !== review || binding !== review.binding || revision !== peerRevision()) return;
    if (now - frame.since < ALLOW_DWELL_MS) { $.ui.toast("Check the target first"); return; }
    review = undefined;
    await connectPeer($, row);
    if (!connection(selected)) $.ui.invalidate("ui.render");
  };
  const name = clipLabel(row.name, width - (tight ? "‹ Back  Refresh".length : 0));
  // The invitation's own label comes first; the rule's button wraps under it when both don't fit.
  const rule = rulesOff?.includes(row.cli) && <Button key="inspect-auto-rule" plain onPress={() => openRule(row.cli)}>{RULE_LABEL}</Button>;
  const together = rule && labelCells(RULE_LABEL) + 1 + labelCells(direct ? SEND_LABEL : PAIR_LABEL) <= width;
  return <Box flexDirection="column" paddingX={inset}>
    <Box justifyContent="space-between">
      {back}{tight && <Text bold>{name}</Text>}{refresh}
    </Box>
    {!tight && <Box marginTop={compact ? 0 : 1}><Text bold>{name}</Text></Box>}
    <Button key="inspect-copy-id" plain onPress={async press => {
      const copy = await $.ui.copy({ text: row.id, surface: press.surface });
      $.ui.toast(copy.isCopied ? "ID copied" : "Clipboard unavailable");
    }}><Text color={ink.quiet}>{identity}</Text></Button>
    {row.blocked ? <Text color="warning">Busy · refresh later</Text> : <Box flexDirection="column" marginTop={compact ? 0 : 1}>
      {!compact && <Text><Text bold color={ink.accent}>┆ Draft  </Text>{direct ? "One chat invitation via " + source : "Manual pairing · unverified"}</Text>}
      {!compact && direct && <Text dimColor>┆ Local ShipGang Connect v1: join … 120</Text>}
      <Text bold color="warning">{compact ? "Paid turn · no recall" : "┆ " + cost + "."}</Text>
      {!compact && <Box flexDirection="column">
        <Text>┆ Closing cannot recall it.</Text>
        <Text>┆ Up to 3 minutes to join.</Text>
        <Text dimColor>{direct ? "Invite only a terminal you trust." : row.noSender ? "Outside Orca · paste once in the CLI." : "No direct route · paste once in the CLI."}</Text>
      </Box>}
      <Box marginTop={compact ? 0 : 1} justifyContent={together ? "space-between" : "flex-end"}>
        {together && rule}
        <Button key="connect-peer" plain onPress={send}>{direct ? <Text {...primaryAction}>{SEND_LABEL}</Text> : <Text color={ink.focus} bold>{PAIR_LABEL}</Text>}</Button>
      </Box>
      {rule && !together && !tight && <Box justifyContent="flex-end">{rule}</Box>}
    </Box>}
  </Box>;
}
