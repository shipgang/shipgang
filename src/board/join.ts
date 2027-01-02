import { homedir } from "node:os";
import { basename } from "node:path";
import { pairingCLIs } from "../../plugin/shared/auto-connect.ts";
import { UUID } from "../../plugin/shared/channel.ts";
import type { LiveFile, LiveMachines, LiveNearby, LiveTarget } from "../live/format.ts";
import { claudeState, waitsOf, type ClaudeRow } from "./claude.ts";
import type { HostAgent } from "./host.ts";
import { aloneNode, machineNodes } from "./machines.ts";
import type { Answer, App, Ask, Board, Contact, Machine, Pair, Party, Row } from "./view.ts";

/** open: the session asked for machines, named in board.open. */
/** find: the switch for finding machines nearby, undefined before a board was opened on this machine. */
type Sources = { agents: HostAgent[]; claude: ClaudeRow[]; listedAt?: number; live: LiveFile[]; open?: string; find?: boolean };
type To = Row["to"][number];

// Give a new reporter two five-second looks. An unchanged report can be hours old.
const HANDOVER_MS = 10_000;
const SAME_WORDS_MS = 3000;
const PARTIES_MAX = 400;
const TALK_MAX = 300;
const TO_MAX = 8;
const ASKS_MAX = 100;
// Under the 1 MiB answer limit with room for the panel's own fields.
const BYTES_MAX = 900_000;
const ORDER = { waiting: 0, working: 1, quiet: 2 };

const liveState = (s: string): Party["state"] => s === "working" ? "working" : s === "waiting" ? "waiting" : "quiet";

const tilde = (path: string) => { const home = homedir(); return path === home || path.startsWith(home + "/") ? "~" + path.slice(home.length) : path; };

const only = <T>(items: T[] | undefined) => (items?.length === 1 ? items[0] : undefined);

// The terminal's guess can say "waiting" for a Claude that works, and a false "needs you" is the worst mistake here.
function shown(c: ClaudeRow | undefined, o: HostAgent | undefined): Pick<Party, "state" | "since" | "waits"> {
  if (c) return { state: c.state, ...(c.waits && { waits: c.waits }) };
  return o ? { state: o.state, since: o.since } : { state: "quiet" };
}

/** A Codex, Grok or other terminal that a session can pair with: it names its conversation. */
export function pairable(o: HostAgent | undefined): o is HostAgent & { agent: string; sessionId: string } {
  return !!o?.agent && pairingCLIs.includes(o.agent) && !!o.sessionId && UUID.test(o.sessionId);
}

function apart(parties: Party[]) {
  const same = (p: Party) => parties.filter(q => q.name === p.name).length > 1;
  for (const p of parties.filter(same)) p.name += " · " + p.project;
  const count = new Map<string, number>();
  for (const p of [...parties].sort((a, b) => a.key.localeCompare(b.key))) {
    const n = (count.get(p.name) ?? 0) + 1;
    count.set(p.name, n);
    if (n > 1) p.name += " " + n;
  }
}

/** The relay names a session session@machine, and lists two of one name apart: a name that is not listed is no one place. */
function placeOf(c: Contact, machines: Machine[] | undefined): Contact["in"] {
  const at = c.name.lastIndexOf("@");
  if (c.key !== "c:relay:" + c.name || at < 1) return;
  const [session, machine] = [c.name.slice(0, at), "m:" + c.name.slice(at + 1)];
  return machines?.find(m => m.key === machine)?.sessions.filter(s => s === session).length === 1 ? { machine, session } : undefined;
}

export class Joiner {
  /** Where "open" goes: only ever an agent the host listed, never anything from a file. */
  places = new Map<string, HostAgent>();
  /** Every agent the host listed, by party key, for the acts that name one. */
  hosts = new Map<string, HostAgent>();
  /** The live file behind each live Claude party. */
  files = new Map<string, LiveFile>();
  /** A receiver is decided when its row first appears, so a later rename cannot move an old line. */
  private ties = new Map<string, To>();
  /** The instance a machine act goes to: the session whose file the machines came from. */
  machineOwner?: string;
  private lastReport?: LiveMachines;
  private reportedAt = 0;
  private handoverUntil?: number;
  /** What the board last listed, so an act is held to it. */
  machines?: Machine[];
  /** What the one process that finds machines here hears, for the acts on n: and v: nodes. */
  nearby?: LiveNearby;

