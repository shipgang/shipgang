// Finds machines on this network: one process per machine holds the port, says who this machine is, and hears the others.
import { randomBytes } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { kindOf } from "../../sdk/src/relay.ts";
import { findSwitch } from "../live/find.ts";
import { announced, announcement, publicOf } from "../../sdk/src/invite.ts";
import { ShortCodes, type Step } from "./near-code.ts";
import { folderOf } from "../../sdk/src/local-files.ts";
import { HASH, idOf, NEAR_MAX, PIN } from "../live/nearby.ts";
import type { LiveNear, LiveNearby } from "../live/format.ts";
import { writeAtomic } from "../live/writer.ts";
import { alive } from "../live/reader.ts";

export const NEAR_PORT = 47621;
// Organisation-local scope, as SSDP's 239.255.255.250; a TTL of 1 keeps it on this network.
export const GROUP = "239.255.47.62";
const FORMAT = 1;
const PACKET_MAX = 1024;
const NAME_RAW_MAX = 64;
const NAME_MAX = 32;
const KEY_BYTES = 32;
const SIG_BYTES = 64;
const MAX_PORT = 65_535;
const EXEC_MS = 5000;
const INVITES_MAX = 8;
const ADDRESSES_MAX = 8;
const LOOK_MS = 2000;
const ANNOUNCE_MS = 5000;
const STALE_MS = 20_000;
const RETRY_MS = 10_000;
const TAILNET_MS = 60_000;
const PROBE_MS = 500;
// Per sender and for all: a flood costs a few comparisons a packet, never memory.
const FROM_MAX = 20;
const FROM_MS = 10_000;
const ALL_MAX = 200;
// Two entries an address: one machine, and the one it replaced a moment ago.
const ADDRESS_MAX = 2;
// A machine heard on its LAN and its tailnet both keeps the address first heard while that one still speaks.
const ROUTE_MS = 12_000;
const SECOND = 1000;
const TAILSCALE = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"];
// Wi-Fi and Ethernet only: docker bridges, VM networks and VPN tunnels are not this network.
const LAN_IF = /^(?:en|eth|wl)/;
const REFUSED = new Set(["EHOSTUNREACH", "EPERM", "EACCES", "ENETUNREACH"]);
const PHONE = /^(?:ios|android)$/i;

export const NOTES = {
  darwin: "macOS keeps this terminal app off the local network, so no machine here can be found. Allow it in System Settings > Privacy & Security > Local Network, then open the board again.",
  tailscale: "macOS keeps this terminal app off the local network, so machines on this Wi-Fi or LAN can't be found. Tailscale still works. Allow it in System Settings > Privacy & Security > Local Network, then open the board again.",
  busy: "Another login or program on this computer holds UDP port " + NEAR_PORT + ", so this one does not find machines. Use the invite line.",
};

/** macOS refuses Local Network access to sends; elsewhere a firewall stops what comes in, which a send never sees. */
export const refusalNote = (platform: NodeJS.Platform, code: string | undefined) =>
  platform === "darwin" && REFUSED.has(code ?? "") ? NOTES.darwin : undefined;

// A Wi-Fi change or a wake from sleep fails a look or two with the same errors, so only several in a row say so.
const REFUSED_LOOKS = 3;
/** Fed only multicast sends on interfaces that still exist; the first that works unsays it. */
export class Refusal {
  private count = 0;
  note: string | undefined;
  private readonly platform: NodeJS.Platform;
  constructor(platform: NodeJS.Platform) { this.platform = platform; }
  look(codes: (string | undefined)[]) {
    if (codes.some(c => c === undefined)) { this.count = 0; this.note = undefined; return; }
    const code = codes.find(c => refusalNote(this.platform, c));
    if (!code) return;
    if (++this.count >= REFUSED_LOOKS) this.note = refusalNote(this.platform, code);
  }
}

export type NearbyOptions = {
  /** ~/.shipgang/v1: the switch, this machine's key for its next join, the memberships. */
  home: string;
  /** The relay this machine would host: its port, pin and the invitations it gave. */
  relayState: string;
  publish(n: LiveNearby | undefined): void;
  port?: number;
  bind?: string;
  name?: string;
  platform?: NodeJS.Platform;
  /** The addresses each announcement goes through by multicast. */
  interfaces?: () => string[];
  /** Where it goes by unicast: this tailnet's online machines; tests give loopback ones, with a port. */
  targets?: () => Promise<string[]>;
  /** This machine's own addresses, signed in each packet: one heard from elsewhere is dropped. */
  addresses?: () => string[];
  /** Whom it listens to. */
  allow?: (ip: string) => boolean;
  /** The memberships: the SDK's, which SHIPGANG_HOME does not move. */
  relays?: string;
};

