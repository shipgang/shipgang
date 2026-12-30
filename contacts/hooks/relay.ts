import type { EngineInterface, On } from "claude-code";
import type { ContactIn, ContactOut, ContactPerson, ContactSent, ContactState } from "../types/index";
import { activate, deliver, type Here } from "./deliver";
import type { ReadLock } from "./lock";

// Asleep until this machine has joined a relay: then every terminal of it takes messages for its project from there.
export const PREFIX = "relay:";
const PORT = 47621;
const POLL_MS = 4000;
const HTTP_MS = 5000;
const PROBE_MS = 1500;
const JOINED = "relay";
const STATE_FILE = "/.shipgang-contacts/relay.json";
const JOIN_HOW = "/contacts join <address> <code>";
export type Joined = { base: string; key: string; machine: string };
/** `seen`: when it last had a terminal open. */
export type Machine = { machine: string; terminals: number; seen?: number };
export type Found = { name: string; address: string };
type Done = { ok: boolean; say: string };
/** `terminal` lasts as long as this process, so a contact id still reaches it after a /clear. */
export type Relay = { terminal: string; polling: boolean; removed: boolean; stop?: () => void };
type Reply = { status: number; body?: unknown };
type Peer = { name: string; ip: string };

/** Plain http is only for networks the owner controls: loopback, the LAN's private ranges and the tailnet. */
export function privateIp(ip: string) {
  if (ip === "127.0.0.1" || ip === "::1") return true;
  // A leading zero reads as octal to some URL parsers: 010.0.0.5 would be 8.0.0.5.
  const v4 = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})$/.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (a === 100 && b >= 64 && b < 128) || a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168);
  }
  return /^f[cd][0-9a-f]{2}:/i.test(ip);
}

export async function joined($: EngineInterface) {
  const j = (await $.store.get(JOINED)) as Joined | undefined;
  return j?.key ? j : undefined;
}

async function post($: EngineInterface, base: string, key: string, path: string, body: object, timeoutMs = HTTP_MS): Promise<Reply> {
  const r = await $.http.fetch(base + path, {
    method: "POST", body: JSON.stringify(body), timeoutMs,
    headers: { "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}) },
  });
  let parsed: unknown;
  try { parsed = r.text ? JSON.parse(r.text) : undefined; } catch { parsed = undefined; }
  return { status: r.status, body: parsed };
}
const said = (r: Reply) => (r.body as { say?: string } | undefined)?.say;

function here4($: EngineInterface, here: Here, relay: Relay) {
  return { terminal: relay.terminal, session: here.id, project: here.project, name: here.projectName, typed: here.alive.typed, title: here.alive.title };
}

async function poll($: EngineInterface, here: Here, lock: ReadLock, relay: Relay) {
  if (!here.since) return;
  const j = await joined($);
  if (!j || !here.id) return;
  const r = await post($, j.base, j.key, "/inbox", here4($, here, relay));
  if (r.status === 401) {
    relay.removed = true;
    return;
  }
  relay.removed = false;
  for (const m of (r.status === 200 ? r.body ?? [] : []) as ContactIn[]) {
    let status: string;
    // Claude Code skips this plugin's own hooks on its own $.contacts.deliver, so it calls deliver itself. A message is
    // this machine's alone: one not shown now comes again at the next poll.
    try { status = (await deliver($, here, lock, m)).status; } catch { continue; }
    if (status === "delivered") await post($, j.base, j.key, "/ack", { id: m.id });
  }
}

async function relayList($: EngineInterface, relay: Relay): Promise<ContactPerson[]> {
  const j = await joined($);
  if (!j) return [];
  const r = await post($, j.base, j.key, "/contacts", { terminal: relay.terminal });
  return r.status === 200 ? r.body as ContactPerson[] : [];
}

async function relaySend($: EngineInterface, here: Here, relay: Relay, m: ContactOut): Promise<ContactSent> {
  const j = await joined($);
  if (!j) return { status: "signin", say: "This machine has not joined a contacts relay: " + JOIN_HOW };
  const r = await post($, j.base, j.key, "/send", { ...m, ...here4($, here, relay) }).catch(() => undefined);
  if (!r || r.status >= 500) return { status: "unknown", say: "The relay did not confirm it." };
  if (r.status === 200) return { status: "sent" };
  if (r.status === 401) return { status: "signin", say: "The relay no longer knows this machine: " + JOIN_HOW };
  return { status: "denied", say: said(r) ?? "The relay refused it." };
}

async function relayStatus($: EngineInterface, id: string): Promise<ContactState | undefined> {
  const j = await joined($);
  if (!j) return undefined;
  const r = await post($, j.base, j.key, "/status", { id });
  return r.status === 200 ? r.body as ContactState : undefined;
}

async function tailscale($: EngineInterface): Promise<Peer[] | undefined> {
  for (const bin of ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]) {
    const r = await $.process.run([bin, "status", "--json"], { timeoutMs: 5000 }).catch(() => undefined);
    if (!r || r.exitCode !== 0) continue;
    let peers: Record<string, { HostName?: string; DNSName?: string; TailscaleIPs?: string[]; Online?: boolean }>;
    try { peers = JSON.parse(r.stdout).Peer ?? {}; } catch { return undefined; }
    return Object.values(peers).flatMap(p => {
      const ip = p.TailscaleIPs?.find(a => a.includes("."));
      const name = (p.DNSName?.split(".")[0] || p.HostName || "").toLowerCase();
      return p.Online && ip && name ? [{ name, ip }] : [];
    });
  }
  return undefined;
}

