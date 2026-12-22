import { atom, read, update, type EngineInterface, type RenderInput } from "claude-code";
import type { AgentRow, MainStats, Manager, ManagerUI, PeerList, View } from "../types";
import { refresh } from "./activity";
import { openChat } from "./composer";
import { focusField } from "./form-focus";
import { openNative } from "./peer-pane";
import { switchPage } from "./navigation";
import { openTerminal } from "./running";
import { clipLabel, ink } from "./appearance";
import { getManager } from "./controls";
import { diagnostics, showDiagnostics } from "./diagnostics";
import { inspector, onMap, profile, sessionCard, timeline } from "./inbox";
import { RESET, startForm } from "./launch";
import { patchManager, resize } from "./manage";
import { clean } from "./model";
import { loadPeers, location, members } from "./peers";
import { browser, filters, sameTarget, sessions, type Filter, type Session } from "./session-list";
import { getView, selectedId } from "./state";
import { planning } from "./team-goal";
import { editable } from "./access";

type Pane = RenderInput<"Pane">;
const inbox = atom({ plugin: "shipgang", key: "inbox" } as const, {}, { shape: "inbox-1" });
const WIDE = 38;
const SHORT = 5;
const DOCK_MIN = 15;
const TALL = 24;
const MAX_LOG = 6;
const TIME_WIDTH = 8;
const GAUGE = 12;
const FULL = 100;
const HIGH = 80;
const LOG_WIDTH = 12;
const VENDOR_WIDTH = 16;
const SEARCH_MARGIN = 18;
const TINY_MARGIN = 8;
const SEARCH_WIDE = 68;
const DOCK_CHROME = 7;
const DOCK_PAGE = 6;
const HOME_CHROME = 6;
const FULL_ACTIONS = 46;
const INLINE_TOOLS = 53;
const SHORT_PAGER = 30;
const INLINE_RANGE = 78;

let screen = browser();
export function resetSessions() { screen = browser(); }

