import type { AgentRow, Manager, PeerList, View } from "../types";
import { connection } from "./connections";
import { badge, clean, short } from "./model";
import { address, peerPending, runningKey } from "./peers";
import { attention, roster, title, type Member } from "./roster";
import { matchingRunning, sessionTag } from "./running";

const states: Record<string, string> = {
  pending: "… Pending", running: "● Running", waiting: "? Waiting", paused: "Ⅱ Paused", idle: "○ Idle",
  completed: "✓ Turn ended", failed: "× Failed", killed: "× Stopped", starting: "… Starting",
  needs_input: "! Input", quarantined: "! Quarantined", offline: "× Offline", unavailable: "! Unavailable",
  closing: "… Closing", closed: "– Closed", lost: "× Lost", blocked: "! Blocked",
};

type Target = { closed: Manager["history"][number] } | { member: Member } | { inspect: string; link?: string } | { peer: string };
export type Session = {
  key: string; target: Target; name: string; cli: string; ref: string; project?: string; id?: string;
  kind: "Agent" | "Terminal" | "Worker" | "Closed"; source: string; status: string;
  ask?: boolean; color?: string; activity?: number; warning?: string;
};

const REF = 8;
const RECENT = 4;
const MAX_QUERY = 96;

export function isAsk(row: AgentRow) {
  const kind = row.requestKind ?? row.pending?.kind;
  return !!row.instance && row.origin !== "team" && row.status === "needs_input"
    && (kind === "permission" || kind === "question" && !row.accessWarning);
}

export function memberStatus(member: Member) {
  return member.reported ? "~ " + member.state : states[member.state] ?? "? Unknown";
}

function entry(member: Member, board?: string): Session {
  const { row, key, state } = member;
  const target = { member };
  if (row) {
    const ask = isAsk(row);
    const permission = (row.requestKind ?? row.pending?.kind) === "permission";
    const ordinary = badge(row);
    const status = ask ? permission ? "Permission" : "Answer" : row.accessWarning ? "! Access" : ordinary.text;
    return { key, target, kind: "Agent", cli: clean(row.agent), source: row.specialist ? "Restricted" : "Agent",
      name: clean(row.alias || row.label || row.agent), ref: clean(short(row)), id: row.id, project: clean(row.cwd),
      // When work last started here, not when it ended: a row someone is about to press must not move because a turn finished.
      activity: row.telemetry?.started ?? row.telemetry?.created, warning: row.accessWarning,
      status, color: ask ? "warning" : row.accessWarning ? "error" : ordinary.color, ask };
  }
  const native = member.source === "Claude";
  const label = title(member) || (native ? "Claude" : "Worker");
  return { key, target, name: native ? label : member.detail || label,
    cli: native ? "Claude" : label, source: native ? "Background" : "Worker", kind: native ? "Agent" : "Worker",
    project: native ? undefined : board, ref: member.name.split(" · ").at(-1)!,
    status: memberStatus(member),
    color: member.reported ? "inactive" : ["lost", "failed", "offline"].includes(state) ? "error"
      : attention(member) ? "warning" : state === "running" ? "success" : "inactive" };
}

// Use the same conversation deduplication as Peers; never discover or send on render.
export function sessions(view: View, peers: PeerList, terminal: boolean) {
  const members = roster({ ...view, graph: view.roster }).filter(m => m.row?.origin !== "team");
  const rows = members.map(m => entry(m, view.roster?.board));
  if (terminal) for (const row of matchingRunning(peers.running, "")) {
    const inspect = runningKey(row);
    const link = connection(inspect);
    const tag = sessionTag(row);
    rows.push({ key: "terminal:" + inspect, target: { inspect, link: link?.field }, kind: "Terminal",
      name: clean(row.name), cli: clean(row.cli), source: link?.manual ? "Unverified" : "Terminal", ref: row.id.slice(0, REF), id: row.id,
      status: tag !== "Chat" ? tag : link?.pending ? link.taken ? "Picked up" : "Queued" : link?.idle ? "○ Idle" : "● Connected",
      color: tag === "Chat" ? "success" : tag === "Check" ? "warning" : "inactive" });
  }
  for (const item of peers.items) {
    const peer = address(item);
    const check = peerPending(item.ref);
    rows.push({ key: "peer:" + peer, target: { peer }, name: clean(item.name), cli: "Claude", ref: item.ref,
      source: "Native", kind: "Terminal", status: check ? "Check" : item.status,
      color: check ? "warning" : undefined });
  }
  return rows;
}

