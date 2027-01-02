import type { EngineInterface } from "claude-code";
import { privateIp } from "./address";
import { homeOf } from "./membership";
import { at, curlConfig, CURL, HELLO, replyOf } from "./relay-net";

export { privateIp } from "./address";

export const PORT = 47621;
export const PROBE_MS = 1500;
export const PIN = /^[A-Za-z0-9+/]{43}=$/;
export const JOIN_HOW = "/shipgang join <address> <code> <pin>";
/** mine: on this machine's own Tailscale login, so one press may join it; another owner's is joined by its line. */
export type Found = { name: string; address: string; pin: string; owner?: string; mine?: true };
/** owner: the Tailscale login the peer belongs to, as Tailscale itself says. */
export type Peer = { name: string; ip: string; owner?: string; mine?: true };


export async function tailscale($: EngineInterface): Promise<Peer[] | undefined> {
  for (const bin of ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]) {
    const r = await $.process.run([bin, "status", "--json"], { timeoutMs: 5000 }).catch(() => undefined);
    if (!r || r.exitCode !== 0) continue;
    let st: { BackendState?: string; User?: Record<string, { LoginName?: string }>; Self?: { UserID?: number; Tags?: string[] };
      Peer?: Record<string, { HostName?: string; DNSName?: string; TailscaleIPs?: string[]; Online?: boolean; UserID?: number; Tags?: string[] }> };
    try { st = JSON.parse(r.stdout); } catch { return undefined; }
    // Tailscale can report cached online peers even while its backend is stopped.
    if (st.BackendState !== "Running") return undefined;
    const peers = st.Peer ?? {};
    // A tagged device belongs to no person, so it is nobody's own.
    const self = st.Self?.Tags?.length ? undefined : st.Self?.UserID;
    return Object.values(peers).flatMap(p => {
      const ip = p.TailscaleIPs?.find(a => a.includes("."));
      const name = (p.DNSName?.split(".")[0] || p.HostName || "").toLowerCase();
      const owner = p.UserID === undefined ? undefined : st.User?.[String(p.UserID)]?.LoginName;
      const mine = self !== undefined && !p.Tags?.length && p.UserID === self;
      return p.Online && ip && name ? [{ name, ip, ...(owner && { owner }), ...(mine && { mine: true as const }) }] : [];
    });
  }
  return undefined;
}

// Trust a self-reported pin only for a peer of this machine's own login: on a shared tailnet anyone can answer as a relay.
export async function tailnetPin($: EngineInterface, base: string) {
  const host = at(base).replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
  return (await tailscale($))?.some(p => p.ip === host && p.mine) ? helloPin($, base) : undefined;
}
async function helloPin($: EngineInterface, base: string) {
  const r = await $.process.run(CURL, { stdin: curlConfig(base, undefined, "", "/v1", HELLO, PROBE_MS), timeoutMs: PROBE_MS + 2000 })
    .then(out => replyOf(out.exitCode, out.stdout), () => undefined).catch(() => undefined);
  const got = r?.body as { name?: string; pin?: string } | undefined;
  return got?.name === "ShipGang relay" && typeof got.pin === "string" && PIN.test(got.pin) ? got.pin : undefined;
}

export async function findRelays($: EngineInterface): Promise<Found[] | string> {
  const peers = await tailscale($);
  if (peers === undefined) return "Tailscale is not running here, so nothing to look through.";
  const found = (await Promise.all(peers.map(async p => { const pin = await helloPin($, "https://" + p.ip + ":" + PORT); return pin ? { ...p, pin } : undefined; }))).filter(p => !!p);
  if (!found.length) return "No machine of this tailnet answers as a relay on port " + PORT + ".";
  return found.map(p => ({ name: p.name, address: p.ip + ":" + PORT, pin: p.pin, ...(p.owner && { owner: p.owner }), ...(p.mine && { mine: p.mine }) }));
}

export async function find($: EngineInterface) {
  const found = await findRelays($);
  if (typeof found === "string") return found + " Paste the line the relay printed: " + JOIN_HOW;
  return "Relays on this tailnet:\n" + found.map(p => "  " + p.name + "  " + p.address
    + (p.mine ? "   /shipgang join " + p.name + " <code>" : "   " + (p.owner ?? "another owner") + "'s: paste the line its machine shows")).join("\n")
    + "\nThe code is the one the relay machine shows.";
}

export async function baseOf($: EngineInterface, typed: string) {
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
  return "https://" + (host.includes(":") ? "[" + host + "]" : host) + ":" + port;
}

// A file, not the store: the server that announces this machine nearby reads it too.
const GIVEN = "/.shipgang-machines/name";
// As the relay writes a name, so one given while alone is the one it joins under.
const plain = (name: string) => name.normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/g, "d").toLowerCase()
  .replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "machine";

/** The name a person gave this machine: it outlives the relay it was given on. */
export async function givenName($: EngineInterface) {
  const home = await homeOf($);
  const given = home ? (await $.fs.read(home + GIVEN).catch(() => "")).trim() : "";
  return given ? plain(given) : undefined;
}
/** The name as kept; undefined when it could not be. */
export async function giveName($: EngineInterface, name: string) {
  const home = await homeOf($);
  const given = plain(name);
  return home && await $.fs.write(home + GIVEN, given + "\n").then(() => true, () => false) ? given : undefined;
}

export async function machineName($: EngineInterface) {
  const given = await givenName($);
  if (given) return given;
  const root = $.plugin.root;
  const r = await $.process.run(["node", root + "/dist/channel.mjs", "machine-name"], { cwd: root, timeoutMs: 3000 }).catch(() => undefined);
  return plain(r?.exitCode === 0 ? r.stdout.trim() : "");
}
