// The HTTPS binding as a client: one POST /v1 per request, to a relay whose key is pinned.
import { createHash } from "node:crypto";
import { BlockList } from "node:net";
import { connect } from "node:tls";
import { setTimeout as sleep } from "node:timers/promises";
import { parseInvite } from "./invite.ts";
import { ANSWER_BYTES, isRecord, newKey, NoAnswer, oneLine, RELAY_HOLD_MS, ShipGangError, VERSION } from "./protocol.ts";
import type { CallOptions } from "./routes.ts";

export interface RelayTarget {
  host: string;
  port: number;
  // Base64 SHA-256 of the relay's SubjectPublicKeyInfo, from the join line or file.
  pin: string;
  key?: string;
}
/** path: another route than /v1, as this machine's relay offers its owner under /admin. */
interface RelayCallOptions extends CallOptions { path?: string }

const CALL_MS = 5_000;
// An address the relay is not at now costs this much before the next is tried, not a whole hold.
const CONNECT_MS = 4_000;
// Past a hold plus this, the network is gone: a silent drop is only seen by our own deadline.
const HOLD_SLACK_MS = 10_000;
// Room for the status line and headers, which do not count toward ANSWER_BYTES.
const MAX_HEAD = 16_384;

const pinOf = (spki: Uint8Array) => createHash("sha256").update(spki).digest("base64");

// The answer to one POST, read whole: to an HTTP/1.0 request the relay sends the body as it is and closes.
function parseAnswer(raw: Buffer): { status: number; body: Record<string, unknown> } | undefined {
  const end = raw.indexOf("\r\n\r\n");
  if (end < 0) return undefined;
  const status = /^HTTP\/1\.[01] (\d{3})(?: |$)/.exec(raw.subarray(0, end).toString("latin1").split("\r\n")[0] ?? "")?.[1];
  if (!status) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw.subarray(end + 4).toString("utf8"));
    return isRecord(parsed) ? { status: Number(status), body: parsed } : undefined;
  } catch {
    return undefined;
  }
}
const OK = 200;

/** The relay's answer, a result or an error body. Throws NoAnswer when none came, and on another route than /v1
 * ShipGangError with the relay's own words when it refused. */
export function relayCall(target: RelayTarget, body: { op?: string; holdMs?: number; after?: number; [field: string]: unknown }, options: RelayCallOptions = {}): Promise<Record<string, unknown>> {
  const path = options.path ?? "/v1";
  const held = body.op === "receive" || (body.op === "status" && body.after !== undefined);
  const timeoutMs = options.timeoutMs ?? (held ? (body.holdMs ?? RELAY_HOLD_MS) + HOLD_SLACK_MS : CALL_MS);
  const host = target.host.includes(":") ? "[" + target.host + "]" : target.host;
  // Built once the pin is checked, right before the write, so a field such as age is read then.
  const request = () => {
    const payload = JSON.stringify(body);
    return "POST " + path + " HTTP/1.0\r\nhost: " + host + ":" + target.port + "\r\ncontent-type: application/json\r\n"
      + "content-length: " + Buffer.byteLength(payload) + "\r\n"
      + ("key" in target && target.key ? "authorization: Bearer " + target.key + "\r\n" : "") + "\r\n" + payload;
  };
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new NoAnswer("no", "stopped"));
      return;
    }
    // Our own socket on both runtimes: Bun's node:https takes no hook to check the key before the request goes out.
    // A new one per call and no session kept, so a reused socket never turns "not sent" into "unknown".
    const socket = connect({ host: target.host, port: target.port, rejectUnauthorized: false });
    const chunks: Buffer[] = [];
    let size = 0;
    let head = -1;
    let written = false;
    let settled = false;
    const finish = (error: ShipGangError | undefined, value?: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(connecting);
      options.signal?.removeEventListener("abort", stop);
      socket.destroy();
      if (error || !value) reject(error ?? new NoAnswer("unknown", "down"));
      else resolve(value);
    };
    const stop = () => finish(new NoAnswer(written ? "unknown" : "no", "stopped"));
    const timer = setTimeout(stop, timeoutMs);
    const connecting = setTimeout(() => { if (!written) finish(new NoAnswer("no", "down")); }, Math.min(CONNECT_MS, timeoutMs));
    options.signal?.addEventListener("abort", stop, { once: true });
    socket.once("secureConnect", () => {
      const cert = socket.getPeerX509Certificate();
      if (!cert || pinOf(cert.publicKey.export({ type: "spki", format: "der" })) !== target.pin) {
        finish(new NoAnswer("no", "other"));
        return;
      }
      written = true;
      socket.write(request());
    });
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (head < 0) {
        const end = Buffer.concat(chunks).indexOf("\r\n\r\n");
        if (end >= 0) head = end + 4;
      }
      if (head < 0 ? size > MAX_HEAD : size - head > ANSWER_BYTES) finish(new NoAnswer("unknown", "down"));
    });
    const ended = () => {
      if (!written) {
        finish(new NoAnswer("no", "down"));
        return;
      }
      const answer = parseAnswer(Buffer.concat(chunks));
      // Anything but the relay's own JSON with status 200 is no answer on /v1, so a proxy's page is never read as one.
      if (!answer || (answer.status !== OK && path === "/v1")) finish(new NoAnswer("unknown", "down"));
      else if (answer.status !== OK) finish(new ShipGangError("denied", typeof answer.body.say === "string" ? oneLine(answer.body.say) : "Refused: " + answer.status));
      else finish(undefined, answer.body);
    };
    socket.once("end", ended);
    socket.once("close", ended);
    socket.once("error", () => finish(new NoAnswer(written ? "unknown" : "no", "down")));
  });
}