export function closedSessions(manager: Manager): Session[] {
  return manager.history.map(closed => ({ key: "closed:" + closed.instance, target: { closed },
    kind: "Closed", source: "Closed", cli: clean(closed.agent), name: clean(closed.alias || closed.agent),
    ref: clean(closed.instance.slice(-REF)), id: closed.instance, status: "– Closed" }));
}

export function sameTarget(a: Session, b: Session) {
  if (a.key !== b.key || a.cli !== b.cli) return false;
  const from = a.target, to = b.target;
  if ("closed" in from) return "closed" in to;
  if ("member" in from) return "member" in to && from.member.row?.id === to.member.row?.id;
  if ("peer" in from) return "peer" in to && from.peer === to.peer;
  return "inspect" in to && from.link === to.link && a.name === b.name;
}

type List = { pins: string[]; query: string; start: number; anchor?: string; capacity: number; keys: string[] };

// Only identities and browsing state survive a detail visit. Resolve fresh data on every render.
export function browser() {
  let recent: string[] = [];
  let pins: string[] = [];
  let returning = false;
  let list: List | undefined;
  let detail: string | undefined;
  function leave() { pins = []; returning = false; }
  function begin(rows: Session[]) {
    detail = undefined;
    leave();
    list = { query: "", start: 0, capacity: 0, pins: rows.map(r => r.key), keys: [] };
  }
  function home(rows: Session[]) {
    const priority = (r: Session) => r.ask ? 0 : "member" in r.target && attention(r.target.member) ? 1 : 2;
    const rank = (r: Session) => "inspect" in r.target && r.target.link ? 0
      : "member" in r.target && r.target.member.state === "running" ? 1 : 2;
    const order = (r: Session) => recent.includes(r.key) ? recent.indexOf(r.key) : RECENT;
    // Back can surface requests and failures, but opening a row must not promote it.
    const pinned = new Map(pins.map((key, index) => [key, index]));
    const position = (r: Session) => pinned.get(r.key) ?? -1;
    const sorted = [...rows].sort((a, b) => {
      const previous = position(a) - position(b);
      if (previous && !returning) return previous;
      return priority(a) - priority(b) || previous || rank(a) - rank(b) || order(a) - order(b) || (b.activity ?? 0) - (a.activity ?? 0);
    });
    returning = false;
    pins = sorted.map(r => r.key);
    return { rows: sorted };
  }
  function page(rows: Session[], capacity: number) {
    const current = list!;
    const byKey = new Map(rows.map(r => [r.key, r]));
    const pinned = new Set(current.pins.filter(key => byKey.has(key)));
    for (const r of rows) pinned.add(r.key);
    current.pins = Array.from(pinned);
    const words = current.query.toLowerCase().trim().split(/\s+/);
    const visible = current.pins.map(k => byKey.get(k)!).filter(r => {
      const text = [r.name, r.cli, r.kind, r.source, r.ref, r.project, r.id].join(" ").toLowerCase();
      return words.every(word => text.includes(word));
    });
    visible.sort((a, b) => Number(a.kind === "Closed") - Number(b.kind === "Closed"));
    current.keys = visible.map(r => r.key);
    current.capacity = capacity;
    const anchor = current.anchor ? current.keys.indexOf(current.anchor) : -1;
    current.start = anchor >= 0 ? anchor : Math.min(current.start, Math.max(0, visible.length - 1));
    current.anchor = current.keys[current.start];
    return { start: current.start, count: visible.length, slice: visible.slice(current.start, current.start + capacity) };
  }
  // Wheel uses one row per step; a page turn may intentionally leave a short final page.
  function move(by: number) {
    if (!list?.capacity || !Number.isFinite(by)) return;
    const { keys, start, capacity } = list;
    const limit = Math.max(start, keys.length - capacity);
    list.start = Math.max(0, Math.min(limit, start + Math.trunc(by)));
    list.anchor = keys[list.start];
  }
  function turn(direction: number) {
    if (!list) return;
    const { start, keys, capacity } = list;
    const next = Math.max(0, start + direction * capacity);
    if (next >= keys.length) return;
    list.start = next;
    list.anchor = keys[next];
  }
  return {
    get list() { return list; }, get detail() { return detail; },
    home, begin, page, move, turn,
    leave,
    change(query: string) {
      if (list) Object.assign(list, { query: query.slice(0, MAX_QUERY), start: 0, anchor: undefined });
    },
    back() { if (detail) detail = undefined; else list = undefined; },
    opened(r: Session) {
      returning = !list;
      recent = [r.key, ...recent.filter(key => key !== r.key)].slice(0, RECENT);
      if ("closed" in r.target || "member" in r.target && !r.target.member.row) detail = r.key;
    },
  };
}
