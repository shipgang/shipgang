import type { EngineInterface } from "claude-code";
import { remember, type Ask, type Joined } from "./membership";

// Use curl because the host HTTP API cannot pin a key or accept a CA.
export const HELLO = { v: 1, op: "hello" };
const HTTP_MS = 5000;
// An address the relay is not at now costs this much before the next is tried, not a whole hold.
const CONNECT_MS = 4000;
// Leave time for the relay's 25-second hold.
export const HOLD_MS = 25_000;
const ASK_MS = 35_000;
/** A relay's answer: a result, or an error with a reason. */
export type Answer = Record<string, unknown> & { error?: { reason?: string; message?: string } };
/** routes: the relay's other addresses, tried in order when nothing reached it at base. */
export type To = { base: string; pin: string; routes?: string[] };
export type Failure = "other" | "curl" | "unpinned" | "down";
export type Reply = { status: number; body?: unknown };
/** address and group are this terminal's own at the relay, from its last receive; held are its claims, by message id. */
export type Relay = { terminal: string; removed: boolean; refused?: boolean; busy?: string; stop?: () => void; wake?: () => void;
  under?: string; atRelay?: { done: Promise<void>; resolve: () => void };
  ask?: AsyncGenerator<unknown, unknown>; asked?: Promise<unknown>; unlisted?: string; child?: { stop: () => void; ready: Promise<boolean> }; hostSaid?: string;
  hostWait?: { ms: number; until: number }; address?: string; routesAt?: number; group?: string; held: Map<string, { claim: string; kind: string; shown?: true }>; waits?: boolean;
  listed: Map<string, { name: string; note?: string }>;
  /** This machine's open ask as last read, which the page draws from. */
  knocking?: Ask & Asked; knockSaid?: string };
/** An open ask: the relay and the key it was made with, to take it back. */
export type Asked = { base: string; pin: string; key: string };

// A held ask still routes to the old session ID or title.
export function kick(relay: Relay) {
  relay.wake?.();
  void relay.ask?.return(undefined).catch(() => undefined);
}

/** After kick, before a close: a receive the relay reads after the close would make the terminal open again, for a day. */
export function asked($: EngineInterface, relay: Relay, ms: number) {
  return Promise.race([relay.asked, $.clock.sleep(ms)]);
}

export { joined, type Joined } from "./membership";
export const NO_CURL = "This machine has no curl, which ShipGang uses to reach the relay. Install curl, then open the terminal again.";
export const UNPINNED = "This machine's curl does not check the relay's key (it ignores --pinnedpubkey), so nothing is sent with it. Install a curl that supports --pinnedpubkey, then open the terminal again.";
export const denied = (why: Failure, base: string) => why === "curl" ? NO_CURL : why === "unpinned" ? UNPINNED : OTHER(at(base));
export const OTHER = (at: string) => "Another machine answers at " + at + ", with a key that is not the relay's. Nothing was sent to it.";
export const at = (base: string) => base.replace(/^https?:\/\//, "");
const failed = (why: Failure, unsent = false) => Object.assign(new Error(why), { why, unsent });
export const failure = (error: unknown): Failure => (error as { why?: Failure } | undefined)?.why ?? "down";
export const unsent = (error: unknown) => (error as { unsent?: boolean } | undefined)?.unsent === true;

// A line break would start a curl option of the relay's choosing, such as output to a file.
function quoted(s: string) {
  if (/[\r\n\0]/.test(s)) throw failed("down");
  return "\"" + s.replace(/\\/g, "\\\\").replace(/"/g, "\\\"") + "\"";
}
/** curl's config, given on stdin: the key and the body never show in the process list. */
export function curlConfig(base: string, pin: string | undefined, key: string, path: string, body: object, timeoutMs: number) {
  return [
    "url = " + quoted(base + path),
    // The certificate is the relay's own, so no CA can vouch for it: the pin checks its key, before anything is sent.
    "insecure",
    ...(pin ? ["pinnedpubkey = " + quoted("sha256//" + pin)] : []),
    "proto = \"=https\"", "noproxy = \"*\"", "silent", "max-time = " + timeoutMs / 1000, "connect-timeout = " + CONNECT_MS / 1000,
    "header = \"content-type: application/json\"",
    ...(key ? ["header = " + quoted("authorization: Bearer " + key)] : []),
    "data-raw = " + quoted(JSON.stringify(body)),
    // With the time TLS took: none means the request was never written.
    "write-out = \"\\n%{http_code} %{time_appconnect}\"",
  ].join("\n") + "\n";
}
export const CURL = ["curl", "-q", "-K", "-"];
export function replyOf(code: number | null | undefined, stdout: string): Reply {
  const cut = stdout.lastIndexOf("\n");
  const [status = "", tls] = stdout.slice(cut + 1).split(" ");
  // 90: the relay's key is not the pinned one. 7 and 35: no connection or no TLS there. 28 before TLS: no time to connect.
  // Each is before any request.
  if (code !== 0) throw failed(code === 90 ? "other" : code === 127 ? "curl" : "down", code === 7 || code === 35 || code === 90 || (code === 28 && Number(tls) === 0));
  let parsed: unknown;
  // Non-JSON counts as "down"; another server’s 200 must not be read as saved.
  try { parsed = cut > 0 ? JSON.parse(stdout.slice(0, cut)) : undefined; } catch { throw failed("down"); }
  return { status: Number(status), body: parsed };
}
const missing = (error: unknown) => failed(/ENOENT|not found/i.test(String((error as Error)?.message)) ? "curl" : "down");

// Some curl builds warn but ignore pins. A deliberately wrong pin must fail before any secret is sent.
// Only a proof is kept: an address that does not answer proves nothing, and another address may be tried at the same time.
let pinned = false;
const WRONG = "A".repeat(43) + "=";
async function pins($: EngineInterface, to: To) {
  if (pinned) return;
  await probe($, to);
  pinned = true;
}
async function probe($: EngineInterface, to: To) {
  const wrong = to.pin === WRONG ? "B".repeat(43) + "=" : WRONG;
  const r = await $.process.run(CURL, { stdin: curlConfig(to.base, wrong, "", "/v1", HELLO, HTTP_MS), timeoutMs: HTTP_MS + 2000 })
    .catch((error: unknown) => { throw missing(error); });
  if (r.exitCode === 90) return;
  if (r.exitCode === 0) throw failed("unpinned");
  replyOf(r.exitCode, r.stdout);
}

// Any machine can answer as a relay: its words go on one line of the board and in a toast.
const SAID_MAX = 200;
export const said = (a: Answer | undefined) => typeof a?.error?.message === "string"
  ? a.error.message.replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]+/gu, " ").slice(0, SAID_MAX) : undefined;