// t: the last time it signed; port: where it answers; since: when it first invited this machine.
type Heard = LiveNear & { invite: string[]; spoke: number; t: number; port: number; since?: number };
type Relay = { port: number; pin: string; members: string[]; near: { key: string; machine: string; at: number; until: number; state: string; na?: string; as?: string }[] };

export const machineName = (raw: string) => raw.normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/g, "d").toLowerCase()
  .replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, NAME_MAX) || "machine";
const json = (path: string) => { try { return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>; } catch { return undefined; } };

export function lanInterfaces() {
  return Object.entries(networkInterfaces()).flatMap(([name, list]) => LAN_IF.test(name)
    ? (list ?? []).filter(a => a.family === "IPv4" && !a.internal && kindOf(a.address) === "LAN").map(a => a.address) : []);
}
const privateSender = (ip: string) => kindOf(ip) === "LAN" || kindOf(ip) === "tailscale";

let peersAt = -Infinity, peers: string[] = [], selfIPs: string[] = [];
async function tailnetPeers(platform: NodeJS.Platform) {
  if (Date.now() - peersAt < TAILNET_MS) return peers;
  peersAt = Date.now();
  for (const bin of platform === "darwin" ? TAILSCALE : TAILSCALE.slice(0, 1)) {
    const out = await new Promise<string | undefined>(resolve => execFile(bin, ["status", "--json"], { timeout: EXEC_MS }, (e, s) => resolve(e ? undefined : s)));
    if (out === undefined) continue;
    try {
      const st = JSON.parse(out) as { BackendState?: string; Self?: { TailscaleIPs?: string[] }; Peer?: Record<string, { Online?: boolean; OS?: string; TailscaleIPs?: string[] }> };
      selfIPs = st.BackendState === "Running" ? (st.Self?.TailscaleIPs ?? []).filter(a => kindOf(a) === "tailscale" && a.includes(".")) : [];
      // A phone runs no ShipGang, and a packet a minute would wake it.
      peers = st.BackendState === "Running" ? Object.values(st.Peer ?? {}).flatMap(p => p.Online && !PHONE.test(p.OS ?? "") ? (p.TailscaleIPs ?? []).filter(a => kindOf(a) === "tailscale" && a.includes(".")).slice(0, 1) : []) : [];
    } catch { peers = []; selfIPs = []; }
    return peers;
  }
  selfIPs = [];
  return peers = [];
}


export class Nearby {
  private sock: Socket | undefined;
  private binding = false;
  private looking = false;
  private retryAt = 0;
  private heard = new Map<string, Heard>();
  private from = new Map<string, number[]>();
  private all = { at: 0, count: 0 };
  private joined = new Set<string>();
  private blocked: { key: string; machine: string }[] = [];
  private note: string | undefined;
  private refusal: Refusal;
  // The last round reached a machine on the tailnet, which macOS does not count as the local network.
  private tailnet = false;
  private sentAt = -Infinity;
  private stamped = 0;
  private codes = new ShortCodes();
  // Na of each invitation announced at the last look, and the keys whose new one waits for the next.
  private asked = new Map<string, string>();
  private held = new Set<string>();
  // When this process last began to hold the port: what was given before, another process may have answered.
  private born = Infinity;
  // A machine heard first is answered at the next look, not at the end of the round; once a round, so a flood cannot drive it.
  private met = false;
  private metAt = -Infinity;
  private sent = "";
  private shown = "";
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly o: Required<Omit<NearbyOptions, "publish" | "relays">> & Pick<NearbyOptions, "publish" | "relays">;
  private me = { seed: "", key: "", name: "", relay: undefined as Relay | undefined, hosts: false, lone: false, member: undefined as string | undefined, memberAt: 0 };

