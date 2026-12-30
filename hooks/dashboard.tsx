import { type EngineInterface, type RenderInput } from "claude-code";
import type { Manager, ManagerUI, PeerList, View } from "../types";
import { refresh } from "./activity";
import { openChat } from "./composer";
import { focusField } from "./form-focus";
import { openNative } from "./peer-pane";
import { switchPage } from "./navigation";
import { openTerminal } from "./running";
import { ink, primaryAction } from "./appearance";
import { getManager } from "./controls";
import { diagnostics } from "./diagnostics";
import { inspector, sessionRows } from "./inbox";
import { startForm } from "./launch";
import { resize } from "./manage";
import { clean } from "./model";
import { loadPeers, location, members, navigate } from "./peers";
import { browser, closedSessions, sameTarget, sessions, type Session } from "./session-list";
import { getView, selectedId } from "./state";
import { boardWorker } from "./team-goal";
import { copyPath, transcriptGap } from "./manager-detail";

type Pane = RenderInput<"Pane">;
const WIDE = 38;
const SHORT = 5;
const DOCK_MIN = 15;
const SEARCH_MARGIN = 20;
const TINY_MARGIN = 8;
const SEARCH_WIDE = 68;
const DOCK_CHROME = 5;
const HOME_FOOTER = 1;
const FULL_FOOTER = "   New agent   Find terminal Narrower pane ".length;
const INSTANCE_SUFFIX = 8;
const SHORT_PAGER = 30;

let screen = browser();
export function resetSessions() { screen = browser(); }
export function sessionsHome() { return !screen.list && !screen.detail; }
export function leaveSessions() { screen.leave(); }
export function sessionsOrigin() { return screen.list ? "All sessions" : "Sessions"; }

async function sessionListVisible($: EngineInterface, view: View) {
  if (!view.shown || !view.manager || view.notice || screen.detail) return false;
  const [ui, selected, health] = await Promise.all([getManager($), selectedId($), diagnostics($)]);
  return ui.page === "list" && !ui.busy && !selected && !health;
}

async function browsing($: EngineInterface) {
  const [nav, view] = await Promise.all([location($), getView($)]);
  if (nav.page === "agents" && await sessionListVisible($, view)) return view;
}

// Keep slow terminal adapters off the command path and out of the refresh loop.
export function scheduleDiscovery($: EngineInterface) {
  $.clock.after(0, async () => {
    if (await browsing($)) await loadPeers($);
  });
}

export async function sessionScroll($: EngineInterface, by: number): Promise<boolean> {
  const list = screen.list;
  if (!list || !await browsing($) || screen.list !== list || screen.detail) return false;
  screen.move(by);
  $.ui.invalidate("ui.render");
  return true;
}

function browse($: EngineInterface, rows: Session[]) {
  screen.begin(rows);
  $.ui.invalidate("ui.render");
  return focusField($, "session-search");
}

function partial(view: View, peers: PeerList) {
  const data = view.roster;
  return [!data?.native && "Claude bg unavailable", data?.workerIssue && clean(data.workerIssue),
    data?.more && "+" + data.more + " Claude · see /tasks", peers.notice && "Partial Claude list", peers.scanIssue && "Partial terminals",
    peers.loading && "Finding terminals…"].filter(Boolean).join(" · ");
}

export async function locateSession($: EngineInterface, key: string) {
  const [ui, nav, view] = await Promise.all([getManager($), location($), getView($)]);
  if (nav.page !== "team" || nav.board) return;
  if (ui.busy || ui.page !== "list") { $.ui.toast("Finish the open agent form first"); return; }
  const row = view.rows.find(r => r.instance && "acp:" + r.instance === key);
  resetSessions();
  if (row) { await openChat($, row, "team", view.manager?.server); return; }
  await navigate($, { page: "agents", peer: "" });
  await refresh($);
  const current = await browsing($);
  const match = current && sessions(current, await members($), false).find(s => s.key === key);
  if (match) { screen.opened(match); $.ui.invalidate("ui.render"); }
  else $.ui.toast("Session unavailable · check Sessions or /tasks");
}