  private report(from: LiveFile | undefined, now: number) {
    // A former reporter can still hold a list from before a Leave or Remove.
    if (from?.machines && from.machines.at >= this.reportedAt) {
      this.machineOwner = from.instance;
      this.reportedAt = from.machines.at;
      this.handoverUntil = undefined;
      this.lastReport = from.machines;
    } else {
      this.machineOwner = undefined;
      this.handoverUntil ??= now + HANDOVER_MS;
      if (!from || now >= this.handoverUntil) this.lastReport = undefined;
    }
    return this.lastReport;
  }

  build({ agents: hosted, claude, listedAt = 0, live, open, find }: Sources): Omit<Board, "revision" | "seen"> {
    const parties: Party[] = [];
    const asks: Ask[] = [];
    const keys = new Set<string>();
    const places = new Map<string, HostAgent>();
    const hosts = new Map<string, HostAgent>();
    const answers: Answer[] = [];
    const pairs: Pair[] = [];
    /** Each session's party, for the rows that know it only by Claude's id. */
    const partyOf = new Map<string, string>();
    const add = (p: Party, o?: HostAgent, session?: string | null) => {
      if (keys.has(p.key)) return;
      keys.add(p.key);
      parties.push(p);
      if (session && !partyOf.has(session)) partyOf.set(session, p.key);
      if (o) hosts.set(p.key, o);
      if (o?.opens) places.set(p.key, o);
    };
    const hostBySession = Map.groupBy(hosted, o => o.sessionId);
    const liveBySession = Map.groupBy(live, f => f.session.id);
    const claudeBySession = Map.groupBy(claude, c => c.sessionId);
    const usedHost = new Set<HostAgent>();
    const usedClaude = new Set<string>();
    // The hook may still know only the folder. Claude's list has the name SendMessage accepts.
    const names = new Map<string, string>();
    const files = live.map(f => {
      const id = f.session.id;
      const name = only(claudeBySession.get(id))?.name;
      if (!name || liveBySession.get(id)!.length !== 1) return f;
      names.set(id, name);
      return { ...f, session: { ...f.session, name } };
    }).sort((a, b) => a.instance.localeCompare(b.instance));

    for (const f of files) {
      const key = "i:" + f.instance;
      const o = liveBySession.get(f.session.id)!.length === 1 ? only(hostBySession.get(f.session.id)) : undefined;
      const c = only(claudeBySession.get(f.session.id));
      const project = o?.project ?? basename(c?.cwd ?? f.session.cwd);
      if (o) usedHost.add(o);
      if (c) usedClaude.add(c.sessionId);
      const activity = f.session.activity;
      const told = activity && claudeState(activity.status);
      const status = told && (!c || activity.at >= listedAt) ? { state: told } : shown(c, o);
      // Claude's list gives no time, but while it says what the session last told of itself, that is since when.
      if (activity && told === status.state) status.since = activity.at;
      const waits = status.state === "waiting" && told === "waiting" ? waitsOf(activity?.waitingFor) : undefined;
      add({ key, kind: "claude", agent: "claude", name: f.session.name, project, folder: tilde(c?.cwd ?? f.session.cwd), ...status, ...(waits && { waits }), live: true, opens: !!o?.opens, ...(f.takes && { takes: true }), ...(f.work && { work: f.work }) }, o, f.session.id);
      for (const a of f.answers ?? []) answers.push({ key, ...a });
      for (const a of f.agents) {
        const akey = "a:" + a.instance;
        if (keys.has(akey)) continue;
        add({ key: akey, kind: "agent", agent: a.agent, name: a.label ?? a.agent, project, state: liveState(a.state), since: a.since, live: true, opens: false, under: key });
        if (a.ask) asks.push({ key: akey, kind: a.ask.kind, since: a.ask.since, text: a.ask.text });
      }
    }
    for (const o of hosted) {
      if (usedHost.has(o)) continue;
      if (o.sessionId) usedClaude.add(o.sessionId);
      const c = o.sessionId ? only(claudeBySession.get(o.sessionId)) : undefined;
      const agent = o.agent ?? (c ? "claude" : undefined);
      add({ key: "t:" + o.id, kind: o.agent === "claude" || c ? "claude" : "terminal", ...(agent && { agent }), name: c?.name || o.title || o.agent || "terminal", project: o.project, ...(c && { folder: tilde(c.cwd) }), ...shown(c, o), live: false, opens: o.opens, ...(pairable(o) && { pairs: true }) }, o, o.sessionId);
    }
    for (const c of claude) {
      if (usedClaude.has(c.sessionId)) continue;
      add({ key: "s:" + c.sessionId, kind: "claude", agent: "claude", name: c.name || "claude", project: basename(c.cwd), folder: tilde(c.cwd), ...shown(c, undefined), live: false, opens: false }, undefined, c.sessionId);
    }
    for (const f of files) for (const p of f.pairs ?? []) {
      const o = only(hostBySession.get(p.conversation));
      pairs.push({ from: "i:" + f.instance, to: o ? { key: "t:" + o.id, name: o.title || p.name } : { name: p.name }, cli: p.cli, conversation: p.conversation, state: p.state, since: p.since });
    }
    const apps = new Map<string, App>();
    const contacts = new Map<string, Contact>();
    for (const f of files) {
      const key = "i:" + f.instance;
      for (const a of f.apps ?? []) {
        const node = apps.get(a.name) ?? { key: "p:" + a.name, name: a.name, wires: [] };
        apps.set(a.name, node);
        node.wires.push({ to: key, alias: a.alias, state: a.state, connected: !!a.connected, ...(a.asked && { asked: a.asked }), acts: a.state === "paired" && f.takes ? ["unshare"] : [] });
        if (a.state === "asking" && a.id) asks.push({ key, kind: "pairing", id: a.id, app: a.name, ...(a.code && { code: a.code }),
          since: a.asked ?? f.at, text: a.name + " asks to pair with @" + a.alias });
      }
      for (const c of f.contacts ?? []) {
        const colon = c.id.indexOf(":");
        const node = contacts.get(c.id) ?? { key: "c:" + c.id, name: c.name, ...(colon > 0 && { supplier: c.id.slice(0, colon) }), sessions: [], at: c.at };
        contacts.set(c.id, node);
        if (!node.sessions.includes(key)) node.sessions.push(key);
        node.at = Math.max(node.at, c.at);
        if (c.asks) node.asks = Math.min(node.asks ?? c.asks, c.asks);
      }
    }
    this.places = places;
    apart(parties);
    this.hosts = hosts;
    this.files = new Map(files.map(f => ["i:" + f.instance, f]));
    parties.sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
    asks.sort((a, b) => a.since - b.since);
    // A note alone comes from a process that could not take the port; the one that holds it has the rest.
    this.nearby = files.filter(f => f.nearby).sort((a, b) => Number(!!a.nearby!.note) - Number(!!b.nearby!.note) || b.nearby!.at - a.nearby!.at)[0]?.nearby;
    const near = { find, near: this.nearby, now: Date.now() };
    const report = this.report(open ? files.find(f => f.session.id === open) : undefined, near.now);
    this.machines = report ? machineNodes(report, near) : aloneNode(near, parties.some(p => p.kind === "claude"), files.length > 0);
    const here = this.machines?.[0];
    // The last report outlives its session for a moment: until another looks after machines, nobody would take their acts.
    if (here && report && !this.machineOwner) here.waits = true;
    if (here?.shares) here.shares = { ...here.shares, rows: here.shares.rows.map(({ as, ...s }) => {
      const name = names.get(s.id) ?? s.name;
      const party = partyOf.get(s.id);
      return { ...s, name, ...(as && as !== name && { as }), ...(party && { party }) };
    }) };
    for (const c of contacts.values()) { const place = placeOf(c, this.machines); if (place) c.in = place; }
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
    const board = { parties: parties.slice(0, PARTIES_MAX), talk: this.talk(files, contacts), asks: asks.slice(0, ASKS_MAX), answers, pairs, ...(this.machines && { machines: this.machines }),
      ...(apps.size && { apps: [...apps.values()].sort(byName) }), ...(contacts.size && { contacts: [...contacts.values()].sort(byName) }) };
    while (board.talk.length && JSON.stringify(board).length > BYTES_MAX) board.talk = board.talk.slice(0, Math.floor(board.talk.length / 2));
    return board;
  }