/** name: the relay machine's, when an invite gave it. */
export interface JoinLine { host: string; port: number; pin: string; code: string; name?: string }
export interface JoinFile { host: string; port: number; pin: string; cluster: string }

const ranges = (cidrs: string[]) => {
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [net, bits] = cidr.split("/");
    list.addSubnet(net!, Number(bits), net!.includes(":") ? "ipv6" : "ipv4");
  }
  return list;
};
const LOOPBACK = new BlockList();
LOOPBACK.addAddress("127.0.0.1");
LOOPBACK.addAddress("::1", "ipv6");
const TAILNET = ranges(["100.64.0.0/10", "fd7a:115c:a1e0::/48"]);
const LAN = ranges(["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"]);
// A leading zero reads as octal to some URL parsers: 010.0.0.5 would be 8.0.0.5.
const V4 = /^(?:(?:0|[1-9]\d{0,2})\.){3}(?:0|[1-9]\d{0,2})$/;

/** Only networks the owner controls: loopback, the LAN's private ranges and the tailnet. */
export function kindOf(ip: string): "this machine" | "tailscale" | "LAN" | undefined {
  const family = V4.test(ip) ? "ipv4" : ip.includes(":") ? "ipv6" : undefined;
  if (!family) return undefined;
  try {
    if (LOOPBACK.check(ip, family)) return "this machine";
    if (TAILNET.check(ip, family)) return "tailscale";
    return LAN.check(ip, family) ? "LAN" : undefined;
  } catch { return undefined; }
}

const ADDRESS = /^(?:\[([\da-f:.]+)\]|((?:\d{1,3}\.){3}\d{1,3})):(\d{1,5})$/i;
const PIN = /^[A-Za-z\d+/]{43}=$/;
const CODE = /^[2-9A-HJ-NP-Z]{10}$/;
const CLUSTER = /^[\w-]{32,200}$/;
const MAX_PORT = 65_535;
const invalid = (what: string) => new ShipGangError("invalid", what);

function where(address: string, pin: string) {
  const m = ADDRESS.exec(address);
  const port = Number(m?.[3]);
  if (!m || !port || port > MAX_PORT) throw invalid("the address must be host:port");
  const host = m[1] ?? m[2]!;
  if (!kindOf(host)) throw invalid("the host must be an address of a private network or a tailnet, without leading zeros");
  if (!PIN.test(pin)) throw invalid("the pin must be 44 characters of base64");
  return { host, port, pin };
}

