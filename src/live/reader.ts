import { execFile } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { isRecord as record } from "../../sdk/src/protocol.ts";
import { nearbyOf, PIN } from "./nearby.ts";
import { ANSWERS_MAX, FILE_MAX, LIVE_VERSION, SESSIONS_MAX, TALK_MAX, TEXT_MAX, type LiveAgent, type LiveAnswer, type LiveApp, type LiveAsk, type LiveContact, type LiveFile, type LiveHeard, type LiveInvite, type LiveMachines, type LivePair, type LiveTalk, type LiveTarget, WAS_MAX } from "./format.ts";

const MASK = 0o777;
const PS_MS = 5000;
// A pid reused within this long keeps a dead server's file on a board that long.
const VERIFIED_MS = 60_000;
const CWD_MAX = 4096;
// ps prints start times to the second.
const START_SLACK_MS = 2000;
const AGENTS_MAX = 50;
const MACHINES_MAX = 50;
const HERE_STATES = new Set(["connected", "down", "removed", "asking"]);
const NOTES = new Set(["removed", "refused", "ended"]);
const PAIRS_MAX = 8;
export const APPS_MAX = 32;
export const CONTACTS_MAX = 20;
export const PAIR_CODE = /^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/;
const APP_STATES = new Set(["paired", "open", "asking"]);
const LINE_MAX = 2048;
const NAME_MAX = 200;
export const ID = /^[\w.:#@-]{1,200}$/;
// Addresses carry socket paths, such as uds:/tmp/x.sock.
const ADDRESS = /^[^\p{Cc}\s]{1,300}$/u;
// A session's or an app's name is in it, in the person's own letters and with its spaces.
const CONTACT = /^[^\p{Cc}]{1,200}$/u;
export const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Another server may be mid-rename, from a newer version or hostile: anything odd reads as absent.
function privateJson<T>(path: string, read: (value: unknown) => T): T | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.geteuid!() || (stat.mode & MASK) !== 0o600 || stat.size > FILE_MAX) return;
    return read(JSON.parse(readFileSync(fd, "utf8")));
  } catch { return; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function readLive(path: string): LiveFile | undefined {
  return privateJson(path, liveFile);
}

/** Only the open board knows Claude's current names. Addresses still come from the running sessions. */
export function boardNames(path: string) {
  const names = new Map<string, string>();
  privateJson(path, open => {
    if (!record(open) || !time(open.until) || open.until <= Date.now() || !Array.isArray(open.sessions)) return;
    for (const s of open.sessions) {
      if (!record(s) || !id(s.id)) continue;
      const name = text(s.name);
      if (name) names.set(s.id, names.has(s.id) ? "" : name);
    }
  });
  return names;
}

/** Ours alone: no one else may add, rename or read what is in it. */
export function privateFolder(path: string) {
  const s = lstatSync(path, { throwIfNoEntry: false });
  return !!s && s.isDirectory() && s.uid === process.geteuid!() && (s.mode & MASK) === 0o700;
}

export function alive(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

const PS = ["/bin/ps", "/usr/bin/ps"];

// One ps for all: a reused pid belongs to a process that started later than the file says.
function startTimes(pids: number[]) {
  return new Promise<Map<number, number>>(resolve => {
    const ps = PS.find(p => existsSync(p));
    if (!ps || !pids.length) return resolve(new Map());
    execFile(ps, ["-o", "pid=,lstart=", "-p", pids.join(",")], { env: { PATH: "/bin:/usr/bin", LC_ALL: "C", TZ: "UTC" }, timeout: PS_MS }, (error, stdout) => {
      const starts = new Map<number, number>();
      if (!error || stdout) for (const line of String(stdout).split("\n")) {
        const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
        // ps prints local time with no zone: asked for UTC, read as UTC, whatever TZ this process has.
        const at = m ? Date.parse(m[2]! + " GMT") : NaN;
        if (m && Number.isFinite(at)) starts.set(Number(m[1]), at);
      }
      resolve(starts);
    });
  });
}

/** The files whose writer still runs: its pid is alive and started when the file says. A ps that cannot say keeps the file.
 * verified: pairs ps confirmed lately, so a board that looks every few seconds asks ps only of new ones. */
export async function current<T extends { pid: number; started: number }>(files: T[], verified?: Map<string, number>, now = Date.now()) {
  if (verified) for (const [pair, at] of verified) if (now - at >= VERIFIED_MS) verified.delete(pair);
  const pair = (f: T) => f.pid + ":" + f.started;
  const running = files.filter(f => alive(f.pid));
  const starts = await startTimes([...new Set(running.filter(f => !verified?.has(pair(f))).map(f => f.pid))]);
  return running.filter(f => {
    if (verified?.has(pair(f))) return true;
    const start = starts.get(f.pid);
    if (start === undefined) return true;
    const same = Math.abs(start - f.started) <= START_SLACK_MS;
    if (same) verified?.set(pair(f), now);
    return same;
  });
}

const time = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const id = (v: unknown): v is string => typeof v === "string" && ID.test(v);
const contactId = (v: unknown): v is string => typeof v === "string" && CONTACT.test(v);
// Control characters could break the panel's layout or fake lines; labels stay one bounded line.
export const text = (v: unknown, max = NAME_MAX) => typeof v === "string" ? v.replace(/\p{Cc}+/gu, " ").trim().slice(0, max) : undefined;
const optional = <T>(key: string, v: T | undefined) => (v === undefined ? {} : { [key]: v });

function target(t: unknown): LiveTarget | undefined {
  if (!record(t)) return;
  const name = text(t.name);
  switch (t.kind) {
    case "address": return typeof t.address === "string" && ADDRESS.test(t.address) ? { kind: "address", address: t.address } : undefined;
    case "name": return name ? { kind: "name", name } : undefined;
    case "subagent": return id(t.id) ? { kind: "subagent", id: t.id, ...optional("name", name) } : undefined;
    case "agent": return id(t.instance) ? { kind: "agent", instance: t.instance } : undefined;
    case "contact": return contactId(t.id) ? { kind: "contact", id: t.id, ...optional("name", name) } : undefined;
  }
}

function talk(t: unknown): LiveTalk | LiveHeard | undefined {
  if (!record(t) || !id(t.id) || !time(t.at)) return;
  const all = { ...optional("conversation", id(t.conversation) ? t.conversation : undefined), ...optional("text", text(t.text, TEXT_MAX)) };
  if (t.kind === "heard") {
    const from = target(t.from);
    return from?.kind === "contact" ? { id: t.id, at: t.at, kind: t.kind, from, ...all } : undefined;
  }
  if (t.kind !== "message" && t.kind !== "handoff") return;
  const to = target(t.to);
  if (!to) return;
  const delivered = typeof t.delivered === "boolean" ? t.delivered : undefined;
  return { id: t.id, at: t.at, kind: t.kind, to, ...optional("by", text(t.by)), ...all, ...optional("delivered", delivered), ...optional("unsent", t.unsent === true || undefined) };
}

function ask(a: unknown): LiveAsk | undefined {
  if (!record(a) || (a.kind !== "permission" && a.kind !== "question") || !time(a.since) || (a.by !== "claude" && a.by !== "person")) return;
  return { kind: a.kind, since: a.since, by: a.by, text: text(a.text, TEXT_MAX) ?? "" };
}

const STATES = new Set(["working", "waiting", "idle", "failed"]);

function agent(a: unknown): LiveAgent | undefined {
  if (!record(a) || !id(a.instance) || !text(a.agent) || !STATES.has(a.state as string) || !time(a.since)) return;
  return { instance: a.instance, agent: text(a.agent)!, state: a.state as LiveAgent["state"], since: a.since, ...optional("label", text(a.label)), ...optional("ask", ask(a.ask)) };
}

const ANSWER_STATES = new Set(["queued", "done", "refused"]);
const PAIR_STATES = new Set(["waiting", "joined", "refused", "timed-out", "ended"]);

function answer(a: unknown): LiveAnswer | undefined {
  if (!record(a) || !UUID.test(String(a.id)) || !time(a.at) || !ANSWER_STATES.has(a.state as string)) return;
  return { id: a.id as string, at: a.at, state: a.state as LiveAnswer["state"], ...optional("say", text(a.say, TEXT_MAX)), ...optional("line", text(a.line, LINE_MAX)) };
}

function pair(p: unknown): LivePair | undefined {
  if (!record(p) || !id(p.cli) || !UUID.test(String(p.conversation)) || !PAIR_STATES.has(p.state as string) || !time(p.since)) return;
  return { cli: p.cli, conversation: p.conversation as string, name: text(p.name) || p.cli, state: p.state as LivePair["state"], since: p.since };
}

function app(a: unknown): LiveApp | undefined {
  if (!record(a) || !text(a.name) || !text(a.alias) || !APP_STATES.has(a.state as string)) return;
  return { name: text(a.name)!, alias: text(a.alias)!, state: a.state as LiveApp["state"],
    ...(a.state === "asking" && typeof a.id === "string" && UUID.test(a.id) && { id: a.id,
      ...optional("code", typeof a.code === "string" && PAIR_CODE.test(a.code) ? a.code : undefined) }),
    ...(a.connected === true ? { connected: true as const } : {}), ...optional("asked", time(a.asked) ? a.asked : undefined) };
}

function contact(c: unknown): LiveContact | undefined {
  if (!record(c) || !contactId(c.id) || !text(c.name) || !time(c.at)) return;
  return { id: c.id, name: text(c.name)!, at: c.at, ...optional("asks", time(c.asks) ? c.asks : undefined) };
}

const list = <T>(v: unknown, max: number, each: (x: unknown) => T | undefined) =>
  Array.isArray(v) ? v.slice(-max).map(each).filter((x): x is T => x !== undefined) : [];

const address = (v: unknown) => typeof v === "string" && ADDRESS.test(v) ? v : undefined;

function tailnet(t: unknown) {
  if (!record(t) || !text(t.name)) return;
  return { name: text(t.name)!, ...optional("owner", text(t.owner) || undefined) };
}

const short = (c: unknown) => typeof c === "string" && /^\d{3} \d{3}$/.test(c) ? c : undefined;
const INVITE_KINDS = new Set(["one", "several"]);
const INVITE_STATES = new Set(["open", "used", "expired", "ended"]);
function invite(i: unknown): LiveInvite | undefined {
  if (!record(i) || !INVITE_KINDS.has(i.kind as string) || !INVITE_STATES.has(i.state as string) || !time(i.until) || typeof i.ask !== "boolean") return;
  return {
    kind: i.kind as LiveInvite["kind"], state: i.state as LiveInvite["state"], until: i.until, ask: i.ask,
    joined: list(i.joined, MACHINES_MAX, x => record(x) && text(x.machine) && time(x.at) ? { machine: text(x.machine)!, at: x.at } : undefined),
    addresses: list(i.addresses, MACHINES_MAX, x => record(x) && typeof x.address === "string" && ADDRESS.test(x.address)
      ? { address: x.address, ...(x.route === "lan" || x.route === "tailscale" ? { route: x.route } : {}) } : undefined),
  };
}

function machines(m: unknown): LiveMachines | undefined {
  if (!record(m) || !time(m.at)) return;
  const h = record(m.here) ? m.here : undefined;
  const here = h && text(h.name) && text(h.relay) && HERE_STATES.has(h.state as string)
    ? { name: text(h.name)!, relay: text(h.relay)!, state: h.state as NonNullable<LiveMachines["here"]>["state"], ...optional("code", short(h.code)) } : undefined;
  const names = (v: unknown) => list(v, SESSIONS_MAX, s => text(s) || undefined);
  const n = record(m.note) && NOTES.has(m.note.what as string) && text(m.note.relay) ? m.note : undefined;
  const note = n && { what: n.what as NonNullable<LiveMachines["note"]>["what"], relay: text(n.relay)!, ...optional("host", text(n.host) || undefined) };
  const s = record(m.shares) && typeof m.shares.fresh === "boolean" ? m.shares : undefined;
  const left = s && record(s.more) && count(s.more.on) && count(s.more.off) ? { on: s.more.on, off: s.more.off } : undefined;
  const shares = s && { fresh: s.fresh as boolean, ...optional("more", left), rows: list(s.rows, SESSIONS_MAX, x => record(x) && id(x.id) && text(x.name) && typeof x.on === "boolean" ? { id: x.id, name: text(x.name)!, on: x.on, ...optional("as", text(x.as) || undefined) } : undefined) };
  return {
    at: m.at, ...optional("name", text(m.name) || undefined), ...optional("note", note), ...optional("shares", shares), ...optional("here", here), ...(m.hosts === true ? { hosts: true as const } : {}), ...optional("invite", invite(m.invite)),
    list: list(m.list, MACHINES_MAX, x => record(x) && text(x.name) ? { name: text(x.name)!, online: x.online === true, sessions: names(x.sessions), ...(count(x.more) && { more: x.more }), ...(x.route === "lan" || x.route === "tailscale" ? { route: x.route } : {}) } : undefined),
    found: list(m.found, MACHINES_MAX, x => record(x) && text(x.name) && typeof x.address === "string" && ADDRESS.test(x.address) ? { name: text(x.name)!, address: x.address, ...optional("owner", text(x.owner) || undefined), ...(x.mine === true ? { mine: true as const } : {}), ...(typeof x.pin === "string" && PIN.test(x.pin) ? { pin: x.pin } : {}) } : undefined),
    asking: list(m.asking, MACHINES_MAX, x => record(x) && id(x.id) && text(x.machine) && typeof x.from === "string" && ADDRESS.test(x.from) && time(x.at)
      ? { id: x.id, machine: text(x.machine)!, from: x.from, at: x.at, ...optional("tailnet", tailnet(x.tailnet)), ...optional("code", short(x.code)),
        ...(x.invite === true ? { invite: true as const } : {}), ...(typeof x.near === "string" && /^[\da-f]{64}$/.test(x.near) ? { near: x.near } : {}) } : undefined),
  };
}

// Fields it doesn't know are dropped, so nothing a file adds ever reaches the panel.
function liveFile(f: unknown): LiveFile | undefined {
  if (!record(f) || f.v !== LIVE_VERSION || typeof f.instance !== "string" || !UUID.test(f.instance)) return;
  if (!Number.isSafeInteger(f.pid) || (f.pid as number) <= 0 || !time(f.started) || !time(f.at) || !record(f.session)) return;
  const s = f.session;
  const name = text(s.name);
  if (!id(s.id) || !name || typeof s.cwd !== "string") return;
  const a = s.activity;
  const activity = record(a) && time(a.at) && a.at <= f.at && (a.status === "idle" || a.status === "busy" || a.status === "waiting")
    ? { at: a.at, status: a.status } as const : undefined;
  const session = { id: s.id, name, ...optional("activity", activity), cwd: text(s.cwd, CWD_MAX)!, ...optional("address", address(s.address)), ...optional("was", Array.isArray(s.was) ? list(s.was, WAS_MAX, address) : undefined) };
  const extra = { ...optional("takes", f.takes === true ? true as const : undefined), ...optional("answers", Array.isArray(f.answers) ? list(f.answers, ANSWERS_MAX, answer) : undefined), ...optional("pairs", Array.isArray(f.pairs) ? list(f.pairs, PAIRS_MAX, pair) : undefined),
    ...optional("apps", Array.isArray(f.apps) ? list(f.apps, APPS_MAX, app) : undefined), ...optional("contacts", Array.isArray(f.contacts) ? list(f.contacts, CONTACTS_MAX, contact) : undefined),
    ...optional("nearby", nearbyOf(f.nearby)) };
  return { v: LIVE_VERSION, instance: f.instance, pid: f.pid as number, started: f.started, at: f.at, session, talk: list(f.talk, TALK_MAX, talk), agents: list(f.agents, AGENTS_MAX, agent), ...optional("machines", machines(f.machines)), ...extra };
}
