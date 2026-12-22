import { lockUnconfirmed } from "../shared/access";
import type { EngineInterface, McpToolResult, Timer } from "claude-code";
import { changeManager, getManager } from "./controls";
import type { AgentRow, Manager, PanelProtocol, ReadIssue, View } from "../types";
import { active, badge, clean, PANE, SERVER } from "./model";
import { readIssue, readWithDeadline, singleRead } from "./deadline";
import { location } from "./peers";
import { leavePermission, reconcileStops } from "./permission-state";
import { validateStop } from "./map-state";
import { pinAttention } from "./roster";
import { MAP_MS, mapRow, readMap } from "./map-data";
import { getView, selectAgent, selectedId, setView } from "./state";

const readList = singleRead();
const readMapList = singleRead();
const readStats = singleRead();
const readPanes = singleRead();
const readOpenTabs = singleRead();
const RAISE_MS = 350;
const PANEL_PROTOCOL: PanelProtocol = "intent-v1";
const REFRESH_MS = 2000;
const STATS_MS = 350;
const DOCK_WIDTH = 48;
const INLINE_HEIGHT = 14;
const WIDE_DOCK = 82;
const TALL_INLINE = 24;

function validRequest(pending: AgentRow["pending"]) {
  if (pending === undefined) return true;
  if (!pending || typeof pending.id !== "string" || !pending.id || typeof pending.text !== "string") return false;
  if (pending.kind !== "question" && pending.kind !== "permission") return false;
  return pending.choices === undefined || (Array.isArray(pending.choices)
    && pending.choices.every(c => c === "allow" || c === "reject"));
}