async function hello($: EngineInterface, base: string) {
  const r = await post($, base, "", "/hello", {}, PROBE_MS).catch(() => undefined);
  return (r?.body as { relay?: string } | undefined)?.relay === "shipgang-contacts";
}

/** The relays of this tailnet, or why there are none. */
export async function findRelays($: EngineInterface): Promise<Found[] | string> {
  const peers = await tailscale($);
  if (peers === undefined) return "Tailscale is not running here, so nothing to look through.";
  const found = (await Promise.all(peers.map(async p => await hello($, "http://" + p.ip + ":" + PORT) ? p : undefined))).filter(p => !!p);
  if (!found.length) return "No machine of this tailnet answers as a contacts relay on port " + PORT + ".";
  return found.map(p => ({ name: p.name, address: p.ip + ":" + PORT }));
}

async function find($: EngineInterface) {
  const found = await findRelays($);
  if (typeof found === "string") return found + " Type the address the relay printed: " + JOIN_HOW;
  return "Relays on this tailnet:\n" + found.map(p => "  " + p.name + "  " + p.address + "   /contacts join " + p.name + " <code>").join("\n")
    + "\nThe code is the one the relay machine shows.";
}

/** This machine's relay is the one running here: its state file knows this machine's key, and its port answers. */
export async function relayHere($: EngineInterface, j: Joined) {
  const home = (await $.env.get("HOME")) ?? (await $.env.get("USERPROFILE"));
  if (!home) return false;
  const state = JSON.parse(await $.fs.read(home + STATE_FILE)) as { port?: unknown; machines?: Record<string, { hash?: string }> };
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(j.key)));
  const hash = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
  return Object.values(state.machines ?? {}).some(m => m.hash === hash)
    && Number.isInteger(state.port) && await hello($, "http://127.0.0.1:" + state.port);
}

/** "removed": the relay no longer knows this machine's key. The name the relay knows it by is kept here. */
export async function machinesOf($: EngineInterface, j: Joined): Promise<Machine[] | "removed" | undefined> {
  const r = await post($, j.base, j.key, "/machines", {}).catch(() => undefined);
  if (r?.status === 401) return "removed";
  const got = r?.status === 200 ? r.body as { me?: string; machines?: Machine[] } : undefined;
  if (!got?.me || !Array.isArray(got.machines)) return undefined;
  if (got.me !== j.machine) await $.store.set(JOINED, { ...j, machine: got.me });
  return got.machines;
}

/** An address the person typed, as an http base, only on a private network: an IP, or a Tailscale machine's name. */
async function baseOf($: EngineInterface, typed: string) {
  const m = /^(?:\[([0-9a-f:]+)\]|([^:\s]+))(?::(\d{1,5}))?$/i.exec(typed);
  if (!m) return undefined;
  const port = m[3] ? Number(m[3]) : PORT;
  let host = m[1] ?? m[2]!;
  if (!/^[\d.]+$/.test(host) && !host.includes(":")) {
    const peer = (await tailscale($))?.find(p => p.name === host.toLowerCase().split(".")[0]);
    if (!peer) return undefined;
    host = peer.ip;
  }
  if (!privateIp(host) || port < 1 || port > 65535) return undefined;
  return "http://" + (host.includes(":") ? "[" + host + "]" : host) + ":" + port;
}

async function machineName($: EngineInterface) {
  const r = await $.process.run(["hostname", "-s"], { timeoutMs: 3000 }).catch(() => undefined);
  const name = r?.exitCode === 0 ? r.stdout.trim() : "";
  return name.normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/g, "d").toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 32) || "machine";
}

export async function joinRelay($: EngineInterface, here: Here, relay: Relay, address: string, code: string, name?: string): Promise<Done> {
  const no = (say: string) => ({ ok: false, say });
  const base = await baseOf($, address);
  if (!base) return no("Not an address on this LAN or tailnet: " + address + ". Plain http only goes to private addresses (10.x, 172.16-31.x, 192.168.x, 100.64-127.x, fd..) or a Tailscale machine's name.");
  const r = await post($, base, "", "/join", { code, machine: name || await machineName($) }).catch(() => undefined);
  if (!r) return no("No relay answers at " + base.slice(7) + ". Is it running, and is this machine on that network?");
  const got = r.body as { machine?: string; key?: string; say?: string } | undefined;
  if (r.status !== 200 || !got?.key || !got.machine) return no("Not joined: " + (said(r) ?? "the relay refused it (" + r.status + ")."));
  await $.store.set(JOINED, { base, key: got.key, machine: got.machine });
  await activate($, here);
  relay.removed = false;
  return { ok: true, say: "Joined the relay at " + base.slice(7) + " as \"" + got.machine + "\". Its key is saved on this machine.\n" + (got.say ? got.say + "\n" : "")
    + "Every Claude Code terminal here can now message the terminals of the other joined machines, and they can message these. "
    + "A message to a terminal is only read: the turn that shows it can search and read that project, and answer once." };
}