export async function sessionListVisible($: EngineInterface, view: View) {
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

function browse($: EngineInterface, filter: Filter, rows: Session[]) {
  screen.begin(filter, rows);
  $.ui.invalidate("ui.render");
  return focusField($, "session-search");
}

export async function openAsks($: EngineInterface) {
  if (!await browsing($)) return;
  await browse($, "Asks", []);
}

function metrics($: EngineInterface, e: Pane, main: MainStats | undefined, rows: AgentRow[]) {
  const { Box, Text } = $.ui.resolve(e);
  const { tokens, compactWindow, usd } = main ?? {};
  const window = compactWindow ?? main?.window;
  const percent = compactWindow ? tokens === undefined ? undefined : Math.round(tokens * FULL / compactWindow) : main?.percent;
  const fill = Math.max(0, Math.min(GAUGE, Math.round((percent ?? 0) * GAUGE / FULL)));
  const color = (percent ?? 0) >= HIGH ? "warning" : ink.accent;
  const fmt = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
  const wide = e.props.bodyColumns >= WIDE;
  const events = rows.flatMap(r => (r.telemetry?.events ?? []).map(event => ({
    ...event, name: clean(r.alias || r.agent),
  }))).sort((a, b) => b.at - a.at).slice(0, MAX_LOG);
  return <Box flexDirection="column">
    {main ? <Box flexDirection="column">
      <Text wrap="truncate-end"><Text bold color={ink.focus}>MAIN  </Text>{main.model}</Text>
      <Text>
        {percent !== undefined && <Text>{wide && <Text><Text color={color}>{"▰".repeat(fill)}</Text><Text dimColor>{"▱".repeat(GAUGE - fill)}</Text> </Text>}<Text bold>{percent}%</Text>  </Text>}
        {window ? (tokens === undefined ? fmt.format(window) + " window" : fmt.format(tokens) + " / " + fmt.format(window)) : "Context not reported"}
      </Text>
      {!!compactWindow && !!main.window && <Text dimColor>Auto-compact window · model {fmt.format(main.window)}</Text>}
      {usd !== undefined && usd > 0 && <Text dimColor>Estimated cost  <Text color="text">${usd.toFixed(2)}</Text></Text>}
    </Box> : <Text dimColor>Main usage unavailable</Text>}
    {events.length > 0 && <Box flexDirection="column">
      <Text bold color={ink.quiet}>SESSION LOG</Text>
      {events.map((event, i) => <Box key={String(i)} gap={1}>
        {wide && <Box width={TIME_WIDTH} flexShrink={0}>
          <Text dimColor>{new Date(event.at).toTimeString().slice(0, TIME_WIDTH)}</Text>
        </Box>}
        <Box width={wide ? LOG_WIDTH : TIME_WIDTH} flexShrink={0}><Text color={ink.focus} wrap="truncate-end">{event.name}</Text></Box>
        <Box flexGrow={1} flexShrink={1}><Text wrap="truncate-end">{clean(event.text)}</Text></Box>
      </Box>)}
    </Box>}
  </Box>;
}

function partial(view: View, peers: PeerList) {
  const data = view.roster;
  return [!data?.native && "Claude bg unavailable", data?.workerIssue && clean(data.workerIssue),
    data?.more && "+" + data.more + " Claude · see /tasks", peers.notice && "Partial Claude list", peers.scanIssue && "Partial terminals",
    peers.loading && "Finding terminals…"].filter(Boolean).join(" · ");
}

async function openSession($: EngineInterface, e: Pane, session: Session, server: string) {
  const from = screen, list = screen.list;
  const [view, peers] = await Promise.all([browsing($), members($)]);
  const matches = view && screen === from && screen.list === list && !screen.detail && view.manager?.server === server
    ? sessions(view, peers, e.surface === "terminal").filter(r => sameTarget(r, session)) : [];
  const item = matches[0];
  if (!item || matches.length !== 1) {
    $.ui.toast("Session changed · choose it again");
    return;
  }
  const target = item.target;
  if ("member" in target) {
    const row = target.member.row;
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
  const packed = inline && width >= INLINE_RANGE && height <= SHORT;
  const capacity = inline ? Math.max(1, height - (packed ? 2 : 3))
    : Math.max(1, Math.min(DOCK_PAGE, Math.floor((height - DOCK_CHROME) / 3)));
  const { start, count, slice } = screen.page(rows, capacity);
  const end = start + slice.length;
  const filtered = list.filter !== "All" || !!list.query;
  const reload = async () => {
    if (screen.list === list && await browsing($)) await Promise.all([refresh($), loadPeers($, e.surface === "terminal")]);
  };
  const redraw = () => $.ui.invalidate("ui.render");
  const change = (filter: Filter, value: string) => {
    if (list !== screen.list) return;
    screen.change(filter, value);
    redraw();
  };
  const input = (text: string) => change(list.filter, text);
  const field = <Input rows={1} key="session-search" label={narrow ? "Find" : "Search"} value={list.query}
    placeholder={width >= SEARCH_WIDE ? "Name, CLI, project or ID" : narrow ? "ID" : "Name or ID"}
    submitLabel={inline && narrow ? "" : "filter"} onInput={input} onSubmit={input} />;
  const back = () => { if (screen.list === list) screen.back(); redraw(); };
  const turn = (by: number) => { if (screen.list === list) screen.turn(by); redraw(); };
  const labels = { All: "All", Agents: "Agt", Terminals: "Term", Workers: "Work", Asks: "Asks" };
  const range = count ? start + 1 + "–" + end + (width < SHORT_PAGER ? "/" : " of ") + count : loading ? "Finding…" : "0 results";
  const suffix = loading && count ? " …" : "";
  const incomplete = !!issue && !loading;
  const arrows = narrow || packed && !!issue;
  const prev = arrows ? "‹" : "‹ Prev", next = arrows ? "›" : "Next ›";
  const pager = <Box justifyContent="space-between" gap={1}>
    {start ? <Button plain key="inbox-prev" onPress={() => turn(-1)}>{prev}</Button> : <Text dimColor>{prev}</Text>}
    <Text color={incomplete ? "warning" : "text"}>{range}{suffix}{incomplete && (narrow ? " partial" : " · Partial")}</Text>
    {end < count ? <Button plain key="inbox-next" onPress={() => turn(1)}>{next}</Button> : <Text dimColor>{next}</Text>}
  </Box>;
  return <Box flexDirection="column">
    <Box justifyContent="space-between">
      <Button plain key="inbox-back" onPress={back}><Text color={ink.focus}>{narrow ? "‹" : "‹ Back"}</Text></Button>
      {inline ? <Box width={width - (narrow ? TINY_MARGIN : SEARCH_MARGIN)}>{field}</Box> : <Text bold>All sessions</Text>}
      {filtered ? <Button plain key="session-reset" onPress={() => change("All", "")}><Text color={ink.focus}>Reset</Text></Button>
        : loading ? <Text dimColor>Loading</Text>
        : <Button plain key="session-refresh" onPress={reload}><Text color={ink.focus}>Refresh</Text></Button>}
    </Box>
    {!inline && <Box flexDirection="column" marginTop={1} marginBottom={1}>{field}</Box>}
    <Box justifyContent="space-between" marginBottom={inline ? 0 : 1}>
      {filters.map(f => f === list.filter ? <Text key={f} color={ink.accent} bold>{narrow ? labels[f] : f}</Text>
        : <Button plain key={"filter:" + f} onPress={() => change(f, list.query)}><Text color={ink.focus}>{narrow ? labels[f] : f}</Text></Button>)}
      {packed && pager}
    </Box>
    <Box flexDirection="column" height={capacity * (inline ? 1 : 3)}>
      {slice.map(item => sessionCard($, e, item, inline, inline ? 0 : 1, () => open(item)))}
      {!count && <Text dimColor wrap="truncate-end">{loading ? "Finding sessions…" : filtered ? "No matches · try Reset"
        : issue || "No open sessions"}</Text>}
    </Box>
    {!packed && pager}
  </Box>;
}

async function utilities($: EngineInterface, e: Pane, manager: Manager, view: View) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const state = await read($, inbox);
  const { catalog } = manager;
  const editableEntry = catalog.find(editable);
  const width = e.props.bodyColumns;
  const roomy = width >= WIDE;
  const quick = !view.rows.length || !!state.quick;
  const showMetrics = state.metrics ?? (view.rows.length > 0 && e.props.scroll.bodyRows >= TALL);
  return <Box flexDirection="column">
    <Box gap={2} flexWrap="wrap">
      <Button plain key="history" onPress={() => patchManager($, { ...RESET, page: "history" })}>History</Button>
      <Button plain key="diagnostics" onPress={() => showDiagnostics($, true)}>Diagnostics</Button>
      {editableEntry && <Button key="defaults" plain onPress={() => startForm($, manager, editableEntry, true)}>Launch defaults ›</Button>}
    </Box>
    <Box justifyContent="space-between">
      <Button plain key="inbox-metrics" onPress={async () => {
        await update($, inbox, s => ({ ...s, metrics: !showMetrics }));
      }}>{showMetrics ? "▾ " : "› "}{roomy ? "Context & log" : "Usage"}</Button>
      {!!view.rows.length && !!catalog.length && <Button plain key="inbox-quick" onPress={async () => {
        await update($, inbox, s => ({ ...s, quick: !quick }));
      }}>{quick ? "▾ " : "› "}Quick launch</Button>}
    </Box>
    {quick && <Box flexDirection={roomy ? "column" : "row"} flexWrap="wrap" gap={roomy ? 0 : 1}>
      {!catalog.length && <Text dimColor>No launch options configured</Text>}
      {catalog.map(v => <Box key={v.agent}>
        <Box width={roomy ? VENDOR_WIDTH : undefined}>
          <Button key={"quick:" + v.agent} plain onPress={() => startForm($, manager, v)}>
            <Text bold>{clipLabel(clean(v.agent), (roomy ? VENDOR_WIDTH : width) - 2)} <Text color={ink.focus}>›</Text></Text>
          </Button>
        </Box>
        {roomy && <Text dimColor wrap="truncate-end">{[v.sandbox, v.permission].filter(Boolean).join(" · ") || v.policy.split(" · ")[0]}</Text>}
      </Box>)}
    </Box>}
    {showMetrics && metrics($, e, view.main, view.rows)}
    {timeline($, e, view.rows, width)}
    {showMetrics && <Box flexDirection="column">
      {view.rows.filter(row => row.origin !== "team").map(row => <Box key={row.id} justifyContent="space-between">
        <Box flexShrink={1}><Text dimColor wrap="truncate-end">{clean(row.alias || row.agent)} · {clean(profile(row))}</Text></Box>
        <Button plain key={"inbox-map:acp:" + row.instance} onPress={() => onMap($, "acp:" + row.instance)}>Map ›</Button>
      </Box>)}
    </Box>}
  </Box>;
}

export async function dashboard($: EngineInterface, e: Pane, view: View, manager: Manager, ui: ManagerUI) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { bodyColumns: width, placement, scroll } = e.props;
  const terminal = e.surface === "terminal";
  const peers = await members($);
  const all = sessions(view, peers, terminal);
  const banner = [manager.accessIssue && "Check private access/defaults.json · built-in launches unavailable", manager.configIssue && clean(manager.configIssue), ui.notice].filter(Boolean).join(" · ");
  const height = scroll.bodyRows - (placement === "dock" && scroll.bodyRows > SHORT ? 2 : 1) - Number(!!banner);
  const inline = placement !== "dock" || height < DOCK_MIN || width < WIDE;
  const issue = partial(view, peers);
  const open = (item: Session) => openSession($, e, item, manager.server);
  if (screen.detail) {
    const selected = all.find(r => r.key === screen.detail)?.target;
    const back = () => { screen.back(); $.ui.invalidate("ui.render"); };
    return selected && "member" in selected ? inspector($, e, selected.member, back) : <Box flexDirection="column">
      <Button plain key="inbox-back" onPress={back}>‹ Back</Button><Text color="warning">Selection unavailable</Text>
    </Box>;
  }
  if (screen.list) return <Box flexDirection="column">
    {!!banner && height >= 4 && <Text color="warning" wrap="truncate-end">{banner}</Text>}
    {allSessions($, e, all, height, inline, issue, !!peers.loading, open)}
  </Box>;
  const recent = screen.home(all);
  const narrow = width < WIDE;
  const tight = width < FULL_ACTIONS;
  const compactTools = inline && width < INLINE_TOOLS;
  const warning = recent.rows.slice(0, inline ? 3 : 4).find(item => item.warning)?.warning;
  const spare = height - Number(!!issue) - Number(!!warning);
  const cap = inline ? Math.min(3, Math.max(1, spare - 2)) : Math.min(4, Math.floor((spare - 3) / 3));
  const cards = recent.rows.slice(0, cap);
  const gap = !inline && spare >= cards.length * 3 + HOME_CHROME;
  const first = manager.catalog[0];
  const tools = <Button plain key="agent-tools" onPress={() => patchManager($, { utilities: !ui.utilities })}><Text color={ink.focus}>{ui.utilities ? "Less" : "More"}</Text></Button>;
  const size = <Button plain key="resize" onPress={() => resize($)}><Text color={ink.focus}>{ui.large ? compactTools ? "−" : "Compact" : compactTools ? "+" : "Expand"}</Text></Button>;
  const map = <Button plain key="map" onPress={() => onMap($)}><Text color={ink.focus}>Map</Text></Button>;
  return <Box flexDirection="column">
    <Box justifyContent="space-between" marginBottom={gap ? 1 : 0}>
      <Text bold>{compactTools ? "Recent" : !cards.length ? "Sessions" : recent.count === cards.length ? "Recently opened" : "Recent & active"}</Text>
      {inline && map}{inline && tools}{inline && size}
      <Button plain key="all" onPress={() => browse($, "All", recent.rows)}><Text color={ink.focus}>{compactTools ? "All ›" : "All sessions ›"}</Text></Button>
    </Box>
    {!!banner && <Text color={manager.accessIssue || manager.configIssue ? "error" : "warning"} wrap="truncate-end">{banner}</Text>}
    {!cards.length && !issue && <Text dimColor>No sessions yet</Text>}
    {cards.map(item => sessionCard($, e, item, inline, inline ? 0 : 1, () => open(item)))}
    {!!warning && <Text wrap="truncate-end" color="error">{clean(warning)}</Text>}
    {!!issue && <Text wrap="truncate-end" color="warning">{issue}</Text>}
    {gap && <Text color={ink.quiet}>{"─".repeat(width)}</Text>}
    <Box justifyContent="space-between">
      <Button plain key="peers" onPress={() => switchPage($, "peers", terminal)}><Text color={ink.focus}>{narrow ? "Find" : tight ? "Find terminal" : "Find terminal ›"}</Text></Button>
      {first && <Button plain key="new" onPress={() => startForm($, manager, first)}><Text color={ink.focus}>{narrow ? "New" : tight ? "New agent" : "New agent ›"}</Text></Button>}
      <Button plain key="plan-roles" onPress={() => planning($)}><Text color={ink.focus}>{narrow ? "Plan" : tight ? "Plan roles" : "Plan roles ›"}</Text></Button>
    </Box>
    {!inline && <Box justifyContent="space-between" marginTop={gap ? 1 : 0}>{map}{tools}{size}</Box>}
    {ui.utilities && await utilities($, e, manager, view)}
  </Box>;
}