// agy quotes the query as JSON. Never decode control escapes or other tool inputs.
const PREVIEW_LIMIT = 180;
function webActivity(line: string) {
  const match = /^([→✓✗×–]) "((?:[^"\\]|\\["\\])*)(.*)$/.exec(line);
  if (!match) return line;
  const [, mark, query = "", tail = ""] = match;
  const suffix = '" on Web';
  const text = query.replace(/\\(["\\])/g, "$1");
  if (tail === suffix) return mark + " Web · " + text;
  // display() can clip the suffix. Show only the quoted excerpt, not an inferred tool name.
  if (line.length === PREVIEW_LIMIT && query.startsWith('\\"') && (tail === "\\" || suffix.startsWith(tail))) {
    return mark + " " + text + "…";
  }
  return line;
}

function activityLabels(row: AgentRow): AgentRow {
  if (row.agent !== "agy") return row;
  const telemetry = row.telemetry;
  const events = telemetry?.events?.map(event => ({ ...event, text: webActivity(event.text) }));
  return { ...row, current: webActivity(row.current), recent: row.recent.map(webActivity),
    telemetry: events ? { ...telemetry, events } : telemetry };
}

// Some terminal hosts serialize structured MCP results as one JSON text block.
function sessions(result: McpToolResult): { rows: AgentRow[]; manager?: Manager } | ReadIssue {
  let data = result.structuredContent;
  const first = result.content[0];
  if (data == null && result.content.length === 1 && first?.type === "text" && first.text) {
    try { data = JSON.parse(first.text); } catch { return "invalid"; }
  }
  const snapshot = data as { sessions?: AgentRow[]; panelProtocol?: string; manager?: Manager } | undefined;
  if (!snapshot || typeof snapshot !== "object") return "invalid";
  if (snapshot.panelProtocol !== PANEL_PROTOCOL) return Array.isArray(snapshot.sessions) ? "unsupported" : "invalid";
  const rows = snapshot.sessions;
  if (!Array.isArray(rows) || rows.some(r => !r || typeof r.id !== "string" || typeof r.agent !== "string"
    || typeof r.cwd !== "string" || typeof r.current !== "string" || !Array.isArray(r.recent) || r.recent.some(line => typeof line !== "string")
    || typeof r.status !== "string"
    || !validRequest(r.pending))) return "invalid";
  if (new Set(rows.map(r => r.id)).size !== rows.length) return "invalid";
  const info = snapshot.manager;
  const manager = info?.protocol === "manager-v1" && typeof info.server === "string" && Array.isArray(info.catalog)
    && info.catalog.every(item => item && typeof item.agent === "string" && typeof item.policy === "string" && Array.isArray(item.sandboxes)
      && item.sandboxes.every(value => typeof value === "string") && (item.permission === undefined || typeof item.permission === "string"))
    && Array.isArray(info.history) && rows.every(row => !!row.instance) ? info : undefined;
  if (info && !manager) return info.protocol === "manager-v1" ? "invalid" : "unsupported";
  return { rows: rows.map(activityLabels), manager: manager && { ...manager, catalog: manager.catalog.map(lockUnconfirmed) } };
}

const compactRead = singleRead();
const WINDOW_REFRESH_MS = 60_000;
const WINDOW_READ_MS = 150;
let compact: { key: string; until: number; limit?: number } | undefined;

// Flightdeck's local summary gives the effective window without reading settings.env or calling the token API.
async function compactWindow($: EngineInterface, key: string, window: number, startedAt: number) {
  const now = await $.clock.now();
  if (compact?.key !== key || compact.until <= now) {
    const sample = { key, until: now + WINDOW_REFRESH_MS, limit: compact?.key === key ? compact.limit : undefined };
    compact = sample;
    const read = compactRead(() => $.session.usage({ breakdown: "summary" })).then(usage => {
      const b = usage.context.breakdown;
      if (usage.startedAt !== startedAt || usage.context.window !== window || !b) return;
      sample.limit = b.isAutoCompactEnabled && b.rawMaxTokens > 0 && b.rawMaxTokens < window ? b.rawMaxTokens : undefined;
    });
    await readWithDeadline($, read, WINDOW_READ_MS).catch(() => undefined);
  }
  return compact.limit;
}

async function mainStats($: EngineInterface) {
  const [model, usage] = await Promise.all([$.session.model(), $.session.usage()]);
  const { percent, tokens, window } = usage.context;
  const key = JSON.stringify([model, usage.startedAt, window]);
  const limit = await compactWindow($, key, window, usage.startedAt);
  return { model: clean(model), percent, tokens, window, compactWindow: limit, usd: usage.cost?.usd };
}

export async function managerSnapshot($: EngineInterface) {
  const result = await readWithDeadline($, readMapList(() => $.mcp.call(SERVER, "agent_list", { manager: "list" })));
  const data = !result.isError && sessions(result);
  if (!data || typeof data === "string" || !data.manager) throw new Error("No manager snapshot");
  return { rows: data.rows, manager: data.manager };
}

export async function reconcileSessions($: EngineInterface) {
  return (await managerSnapshot($)).rows;
}

async function snapshot($: EngineInterface, shown: boolean): Promise<View> {
  const ui = await getManager($);
  const nav = shown ? await location($) : undefined;
  const page = nav?.page === "team" && !nav.board ? "map" : nav?.page;
  const visible = page === "agents";
  const detail = visible && ui.page === "list" ? await selectedId($) : "";
  const manager = page === "map" || (page === "peers" && nav?.live) ? "list" : !visible ? undefined : detail ? ui.tab : ui.page === "history" ? "history" : "list";
  const list = () => $.mcp.call(SERVER, "agent_list", { ...(detail && { detail }), ...(manager && { manager }) });
  const dashboard = visible && manager === "list" && ui.page === "list";
  const [result, main, graph, roster] = await Promise.all([
    page === "map" ? readWithDeadline($, readMapList(list), MAP_MS).catch(() => undefined) : readList(list),
    dashboard ? readWithDeadline($, readStats(() => mainStats($)), STATS_MS).catch(() => undefined) : undefined,
    page === "map" ? readMap($) : undefined,
    dashboard ? readMap($, "agents") : undefined,
  ]);
  if (!result || result.isError) {
    if (graph) return { graph, rows: [], shown, notice: "ACP unavailable · check /mcp" };
    throw new Error("agent_list failed");
  }
  const parsed = sessions(result);
  if (typeof parsed === "string" || (manager && !parsed.manager) || (detail && parsed.rows.some(row => row.id === detail && (!row.instance || !row.revision)))) {
    const issue = typeof parsed === "string" ? parsed : "unsupported";
    return { graph, rows: [], shown, issue, notice: issue === "unsupported" ? "Older ShipGang · unsupported protocol" : "Invalid ShipGang response" };
  }
  const { rows } = parsed;
  if (graph) return { graph, manager: parsed.manager, rows: rows.map(mapRow), shown };
  return { roster, ...(parsed.manager && { manager: parsed.manager, main }), rows: [...rows].sort((a, b) => badge(a).rank - badge(b).rank), shown };
}

let lastGood: { at: number; count: number } | undefined;
export function lastSnapshot() { return lastGood; }
let timer: Timer | undefined;
let busy = false;
let dirty = false;
let checks: ((snapshot?: View) => void)[] = [];
let generation = 0;
let retryTicks = 0;
let skipped = 0;
const MAX_RETRY_TICKS = 15;
let awaiting = new Set<string>();
const identity = (row: AgentRow) => JSON.stringify([row.id, row.transcript]);

export async function refresh($: EngineInterface, tick = false) {
  await refreshSnapshot($, tick);
}

// A queued refresh cannot attest that a particular turn is still pending.
export async function refreshSnapshot($: EngineInterface, tick = false, wait = false): Promise<View | undefined> {
  if (!tick) generation++;
  const current = generation;
  if (busy) {
    if (!tick) dirty = true;
    if (wait && !tick) return new Promise(resolve => { checks.push(resolve); });
    return;
  }
  busy = true;
  const polling = timer;
  try {
    let issue: ReadIssue = "unavailable";
    const panes = await readWithDeadline($, readPanes(() => $.ui.panes())).catch(error => { issue = readIssue(error); return undefined; });
    const pane = panes?.find(p => p.id === PANE);
    const shown = !!pane?.isShown;
    const unavailable: View = { rows: [], shown, notice: "ShipGang unavailable", issue };
    const next: View = panes ? await readWithDeadline($, snapshot($, shown)).catch(error => {
      unavailable.issue = readIssue(error);
      return unavailable;
    }) : unavailable;
    const at = await $.clock.now();
    if (timer !== polling || generation !== current) return; // A newer send may have started while agent_list was in flight.
    if (!next.notice) lastGood = { at, count: next.rows.length };
    // An unavailable server is not evidence that all agents stopped.
    retryTicks = next === unavailable ? Math.min(MAX_RETRY_TICKS, retryTicks * 2 + 1) : 0;
    skipped = shown && retryTicks === 1 ? 0 : retryTicks;
    if (!pane && !next.notice && !next.rows.some(active)) {
      timer?.cancel();
      timer = undefined;
    }
    if (!shown || next.notice) leavePermission();
    const previous = await getView($);
    if (next.graph) next.graph.pins = pinAttention(next, tick ? previous.graph?.pins : undefined);
    if (next.manager) {
      const ui = await getManager($);
      const id = await selectedId($);
      if (id && !next.rows.some(row => row.id === id && row.instance === ui.selected)) {
        await selectAgent($, "");
        await changeManager($, { selected: "", confirm: "", option: "", tab: "chat", notice: "Session closed or replaced" });
      }
    }
    if (!shown || (await location($)).page !== "agents") {
      for (const row of next.rows) {
        if (row.origin !== "user" || active(row)) continue;
        if (awaiting.has(identity(row))) {
          $.ui.toast(row.agent + " · " + badge(row).text + " · /shipgang");
        }
      }
    }
    if (!next.notice) awaiting = new Set(next.rows.filter(r => active(r) && r.origin === "user").map(identity));
    if (JSON.stringify(next) !== JSON.stringify(previous)) {
      if (previous.graph || next.graph) await validateStop($, next);
      if (next.manager && !next.graph) await reconcileStops($, next.rows);
      await setView($, next);
    }
    if (generation === current && next.shown && !next.notice) return next;
  } finally {
    busy = false;
    if (dirty) {
      dirty = false;
      const queued = checks;
      checks = [];
      let fresh: View | undefined;
      try { fresh = await refreshSnapshot($); }
      finally { for (const resolve of queued) resolve(fresh); }
    }
  }
}

export function watch($: EngineInterface) {
  timer?.cancel();
  retryTicks = skipped = 0;
  timer = $.clock.every(REFRESH_MS, () => {
    if (skipped) { skipped--; return; }
    if (readPanes.pending()) return;
    if (readList.pending()) return location($).then(nav => nav.page === "map" || nav.page === "team" && !nav.board ? refresh($, true) : undefined);
    return refresh($, true);
  });
}

export async function place($: EngineInterface, focus: boolean) {
  const large = (await getManager($)).large;
  return $.ui.open({ id: PANE, title: "ShipGang", ...(focus && { focus: true }),
    columns: large ? WIDE_DOCK : DOCK_WIDTH, rows: large ? TALL_INLINE : INLINE_HEIGHT });
}

export async function open($: EngineInterface, raise = false) {
  // Reopening a background tab only retitles it unless we ask the host to raise it.
  const tabs = raise && await readWithDeadline($, readOpenTabs(() => $.ui.panes()), RAISE_MS).catch(() => undefined);
  const hidden = tabs && tabs.some(p => p.id === PANE && p.isPlaced && !p.isShown);
  const pane = await place($, !!hidden);
  watch($);
  await refresh($);
  return pane.isPlaced;
}

export async function toggleAgent($: EngineInterface, id: string) {
  const row = (await getView($)).rows.find(r => r.id === id);
  const back = await selectedId($) === id;
  await changeManager($, { selected: back ? "" : row?.instance, page: "list", tab: "chat", picker: "", filter: "", rename: "", option: "", confirm: "", notice: "" });
  await selectAgent($, back ? "" : id);
  await refresh($);
}