  constructor(o: NearbyOptions) {
    const platform = o.platform ?? process.platform;
    this.refusal = new Refusal(platform);
    this.o = { port: NEAR_PORT, bind: "0.0.0.0", name: machineName(hostname().split(".")[0] ?? ""), platform, interfaces: lanInterfaces,
      targets: () => tailnetPeers(platform), addresses: () => [...lanInterfaces(), ...selfIPs], allow: privateSender, ...o };
  }
  /** The port it holds, once it holds one. */
  get port() { return this.sock ? this.sock.address().port : undefined; }
  start() { this.timer ??= setInterval(() => void this.look(), LOOK_MS); this.timer.unref?.(); return this.look(); }
  stop() { clearInterval(this.timer); this.timer = undefined; this.close(); this.o.publish(undefined); }

  private get pidFile() { return join(this.o.home, "nearby.pid"); }
  private close() {
    if (!this.sock) return;
    this.sock.close();
    this.sock = undefined;
    this.joined.clear();
    this.heard.clear();
    this.refusal = new Refusal(this.o.platform);
    try { if (json(this.pidFile)?.pid === process.pid) rmSync(this.pidFile, { force: true }); } catch { /* the next holder writes its own */ }
  }

  async look(now = Date.now()) {
    if (this.looking) return;
    this.looking = true;
    // A home it cannot write stops finding machines, never the server and the session's agents with it.
    try { await this.step(now); } catch { /* tried again next look */ } finally { this.looking = false; }
  }
  private async step(now: number) {
    // Off, or no board was ever opened here: no socket, nothing sent.
    if (findSwitch(this.o.home) !== true) {
      // The others would keep its card, with Invite, until it has been quiet for a while.
      if (this.sock && !this.me.member) await this.announce(this.gone(), now);
      this.close(); this.note = undefined; this.shown = ""; this.o.publish(undefined);
      return;
    }
    if (!this.sock) await this.bind(now);
    if (!this.sock) return this.show(now);
    await this.know();
    this.memberships(now);
    for (const [key, h] of this.heard) if (now - h.at > STALE_MS) this.heard.delete(key);
    // A second invitation of one machine waits a look: a board is up to a second late, so that machine's must drop the first one's digits
    // before this one shows new ones.
    const given = this.given(now);
    this.held = new Set(given.filter(g => (this.asked.get(g.key) ?? g.na) !== g.na).map(g => g.key));
    const open = given.filter(g => !this.held.has(g.key));
    this.asked = new Map(open.map(g => [g.key, g.na]));
    const packet = this.packet(now);
    const early = this.met && now - this.metAt >= ANNOUNCE_MS;
    this.met = false;
    if (early) this.metAt = now;
    // Kept while the relay's file names the invitation: a relay away for a look must not let a second Nb count.
    const r = this.me.relay;
    const fresh = r ? this.codes.invitations(this.me.key, r.pin, open, this.born) : [];
    const sends = this.me.hosts && !this.me.member;
    if (early || packet !== this.sent || now - this.sentAt >= ANNOUNCE_MS) {
      await this.announce(packet, now);
      const again = this.codes.round(now);
      if (sends) await this.steps(again);
    } else if (sends) await this.steps(fresh);
    this.show(now);
  }

  private async bind(now: number) {
    if (this.binding || now < this.retryAt) return;
    this.binding = true;
    const sock = createSocket({ type: "udp4", reuseAddr: false });
    const got = await new Promise<string | undefined>(resolve => { sock.once("error", e => resolve((e as NodeJS.ErrnoException).code ?? "error")); sock.bind(this.o.port, this.o.bind, () => resolve(undefined)); });
    this.binding = false;
    if (got) {
      sock.close();
      this.retryAt = now + RETRY_MS;
      // Another process of this login holds it and finds machines for all of them.
      const holder = json(this.pidFile)?.pid;
      this.note = typeof holder === "number" && holder !== process.pid && alive(holder) ? undefined : NOTES.busy;
      return;
    }
    sock.on("error", () => {});
    sock.on("message", (buf, r) => void this.hear(buf, r.address.replace(/^::ffff:/, ""), Date.now(), r.port));
    sock.setMulticastTTL(1);
    sock.setMulticastLoopback(false);
    this.sock = sock;
    this.born = Date.now();
    this.note = undefined;
    mkdirSync(this.o.home, { recursive: true, mode: 0o700 });
    writeAtomic(this.pidFile, JSON.stringify({ pid: process.pid }));
  }

  /** This machine's Ed25519 seed, made once; only its public key and its signatures leave the machine. */
  private seed() {
    const path = join(this.o.home, "nearby.key");
    try { const k = readFileSync(path, "utf8").trim(); if (HASH.test(k)) return k; } catch { /* made below */ }
    const k = randomBytes(KEY_BYTES).toString("hex");
    mkdirSync(this.o.home, { recursive: true, mode: 0o700 });
    writeAtomic(path, k);
    return k;
  }