/** On a refusal `say` is the relay's own reason, such as a name that is taken. */
export async function renameMachine($: EngineInterface, name: string): Promise<Done> {
  const j = await joined($);
  if (!j) return { ok: false, say: "This machine has not joined a relay." };
  const r = await post($, j.base, j.key, "/rename", { name }).catch(() => undefined);
  const machine = (r?.body as { machine?: string } | undefined)?.machine;
  if (r?.status !== 200 || !machine) return { ok: false, say: r ? said(r) ?? "The relay refused it (" + r.status + ")." : "The relay at " + j.base.slice(7) + " does not answer." };
  await $.store.set(JOINED, { ...j, machine });
  return { ok: true, say: "This machine is now \"" + machine + "\" on the relay. Messages to its old name still arrive." };
}

export async function leaveRelay($: EngineInterface) {
  const j = await joined($);
  if (!j) return "This machine has not joined a relay.";
  await post($, j.base, j.key, "/forget", {}).catch(() => undefined);
  await $.store.delete(JOINED);
  return "Left the relay at " + j.base.slice(7) + ". Its key is deleted here.";
}

export async function command($: EngineInterface, here: Here, relay: Relay, args: string) {
  const [verb = "", ...rest] = args.trim().split(/\s+/).filter(Boolean);
  if (verb === "join" && !rest.length) return find($);
  if (verb === "join" && rest.length >= 2 && rest.length <= 3) return (await joinRelay($, here, relay, rest[0]!, rest[1]!, rest[2])).say;
  if (verb === "rename" && rest.length) {
    const done = await renameMachine($, rest.join(" "));
    return done.ok ? done.say : "Not renamed: " + done.say;
  }
  if (verb === "leave") return leaveRelay($);
  if (verb === "") {
    const j = await joined($);
    if (!j) return "Not joined to a contacts relay. " + JOIN_HOW + ", or /contacts join to look on Tailscale.";
    if (relay.removed) return "The relay at " + j.base.slice(7) + " no longer knows \"" + j.machine + "\". " + JOIN_HOW;
    const people = await relayList($, relay).catch(() => undefined);
    if (!people) return "Joined as \"" + j.machine + "\", but the relay at " + j.base.slice(7) + " does not answer.";
    return "Joined as \"" + j.machine + "\" at " + j.base.slice(7) + ".\n"
      + (people.length ? people.map(p => "  " + p.name.padEnd(40) + "  " + p.id + (p.note ? "  (" + p.note + ")" : "")).join("\n") : "  No other terminal is open.");
  }
  return "Usage: /contacts · /contacts join [<address> <code> [name]] · /contacts rename <name> · /contacts leave";
}

export function relayHooks(on: On, here: Here, relay: Relay) {
  on("contacts.list", async ($, e, next) => {
    const under = await next(e);
    if (under.deny !== undefined) return under;
    return { value: [...under.value, ...await relayList($, relay).catch(() => [])] };
  });
  on("contacts.send", async ($, e, next) => e.to.startsWith(PREFIX) ? { value: await relaySend($, here, relay, e) } : next(e))
    .catch(() => ({ value: { status: "unknown", say: "The relay did not confirm it." } }));
  on("contacts.status", async ($, e, next) => {
    const mine = await relayStatus($, e.id).catch(() => undefined);
    return mine && mine.state !== "unknown" ? { value: mine } : next(e);
  });
  on("command.run", { command: "contacts" }, async ($, e) => ({ text: await command($, here, relay, e.args) }))
    .catch(() => ({ text: "/contacts failed. Try again." }));
}

/** Each terminal asks the relay for its project's messages; asleep until this machine has joined. */
export async function startRelay($: EngineInterface, here: Here, lock: ReadLock, relay: Relay) {
  await $.command.register({ name: "contacts", description: "Join this machine to a contacts relay, or see the terminals it reaches",
    argumentHint: "[join [<address> <code> [name]] | rename <name> | leave]" }).catch(() => undefined);
  if (await joined($).catch(() => undefined)) await activate($, here).catch(() => undefined);
  relay.stop?.();
  relay.stop = $.clock.every(POLL_MS, () => {
    if (relay.polling) return;
    relay.polling = true;
    void poll($, here, lock, relay).catch(() => undefined).finally(() => { relay.polling = false; });
  }).cancel;
}

/** A /clear or a resume keeps this terminal open. */
export async function endRelay($: EngineInterface, relay: Relay, reason: string) {
  if (reason === "clear" || reason === "resume") return;
  relay.stop?.();
  relay.stop = undefined;
  const j = await joined($).catch(() => undefined);
  if (j) await post($, j.base, j.key, "/leave", { terminal: relay.terminal }, 2000).catch(() => undefined);
}