  private talk(files: LiveFile[], contacts: Map<string, Contact>): Row[] {
    const byName = Map.groupBy(files, f => f.session.name);
    const byAddress = Map.groupBy(files, f => f.session.address);
    const byOld = Map.groupBy(files.flatMap(f => (f.session.was ?? []).map(address => ({ address, f }))), x => x.address);
    // A closed session's address can go to a new one, which is not whom an older row was for.
    const at = (address: string, when: number) => {
      const now = only(byAddress.get(address)), before = only(byOld.get(address))?.f;
      return before && !(now && now.started <= when) ? before : now;
    };
    const agents = Map.groupBy(files.flatMap(f => f.agents), a => a.instance);
    const tie = (f: LiveFile, t: LiveTarget, when: number): To => {
      switch (t.kind) {
        case "address": { const s = at(t.address, when); return s ? { key: "i:" + s.instance, name: s.session.name } : { name: t.address }; }
        case "name": { const s = only(byName.get(t.name)); return s ? { key: "i:" + s.instance, name: s.session.name } : { name: t.name }; }
        case "agent": { const a = only(agents.get(t.instance)); return a ? { key: "a:" + a.instance, name: a.label ?? a.agent } : { name: "agent" }; }
        // A subagent lives inside its sender's session.
        case "subagent": return { key: "i:" + f.instance, name: t.name ?? "subagent" };
        case "contact": { const c = contacts.get(t.id); return c ? { key: c.key, name: c.name } : { name: t.name ?? "contact" }; }
      }
    };
    const rows: Row[] = [];
    const ids = new Set<string>();
    for (const f of files) for (const t of f.talk) {
      const id = f.instance + "/" + t.id;
      if (ids.has(id)) continue;
      ids.add(id);
      const text = t.text === undefined ? {} : { text: t.text };
      if (t.kind === "heard") {
        const c = contacts.get(t.from.id);
        rows.push({ id, at: t.at, kind: "message", from: c?.key ?? "name:" + (t.from.name ?? "contact"), to: [{ key: "i:" + f.instance, name: f.session.name }], ...text });
        continue;
      }
      // A resumed session took a new key, and its old one may go to a new session with its address.
      const known = this.ties.get(id);
      const holder = known?.key ? this.files.get(known.key) : undefined;
      const moved = known?.key && t.to.kind === "address" && !(holder && holder.started <= t.at) ? tie(f, t.to, t.at) : undefined;
      const to = moved?.key && moved.key !== known?.key ? moved : known ?? tie(f, t.to, t.at);
      this.ties.set(id, to);
      rows.push({ id, at: t.at, kind: t.kind, from: "i:" + f.instance, to: [to], ...text, ...(t.delivered === undefined ? {} : { delivered: t.delivered }), ...(t.unsent && { unsent: t.unsent }) });
    }
    for (const id of this.ties.keys()) if (!ids.has(id)) this.ties.delete(id);
    rows.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    const merged: Row[] = [];
    const open = new Map<string, Row>();
    for (const r of rows) {
      const words = r.text ? [r.from, r.kind, r.unsent, r.text].join("\n") : undefined;
      const into = words ? open.get(words) : undefined;
      if (into && r.at - into.at <= SAME_WORDS_MS) {
        const to = r.to[0]!;
        if (into.to.length < TO_MAX && !into.to.some(t => t.key ? t.key === to.key : t.name === to.name)) into.to.push(to);
        if (into.delivered !== r.delivered) into.delivered = into.delivered === false || r.delivered === false ? false : undefined;
        if (into.delivered === undefined) delete into.delivered;
        continue;
      }
      const row = { ...r, to: [...r.to] };
      merged.push(row);
      if (words) open.set(words, row);
    }
    return merged.reverse().slice(0, TALK_MAX);
  }
}