  private async know() {
    const seed = this.seed();
    if (seed !== this.me.seed) this.me = { ...this.me, seed, key: publicOf(seed) };
    // The name its person gave it, which the plugin keeps there.
    let given = "";
    try { given = readFileSync(join(dirname(this.o.relayState), "name"), "utf8").trim(); } catch { /* none given */ }
    this.me.name = given ? machineName(given) : this.o.name;
    const r = json(this.o.relayState);
    const relay = r && Number.isInteger(r.port) && typeof r.pin === "string" && PIN.test(r.pin)
      ? { port: r.port as number, pin: r.pin, members: Object.keys((r.machines as object | undefined) ?? {}), near: Array.isArray(r.near) ? (r.near as Relay["near"]).filter(n => typeof n?.key === "string" && HASH.test(n.key)) : [] } : undefined;
    this.me.relay = relay;
    const b = json(join(dirname(this.o.relayState), "blocked.json")) as unknown;
    this.blocked = Array.isArray(b) ? b.flatMap(x => typeof x?.key === "string" && HASH.test(x.key) && typeof x.machine === "string" ? [{ key: x.key as string, machine: machineName(x.machine) }] : []) : [];
    this.me.hosts = !!relay && await new Promise<boolean>(resolve => {
      const c = connect({ host: "127.0.0.1", port: relay.port, timeout: PROBE_MS }, () => { c.destroy(); resolve(true); });
      c.on("error", () => resolve(false)).on("timeout", () => { c.destroy(); resolve(false); });
    });
  }

  /** A member that does not host is found through its relay already, so it only listens. */
  private memberships(now: number) {
    let own: string | undefined;
    let pins: string[] = [];
    try {
      const dir = this.o.relays ?? join(folderOf(), "relays");
      pins = readdirSync(dir).filter(f => /^[\da-f]{32}\.json$/.test(f)).flatMap(f => {
        const m = json(join(dir, f));
        if (m && m.pin === this.me.relay?.pin && typeof m.member === "string") own = m.member;
        return m && m.left !== true && m.removed !== true && typeof m.key === "string" && typeof m.pin === "string" && typeof m.member === "string" ? [m.pin] : [];
      });
    } catch { /* none */ }
    const member = pins.find(p => !(this.me.hosts && p === this.me.relay?.pin));
    if (member && member !== this.me.member) this.me.memberAt = now;
    this.me.member = member;
    this.me.lone = !this.me.relay?.members.some(m => m !== own);
  }

  private given(now: number) {
    return (this.me.relay?.near ?? []).flatMap(n => n.state === "open" && now <= n.until && typeof n.na === "string" && HASH.test(n.na) && Number.isFinite(n.at)
      ? [{ key: n.key, na: n.na, at: n.at }] : []);
  }

  /** Signed now, with where it comes from: a copy kept and sent again later, or from elsewhere, is dropped. */
  private signed(p: Record<string, unknown>) {
    this.stamped = Math.max(Date.now(), this.stamped + 1);
    return announcement(this.me.seed, JSON.stringify({ ...p, t: this.stamped, from: this.o.addresses().slice(0, ADDRESSES_MAX) }));
  }
  private send(buf: Buffer, port: number, address: string) {
    const sock = this.sock;
    return new Promise<string | undefined>(resolve => sock ? sock.send(buf, port, address, e => resolve(e ? (e as NodeJS.ErrnoException).code ?? "error" : undefined)) : resolve("closed"));
  }
  /** Straight to the one machine, where it was heard. */
  private async steps(list: Step[]) {
    for (const { to, ...s } of list) {
      const h = this.heard.get(to);
      if (h) await this.send(this.signed({ sg: FORMAT, key: this.me.key, to, ...s }), h.port, h.address);
    }
  }

  private gone() { return JSON.stringify({ sg: FORMAT, key: this.me.key, gone: true }); }
  private packet(now: number) {
    // Joined: the others drop it now, not once it has been quiet for a while. Said for as long as they would keep it, as a packet may be
    // lost; without a name, so an older program does not take it for an announcement. In its own relay, which is only away, it is not gone.
    if (this.me.member) return now - this.me.memberAt < STALE_MS && this.me.member !== this.me.relay?.pin ? this.gone() : "";
    const r = this.me.hosts ? this.me.relay : undefined;
    const invite = r ? r.near.filter(n => n.state === "open" && now <= n.until && !this.held.has(n.key)).map(n => n.key).slice(0, INVITES_MAX) : [];
    return JSON.stringify({ sg: FORMAT, name: this.me.name, key: this.me.key, ...r && { host: { port: r.port, pin: r.pin, ...this.me.lone && { alone: true } } }, ...invite.length && { invite } });
  }