/** "<host>:<port> <code> <pin>", with or without "/shipgang join " in front. */
export function parseJoinLine(text: string): JoinLine {
  const parts = text.trim().replace(/^\/shipgang\s+join\s+/, "").split(/\s+/);  // Fields after the third are for later versions.
  if (parts.length < 3) throw invalid("a join line is: host:port code pin");
  const code = parts[1]!.toUpperCase().replace(/[^A-Z\d]/g, "");
  if (!CODE.test(code)) throw invalid("the code must be 10 letters and digits, as XXXXX-XXXXX");
  return { ...where(parts[0]!, parts[2]!), code };
}

/** The join file: "<host>:<port> <cluster> <pin>". */
export function parseJoinFile(text: string): JoinFile {
  const parts = text.trim().split(/\s+/);
  if (parts.length < 3 || !CLUSTER.test(parts[1]!)) throw invalid("a join file is: host:port cluster pin");
  return { ...where(parts[0]!, parts[2]!), cluster: parts[1]! };
}

/** An invite's addresses side by side, the pin checked at each before anything is sent: the first the relay answers at. */
export async function reachInvite(text: string): Promise<JoinLine> {
  const i = parseInvite(text.trim().replace(/^\/shipgang\s+join\s+/, ""));
  const tries = i.addresses.map(async ip => {
    const at = where(hostPortOf(ip, i.port), i.pin);
    await relayCall(at, { v: VERSION, op: "hello" });
    return at;
  });
  try {
    return { ...await Promise.any(tries), code: i.code, name: i.host };
  } catch (e) {
    const others = e instanceof AggregateError && e.errors.some(x => x instanceof NoAnswer && x.why === "other");
    throw new ShipGangError("unavailable", (others ? "another machine answers where " + i.host + " should be, with a key that is not its relay's, and nothing was sent to it; " : "")
      + "this machine is not on the same network as " + i.host + ": put both on the same Wi-Fi, or turn on Tailscale on both");
  }
}
const hostPortOf = (ip: string, port: number) => (ip.includes(":") ? "[" + ip + "]" : ip) + ":" + port;
const ASK_AGAIN_MS = 3_000;
// As long as the relay keeps an ask open.
const ASK_MS = 600_000;

const answer = (r: Record<string, unknown>) => {
  if (isRecord(r.error)) throw new ShipGangError(oneLine(String(r.error.reason), 64), oneLine(String(r.error.message)));
  return r;
};

/** Makes the member's key and joins with it. The same key again is the same member, so a lost answer is safe to repeat.
 * routes: the relay's addresses as it tells them, when it does. */
/** waiting: told once, with the six digits both screens show, when the person there wants to accept each machine first. */
export async function joinRelay(join: JoinLine | JoinFile, machine: string, key = newKey(), waiting?: (code: string) => void,
  until = Date.now() + ASK_MS): Promise<{ key: string; member: string; routes?: unknown }> {
  const how = "code" in join ? { code: join.code } : { cluster: join.cluster };
  const r = answer(await relayCall(join, { v: VERSION, op: "join", ...how, key, machine }));
  if (typeof r.pending !== "string") return { key, member: String(r.member), ...r.routes !== undefined && { routes: r.routes } };
  waiting?.(typeof r.code === "string" ? oneLine(r.code, 16) : "");
  if (Date.now() > until) throw new ShipGangError("unavailable", "the person at the relay machine did not accept this machine in time; join again");
  await sleep(ASK_AGAIN_MS);
  return joinRelay(join, machine, key, undefined, until);
}

/** One address a relay tells, host:port, as a target's host and port; undefined for one outside the owner's networks. */
export function routeOf(route: unknown): { host: string; port: number } | undefined {
  const m = typeof route === "string" ? ADDRESS.exec(route) : null;
  const port = Number(m?.[3]);
  if (!m || !port || port > MAX_PORT) return undefined;
  const host = (m[1] ?? m[2]!).toLowerCase();
  return kindOf(host) ? { host, port } : undefined;
}