export const reasonOf = (a: Answer | undefined) => a?.error?.reason;

/** Nothing reached the relay at the address that worked last: its other ones, in order, each with the pin checked first. One
 * that TLS reached comes first from then on, also for the other terminals. The same request again is safe at the same relay. */
async function across<T>($: EngineInterface, to: To, call: (at: To) => Promise<T>): Promise<T> {
  try { return await call(to); } catch (error) {
    const others = (to.routes ?? []).filter(r => r !== to.base);
    if (!unsent(error) || !others.length) throw error;
    for (const base of others) {
      try {
        const out = await call({ ...to, base });
        await moved($, to, base);
        return out;
      } catch (e) {
        if (unsent(e)) continue;
        await moved($, to, base);
        throw e;
      }
    }
    throw error;
  }
}
async function moved($: EngineInterface, to: To, base: string) {
  Object.assign(to, { base, routes: [base, ...(to.routes ?? []).filter(r => r !== base)] });
  await remember($, { base, pin: to.pin }).catch(() => undefined);
}

/** One request of the protocol. Throws only when no answer came; an error body is an answer. */
export async function v1($: EngineInterface, to: To, key: string, body: object, timeoutMs = HTTP_MS): Promise<Answer> {
  const r = await across($, to, at => post($, at, key, "/v1", { v: 1, ...body }, timeoutMs));
  if (r.status !== 200 || !r.body || typeof r.body !== "object" || Array.isArray(r.body)) throw failed("down");
  return r.body as Answer;
}

// No pin is allowed only for hello on the authenticated tailnet; it sends no secret.
export async function post($: EngineInterface, to: To, key: string, path: string, body: object, timeoutMs = HTTP_MS): Promise<Reply> {
  if (to.pin) await pins($, to);
  const r = await $.process.run(CURL, { stdin: curlConfig(to.base, to.pin, key, path, body, timeoutMs), timeoutMs: timeoutMs + 2000 })
    .catch((error: unknown) => { throw missing(error); });
  return replyOf(r.exitCode, r.stdout);
}

export function ask($: EngineInterface, j: Joined, body: object, relay: Relay, isWanted: () => boolean): Promise<Answer | undefined> {
  return across($, j, at => askAt($, at, j.key, body, relay, isWanted));
}
async function askAt($: EngineInterface, to: To, key: string, body: object, relay: Relay, isWanted: () => boolean): Promise<Answer | undefined> {
  let out = "";
  let stream;
  await pins($, to);
  // Pin validation can race with Leave or a change to not shared.
  if (!isWanted()) return undefined;
  try {
    stream = $.process.spawn({ argv: CURL, input: curlConfig(to.base, to.pin, key, "/v1", { v: 1, ...body }, ASK_MS) });
    relay.ask = stream;
    relay.asked = stream.result.catch(() => undefined);
    for await (const chunk of stream) if (chunk.stream === "stdout") out += chunk.text;
  } catch (error) {
    throw missing(error);
  } finally {
    if (relay.ask === stream) relay.ask = undefined;
  }
  const r = replyOf((await stream.result).code, out);
  if (r.status !== 200 || !r.body || typeof r.body !== "object" || Array.isArray(r.body)) throw failed("down");
  return r.body as Answer;
}