  private async announce(packet: string, now: number) {
    this.sent = packet;
    this.sentAt = now;
    const sock = this.sock;
    if (!sock) return;
    const interfaces = this.o.interfaces();
    for (const a of interfaces) if (!this.joined.has(a)) { try { sock.addMembership(GROUP, a); this.joined.add(a); } catch { /* gone again */ } }
    if (!packet) return;
    const targets = await this.o.targets().catch(() => []);
    const buf = this.signed(JSON.parse(packet) as Record<string, unknown>);
    const send = (port: number, address: string) => this.send(buf, port, address);
    const codes: (string | undefined)[] = [];
    // One interface at a time: the option holds for the sends that follow it.
    for (const a of interfaces) {
      try { sock.setMulticastInterface(a); } catch { continue; }
      const code = await send(this.o.port, GROUP);
      // An interface gone meanwhile fails for that reason alone.
      if (this.o.interfaces().includes(a)) codes.push(code);
    }
    this.refusal.look(codes);
    let tailnet = false;
    for (const t of targets) {
      const [, ip, port] = /^([\d.]+)(?::(\d+))?$/.exec(t) ?? [];
      if (ip && await send(port ? Number(port) : this.o.port, ip) === undefined) tailnet = true;
    }
    this.tailnet = tailnet;
  }

  private async hear(buf: Buffer, ip: string, now: number, port = this.o.port) {
    if (buf.length > PACKET_MAX || buf.length <= SIG_BYTES || !this.o.allow(ip)) return;
    // Its own limit first, so one sender's flood does not use up what the others may send.
    const times = (this.from.get(ip) ?? []).filter(t => now - t < FROM_MS);
    if (times.length >= FROM_MAX) return;
    if (!this.from.has(ip) && this.from.size >= NEAR_MAX * 4) this.from.clear();
    this.from.set(ip, [...times, now]);
    if (now - this.all.at >= SECOND) this.all = { at: now, count: 0 };
    if (++this.all.count > ALL_MAX) return;
    const text = buf.subarray(SIG_BYTES).toString("utf8");
    let p: Record<string, unknown>;
    try { p = JSON.parse(text) as Record<string, unknown>; } catch { return; }
    if (typeof p !== "object" || !p || p.sg !== FORMAT || typeof p.key !== "string" || !HASH.test(p.key) || p.key === this.me.key) return;
    if (!Number.isSafeInteger(p.t) || !Array.isArray(p.from) || p.from.length > ADDRESSES_MAX || !p.from.includes(ip)) return;
    const t = p.t as number;
    if (p.to !== undefined) return this.exchange(p, text, buf, t, now);
    if (p.gone === true) {
      if (t > (this.heard.get(p.key)?.t ?? t) && announced(p.key, text, buf.subarray(0, SIG_BYTES)) && this.heard.delete(p.key)) this.show(now);
      return;
    }
    if (typeof p.name !== "string" || p.name.length > NAME_RAW_MAX) return;
    const name = machineName(p.name);
    const h = p.host as { port?: unknown; pin?: unknown; alone?: unknown } | undefined;
    const host = h && Number.isInteger(h.port) && (h.port as number) > 0 && (h.port as number) <= MAX_PORT && typeof h.pin === "string" && PIN.test(h.pin) ? { port: h.port as number, pin: h.pin, ...h.alone === true && { alone: true as const } } : undefined;
    if (p.host !== undefined && !host) return;
    const invite = Array.isArray(p.invite) && p.invite.length <= INVITES_MAX && p.invite.every(x => typeof x === "string" && HASH.test(x)) ? p.invite as string[] : p.invite === undefined ? [] : undefined;
    if (!invite || !announced(p.key, text, buf.subarray(0, SIG_BYTES))) return;
    const was = this.heard.get(p.key);
    if (was && t <= was.t) return;
    const keep = was && was.address !== ip && now - was.spoke < ROUTE_MS;
    const address = keep ? was.address : ip;
    if (!was || was.address !== address) {
      const same = [...this.heard.values()].filter(x => x.address === address).sort((a, b) => a.at - b.at);
      if (same.length >= ADDRESS_MAX) this.heard.delete(same[0]!.key);
      else if (!was && this.heard.size >= NEAR_MAX) {
        const oldest = [...this.heard.values()].sort((a, b) => a.at - b.at)[0]!;
        if (now - oldest.at <= STALE_MS) return;
        this.heard.delete(oldest.key);
      }
    }
    if (!was) this.met = true;
    const since = invite.includes(this.me.key) ? was?.since ?? now : undefined;
    this.heard.set(p.key, { id: idOf(p.key), key: p.key, name, address, at: now, spoke: keep ? was.spoke : now, t, port: keep ? was.port : port,
      ...host && { host }, invite, ...since !== undefined && { since } });
    this.show(now);
  }

