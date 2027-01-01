import { lockUnconfirmed } from "../shared/access";
import type { EngineInterface, McpToolResult, Timer } from "claude-code";
import { changeManager, getManager } from "./controls";
import type { AgentRow, Manager, PanelProtocol, ReadIssue, View } from "../types";
import { active, badge, isAsk, PANE, SERVER } from "./model";
import { readIssue, readWithDeadline, singleRead } from "./deadline";
import { location, navigate, rescan } from "./peers";
import { refreshMachines } from "./machine-state";
import { leavePermission, reconcileStops } from "./permission-state";
import { MAP_MS, mapRow, readMap } from "./map-data";
import { getView, selectAgent, selectedId, setView } from "./state";

const readList = singleRead();
const readMapList = singleRead();
const readPanes = singleRead();
const readOpenTabs = singleRead();
const RAISE_MS = 350;
const PANEL_PROTOCOL: PanelProtocol = "intent-v1";
const REFRESH_MS = 2000;
const SCAN_TICKS = 3;
const DOCK_WIDTH = 48;
const INLINE_HEIGHT = 14;
const WIDE_DOCK = 82;
const TALL_INLINE = 24;

function validRequest(pending: AgentRow["pending"]) {
  if (pending === undefined) return true;
  if (!pending || typeof pending.id !== "string" || !pending.id || typeof pending.text !== "string") return false;
  if (pending.kind !== "question" && pending.kind !== "permission") return false;
  const text = (value: unknown) => typeof value === "string" && !!value;
  const questions = pending.questions === undefined || (Array.isArray(pending.questions) && pending.questions.every(q =>
    text(q?.question) && (q.multiSelect === undefined || q.multiSelect === true) && (q.options === undefined
      || (Array.isArray(q.options) && q.options.every(o => text(o?.label) && (o.description === undefined || typeof o.description === "string"))))));
  return questions && (pending.choices === undefined || (Array.isArray(pending.choices)
    && pending.choices.every(c => c === "allow" || c === "reject")));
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
  // A clipped JSON suffix does not establish the tool name.
  if (line.length === PREVIEW_LIMIT && query.startsWith('\\"') && (tail === "\\" || suffix.startsWith(tail))) {
    return mark + " " + text + "…";
  }
  return line;
}

function activityLabels(row: AgentRow): AgentRow {
  if (row.agent !== "agy") return row;
  return { ...row, current: webActivity(row.current), recent: row.recent.map(webActivity) };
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
  const plan = nav?.page === "team" && !nav.board;
  const visible = nav?.page === "agents";
  const detail = visible && ui.page === "list" ? await selectedId($) : "";
  const dashboard = visible && !detail && ui.page === "list";
  const manager = plan || (nav?.page === "peers" && nav.live) ? "list" : !visible ? undefined
    : detail ? ui.tab : dashboard ? "history" : "list";
  const list = () => $.mcp.call(SERVER, "agent_list", { ...(detail && { detail }), ...(manager && { manager }) });
  const [result, graph, roster] = await Promise.all([
    plan ? readWithDeadline($, readMapList(list), MAP_MS).catch(() => undefined) : readList(list),
    plan ? readMap($) : undefined,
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
  return { roster, ...(parsed.manager && { manager: parsed.manager }), rows: [...rows].sort((a, b) => badge(a).rank - badge(b).rank), shown };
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

// A list read before a new selection cannot judge whether that selection still exists.
export function discardLists() { generation++; }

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
    const next: View = panes ? await readWithDeadline($, snapshot($, shown)).catch(async error => {
      unavailable.issue = readIssue(error);
      // The pane can open before the host connects the server.
      const servers = await $.state.get({ plugin: "engine", key: "servers" }).catch(() => undefined);
      if (servers?.value?.some(s => s.name === SERVER && s.state === "pending")) unavailable.starting = true;
      return unavailable;
    }) : unavailable;
    const at = await $.clock.now();
    if (timer !== polling || generation !== current) return; // A newer send may have started while agent_list was in flight.
    if (!next.notice) lastGood = { at, count: next.rows.length };
    // A failed read is not evidence the agents stopped.
    retryTicks = next === unavailable ? next.starting ? 1 : Math.min(MAX_RETRY_TICKS, retryTicks * 2 + 1) : 0;
    skipped = shown && retryTicks === 1 ? 0 : retryTicks;
    if (!pane && !next.notice && !next.rows.some(active)) {
      timer?.cancel();
      timer = undefined;
    }
    if (!shown || next.notice) leavePermission();
    const previous = await getView($);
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
  let ticks = 0;
  timer = $.clock.every(REFRESH_MS, () => {
    // Before the backoff skip: Machines reads the relay, not agent_list.
    void getView($).then(async view => view.shown && (await location($)).page === "machines" ? refreshMachines($) : undefined).catch(() => undefined);
    if (++ticks % SCAN_TICKS === 0) void getView($).then(view => view.shown ? rescan($) : undefined).catch(() => undefined);
    if (skipped) { skipped--; return; }
    if (readPanes.pending()) return;
    if (readList.pending()) return location($).then(nav => nav.page === "team" && !nav.board ? refresh($, true) : undefined);
    return refresh($, true);
  });
}

export async function place($: EngineInterface, focus: boolean) {
  const large = (await getManager($)).large;
  return $.ui.open({ id: PANE, title: "ShipGang", ...(focus && { focus: true }),
    columns: large ? WIDE_DOCK : DOCK_WIDTH, rows: large ? TALL_INLINE : INLINE_HEIGHT });
}

async function show($: EngineInterface, raise: boolean) {
  // Reopening a background tab only retitles it unless we ask the host to raise it.
  const tabs = raise && await readWithDeadline($, readOpenTabs(() => $.ui.panes()), RAISE_MS).catch(() => undefined);
  const hidden = tabs && tabs.some(p => p.id === PANE && p.isPlaced && !p.isShown);
  const pane = await place($, !!hidden);
  watch($);
  return pane.isPlaced;
}

export async function open($: EngineInterface, raise = false) {
  const placed = await show($, raise);
  await refresh($);
  return placed;
}

// With one session waiting its question is what the person came for. Opening it answers nothing: its review asks for its own press.
// A poll in flight holds rows read before the press, so only the read after it can say how many wait.
export async function openAgents($: EngineInterface, raise = false) {
  await navigate($, { page: "agents", peer: "" });
  const placed = await show($, raise);
  const [only, ...more] = (await refreshSnapshot($, false, true))?.rows.filter(isAsk) ?? [];
  const opened = !!only && !more.length && (await getManager($)).page === "list" && await selectedId($) !== only.id;
  if (opened) await toggleAgent($, only.id);
  return { placed, opened };
}

export async function toggleAgent($: EngineInterface, id: string) {
  const row = (await getView($)).rows.find(r => r.id === id);
  const back = await selectedId($) === id;
  await changeManager($, { selected: back ? "" : row?.instance, page: "list", tab: "chat", picker: "", filter: "", rename: "", option: "", confirm: "", notice: "" });
  await selectAgent($, back ? "" : id);
  await refresh($);
}