async function openSession($: EngineInterface, e: Pane, session: Session, server: string) {
  const from = screen, list = screen.list;
  const [view, peers] = await Promise.all([browsing($), members($)]);
  const matches = view && screen === from && screen.list === list && !screen.detail && view.manager?.server === server
    ? ("closed" in session.target ? closedSessions(view.manager) : sessions(view, peers, e.surface === "terminal")).filter(r => sameTarget(r, session)) : [];
  const item = matches[0];
  if (!item || matches.length !== 1) {
    $.ui.toast("Session changed · choose it again");
    return;
  }
  const target = item.target;
  if ("closed" in target) { screen.opened(item); $.ui.invalidate("ui.render"); return; }
  if ("member" in target) {
    const row = target.member.row;
    if (target.member.source === "Board") return boardWorker($, target.member.task);
    if (!row) { screen.opened(item); $.ui.invalidate("ui.render"); return; }
    if (await openChat($, row, "agents", server)) from.opened(item);
    return;
  }
  if ("peer" in target) await openNative($, target.peer, true);
  else await openTerminal($, e, target.inspect, true);
  from.opened(item);
}

function allSessions($: EngineInterface, e: Pane, rows: Session[], height: number, inline: boolean, issue: string, loading: boolean,
  open: (item: Session) => Promise<void>) {
  const { Box, Text, Button, Input } = $.ui.resolve(e);
  const width = e.props.bodyColumns;
  const narrow = width < WIDE;
  const list = screen.list!;
  const capacity = Math.max(1, height - (inline ? 2 : DOCK_CHROME));
  const { start, count, slice } = screen.page(rows, capacity);
  const end = start + slice.length;
  const filtered = !!list.query;
  const reload = async () => {
    if (screen.list === list && await browsing($)) await Promise.all([refresh($), loadPeers($, e.surface === "terminal")]);
  };
  const redraw = () => $.ui.invalidate("ui.render");
  const input = (value: string) => {
    if (list !== screen.list) return;
    screen.change(value);
    redraw();
  };
  const field = <Input rows={1} key="session-search" label={narrow ? "Find" : "Search"} value={list.query}
    placeholder={width >= SEARCH_WIDE ? "Name, CLI, project or ID" : narrow ? "ID" : "Name or ID"}
    submitLabel={inline && narrow ? "" : "filter"} onInput={input} onSubmit={input} />;
  const back = () => { if (screen.list === list) screen.back(); redraw(); };
  const turn = (by: number) => { if (screen.list === list) screen.turn(by); redraw(); };
  const range = count ? start + 1 + "–" + end + (width < SHORT_PAGER ? "/" : " of ") + count : loading ? "Finding…" : "0 results";
  const suffix = loading && count ? " …" : "";
  const incomplete = !!issue && !loading;
  const arrows = narrow;
  const prev = arrows ? "‹" : "‹ Prev", next = arrows ? "›" : "Next ›";
  const pager = <Box justifyContent="space-between" gap={1}>
    {start ? <Button plain key="inbox-prev" onPress={() => turn(-1)}>{prev}</Button> : <Text dimColor>{prev}</Text>}
    <Text color={incomplete ? "warning" : "text"}>{range}{suffix}{incomplete && (narrow ? " partial" : " · Partial")}</Text>
    {end < count ? <Button plain key="inbox-next" onPress={() => turn(1)}>{next}</Button> : <Text dimColor>{next}</Text>}
  </Box>;
  return <Box flexDirection="column">
    <Box justifyContent="space-between">
      <Button plain key="inbox-back" onPress={back}><Text color={ink.focus}>{narrow ? "‹" : "‹ Sessions"}</Text></Button>
      {inline ? <Box width={width - (narrow ? TINY_MARGIN : SEARCH_MARGIN)}>{field}</Box> : <Text bold>All sessions</Text>}
      {filtered ? <Button plain key="session-reset" onPress={() => input("")}><Text color={ink.focus}>Reset</Text></Button>
        : loading ? <Text dimColor>Loading</Text>
        : <Button plain key="session-refresh" onPress={reload}><Text color={ink.focus}>Refresh</Text></Button>}
    </Box>
    {!inline && <Box flexDirection="column" marginTop={1} marginBottom={1}>{field}</Box>}
    <Box flexDirection="column" height={capacity}>
      {sessionRows($, e, slice, open)}
      {!count && <Text dimColor wrap="truncate-end">{loading ? "Finding sessions…" : filtered ? "No matches · try Reset"
        : issue || "No open sessions"}</Text>}
    </Box>
    {pager}
  </Box>;
}