  /** A step of a short code, from a machine heard lately, for this one. */
  private async exchange(p: Record<string, unknown>, text: string, buf: Buffer, t: number, now: number) {
    const hex = (v: unknown) => v === undefined || (typeof v === "string" && HASH.test(v));
    if (p.to !== this.me.key || typeof p.c !== "string" || !HASH.test(p.c) || !hex(p.nb) || !hex(p.na) || (p.pin !== undefined && !(typeof p.pin === "string" && PIN.test(p.pin)))) return;
    const h = this.heard.get(p.key as string);
    if (!h || t <= h.t || !announced(h.key, text, buf.subarray(0, SIG_BYTES))) return;
    h.t = t;
    const s = { to: h.key, c: p.c, ...p.pin !== undefined && { pin: p.pin as string }, ...p.nb !== undefined && { nb: p.nb as string }, ...p.na !== undefined && { na: p.na as string } };
    // Answered only where its card would show: an invitation for this machine to this relay, from a machine not refused.
    if (s.pin !== undefined && (this.me.member || h.host?.pin !== s.pin || !h.invite.includes(this.me.key) || this.blocked.some(b => b.key === h.key))) return;
    const answer = this.codes.hear(h.key, s, this.me.key, now);
    // First shown, then sent: the other side has new digits once it has this.
    this.show(now);
    if (answer) await this.steps([answer]);
  }

  private show(now: number) {
    const heard = [...this.heard.values()].filter(h => now - h.at <= STALE_MS).sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
    const r = this.me.hosts ? this.me.relay : undefined;
    const host = heard.find(x => x.host?.pin === this.me.member)?.name;
    const note = this.note ?? (this.refusal.note && (this.tailnet || heard.some(h => kindOf(h.address) === "tailscale")) ? NOTES.tailscale : this.refusal.note);
    const view: LiveNearby | undefined = !this.sock ? (this.note ? { at: now, note: this.note, machines: [], invites: [], invited: [] } : undefined) : {
      at: now, ...note && { note },
      machines: heard.map(({ invite: _invite, spoke: _spoke, t: _t, port: _port, since: _since, ...m }) => m),
      // A machine this one refused invites no more until its person unblocks it.
      invites: this.me.member ? [] : heard.filter(h => h.host && h.invite.includes(this.me.key) && !this.blocked.some(b => b.key === h.key))
        .map(h => ({ id: h.id, key: h.key, name: h.name, address: h.address, port: h.host!.port, pin: h.host!.pin, ...this.codes.invitedCard(h.key, h.host!.pin, h.since ?? now, now), at: h.at })),
      invited: r ? r.near.map(n => {
        const state = (n.state === "open" && now > n.until ? "expired" : n.state) as LiveNearby["invited"][number]["state"];
        const card = state === "open" && n.na ? this.codes.inviterCard(this.me.key, r.pin, { key: n.key, na: n.na, at: n.at }, now, this.born) : undefined;
        return { id: idOf(n.key), key: n.key, machine: n.machine, state, until: n.until, ...card, ...n.as && { as: n.as } };
      }) : [],
      ...this.me.member && { member: { pin: this.me.member, ...host && { host } } },
      ...this.blocked.length && { blocked: this.blocked.map(b => ({ id: idOf(b.key), ...b })) },
    };
    // Each packet heard again moves its time; only a change of what it says is worth a write.
    const sign = JSON.stringify(view ?? null, (k, v: unknown) => k === "at" ? undefined : v);
    if (sign === this.shown) return;
    this.shown = sign;
    this.o.publish(view);
  }
}
