import type { EngineInterface } from "claude-code";
import { at, curlConfig, CURL, replyOf } from "./relay-net";

// Where the relay is: an address the person typed, a Tailscale machine, and this machine's own name.
export const PORT = 47621;
export const PROBE_MS = 1500;
export const PIN = /^[A-Za-z0-9+/]{43}=$/;
export const JOIN_HOW = "/contacts join <address> <code> <pin>";
export type Found = { name: string; address: string };
type Peer = { name: string; ip: string };

/** Only networks the owner controls: loopback, the LAN's private ranges and the tailnet. */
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

async function tailscale($: EngineInterface): Promise<Peer[] | undefined> {
  for (const bin of ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]) {
    const r = await $.process.run([bin, "status", "--json"], { timeoutMs: 5000 }).catch(() => undefined);
    if (!r || r.exitCode !== 0) continue;
    let st: { BackendState?: string; Peer?: Record<string, { HostName?: string; DNSName?: string; TailscaleIPs?: string[]; Online?: boolean }> };
    try { st = JSON.parse(r.stdout); } catch { return undefined; }
    // Stopped, the list is the last one Tailscale had: its "Online" vouches for nobody at those addresses now.
    if (st.BackendState !== "Running") return undefined;
    const peers = st.Peer ?? {};
    return Object.values(peers).flatMap(p => {
      const ip = p.TailscaleIPs?.find(a => a.includes("."));
      const name = (p.DNSName?.split(".")[0] || p.HostName || "").toLowerCase();
      return p.Online && ip && name ? [{ name, ip }] : [];
    });
  }
  return undefined;
}

/** The pin a relay gives of itself: only for an online machine of this tailnet, which Tailscale has already checked. */
export async function tailnetPin($: EngineInterface, base: string) {
  const host = at(base).replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
  return (await tailscale($))?.some(p => p.ip === host) ? helloPin($, base) : undefined;
}
async function helloPin($: EngineInterface, base: string) {
  const r = await $.process.run(CURL, { stdin: curlConfig(base, undefined, "", "/hello", {}, PROBE_MS), timeoutMs: PROBE_MS + 2000 })
    .then(out => replyOf(out.exitCode, out.stdout), () => undefined).catch(() => undefined);
  const got = r?.body as { relay?: string; pin?: string } | undefined;
  return got?.relay === "shipgang-contacts" && typeof got.pin === "string" && PIN.test(got.pin) ? got.pin : undefined;
}

/** The relays of this tailnet, or why there are none. */
export async function findRelays($: EngineInterface): Promise<Found[] | string> {
  const peers = await tailscale($);
  if (peers === undefined) return "Tailscale is not running here, so nothing to look through.";
  const found = (await Promise.all(peers.map(async p => await helloPin($, "https://" + p.ip + ":" + PORT) ? p : undefined))).filter(p => !!p);
  if (!found.length) return "No machine of this tailnet answers as a contacts relay on port " + PORT + ".";
  return found.map(p => ({ name: p.name, address: p.ip + ":" + PORT }));
}

export async function find($: EngineInterface) {
  const found = await findRelays($);
  if (typeof found === "string") return found + " Paste the line the relay printed: " + JOIN_HOW;
  return "Relays on this tailnet:\n" + found.map(p => "  " + p.name + "  " + p.address + "   /contacts join " + p.name + " <code>").join("\n")
    + "\nThe code is the one the relay machine shows.";
}

/** An address the person typed, as an https base, only on a private network: an IP, or a Tailscale machine's name. */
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

export async function machineName($: EngineInterface) {
  const r = await $.process.run(["hostname", "-s"], { timeoutMs: 3000 }).catch(() => undefined);
  const name = r?.exitCode === 0 ? r.stdout.trim() : "";
  return name.normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/g, "d").toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 32) || "machine";
}