export async function dashboard($: EngineInterface, e: Pane, view: View, manager: Manager, ui: ManagerUI) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { bodyColumns: width, placement, scroll } = e.props;
  const terminal = e.surface === "terminal";
  const peers = await members($);
  const active = sessions(view, peers, terminal);
  const all = screen.list ? [...active, ...closedSessions(manager)] : active;
  const banner = [manager.accessIssue && "Check private access/defaults.json · built-in launches unavailable", manager.configIssue && clean(manager.configIssue), ui.notice].filter(Boolean).join(" · ");
  const height = scroll.bodyRows - (screen.list ? 0 : placement === "dock" && scroll.bodyRows > SHORT ? 2 : 1) - Number(!!banner);
  const compact = placement !== "dock" || width < WIDE;
  const issue = partial(view, peers);
  const open = (item: Session) => openSession($, e, item, manager.server);
  if (screen.detail) {
    const selected = all.find(r => r.key === screen.detail)?.target;
    const back = () => { screen.back(); $.ui.invalidate("ui.render"); };
    if (selected && "closed" in selected) {
      const item = selected.closed;
      return <Box flexDirection="column">
        <Button plain key="inbox-back" onPress={back}>‹ All sessions</Button>
        <Text bold>{item.alias ? clean(item.alias) + " · " : ""}{clean(item.agent)}</Text>
        <Text dimColor>Closed by {clean(item.by)} · {clean(item.instance).slice(-INSTANCE_SUFFIX)}</Text>
        <Text wrap="truncate-start">{clean(item.transcript)}</Text>
        {transcriptGap($, e, item.transcriptIncomplete)}
        {copyPath($, e, "copy:" + item.instance, item.transcript, "transcript")}
      </Box>;
    }
    return selected && "member" in selected ? inspector($, e, selected.member, back) : <Box flexDirection="column">
      <Button plain key="inbox-back" onPress={back}>‹ Back</Button><Text color="warning">Selection unavailable</Text>
    </Box>;
  }
  if (screen.list) return <Box flexDirection="column">
    {!!banner && height >= 4 && <Text color="warning" wrap="truncate-end">{banner}</Text>}
    {allSessions($, e, all, height, compact || height < DOCK_MIN, issue, !!peers.loading, open)}
  </Box>;
  const { rows } = screen.home(all);
  const left = width < FULL_FOOTER ? 1 : 2;
  const resizeLabel = ui.large ? "Narrower pane" : "Wider pane";
  const tight = width < FULL_FOOTER;
  const resizeText = tight && ui.large ? "Narrower" : resizeLabel;
  const find = tight ? "Find" : "Find terminal";
  const empty = !rows.length && !issue && !banner;
  const warning = rows.find(item => item.warning)?.warning;
  const available = height - HOME_FOOTER - Number(!!issue) - Number(!!warning);
  const count = rows.length + manager.history.length;
  const overflow = manager.history.length > 0 || rows.length > available && rows.length > 1;
  const cards = rows.slice(0, Math.max(1, available - Number(overflow)));
  const gap = !compact && available >= cards.length * 2 ? 1 : 0;
  const first = manager.catalog[0];
  return <Box flexDirection="column">
    {overflow && <Box paddingLeft={left}>
      <Button plain key="all" onPress={() => browse($, rows)}><Text color={ink.focus}>All sessions · {count} ›</Text></Button>
    </Box>}
    <Box flexDirection="column" gap={gap}>{sessionRows($, e, cards, open)}</Box>
    <Box flexDirection="column" paddingLeft={left} paddingRight={1}>
      {!!banner && <Text color={manager.accessIssue || manager.configIssue ? "error" : "warning"} wrap="truncate-end">{banner}</Text>}
      {!!warning && <Text wrap="truncate-end" color="error">{clean(warning)}</Text>}
      {!!issue && <Box gap={1}>
        <Box flexShrink={1}><Text wrap="truncate-end" color="warning">{issue}</Text></Box>
        {!peers.loading && <Button plain key="session-refresh" onPress={async () => {
          await Promise.all([refresh($), loadPeers($, terminal)]);
        }}>Retry</Button>}
      </Box>}
      {empty && <Box flexDirection="column" gap={height >= DOCK_MIN ? 1 : 0}>
        <Text bold>No agents yet.</Text>
        {height > SHORT && <Text>Ask Claude to hand a task to an agent{first ? ", or start one yourself:" : "."}</Text>}
      </Box>}
      <Box justifyContent="space-between" flexWrap="wrap" columnGap={1} marginTop={gap}>
        {first && <Button plain key="new" onPress={() => startForm($, manager, first)}><Text {...primaryAction}>{tight ? "New" : " New agent "}</Text></Button>}
        <Button plain key="peers" onPress={() => switchPage($, "peers", terminal)}><Text color={ink.focus}>{find}</Text></Button>
        <Button plain key="resize" onPress={() => resize($)}>{resizeText}</Button>
      </Box>
    </Box>
  </Box>;
}
