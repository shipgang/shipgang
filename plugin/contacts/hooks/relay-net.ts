import type { EngineInterface } from "claude-code";

// Use curl because the host HTTP API cannot pin a key or accept a CA.
export const HELLO = { v: 1, op: "hello" };
const HTTP_MS = 5000;
// Leave time for the relay's 25-second hold.
export const HOLD_MS = 25_000;
const ASK_MS = 35_000;
/** A relay's answer: a result, or an error with a reason. */
export type Answer = Record<string, unknown> & { error?: { reason?: string; message?: string } };
export type To = { base: string; pin: string };
export type Failure = "other" | "curl" | "unpinned" | "down";
export type Reply = { status: number; body?: unknown };
/** address and group are this terminal's own at the relay, from its last receive; held are its claims, by message id. */
export type Relay = { terminal: string; removed: boolean; refused?: boolean; busy?: string; stop?: () => void; wake?: () => void;
  under?: string; atRelay?: { done: Promise<void>; resolve: () => void };
  ask?: AsyncGenerator<unknown, unknown>; asked?: Promise<unknown>; unlisted?: string; child?: { stop: () => void; ready: Promise<boolean> }; hostSaid?: string;
  hostWait?: { ms: number; until: number }; address?: string; group?: string; held: Map<string, { claim: string; kind: string; shown?: true }>; waits?: boolean;
  listed: Map<string, { name: string; note?: string }> };

// A held ask still routes to the old session ID or title.
export function kick(relay: Relay) {
  relay.wake?.();
  void relay.ask?.return(undefined).catch(() => undefined);
}

/** After kick, before a close: a receive the relay reads after the close would make the terminal open again, for a day. */
export function asked($: EngineInterface, relay: Relay, ms: number) {
  return Promise.race([relay.asked, $.clock.sleep(ms)]);
}

import type { Joined } from "./membership";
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
    "proto = \"=https\"", "noproxy = \"*\"", "silent", "max-time = " + timeoutMs / 1000,
    "header = \"content-type: application/json\"",
    ...(key ? ["header = " + quoted("authorization: Bearer " + key)] : []),
    "data-raw = " + quoted(JSON.stringify(body)),
    "write-out = \"\\n%{http_code}\"",
  ].join("\n") + "\n";
}
export const CURL = ["curl", "-q", "-K", "-"];
export function replyOf(code: number | null | undefined, stdout: string): Reply {
  // 90: the relay's key is not the pinned one. 7 and 35: no connection or no TLS there, before any request.
  if (code !== 0) throw failed(code === 90 ? "other" : code === 127 ? "curl" : "down", code === 7 || code === 35);
  const cut = stdout.lastIndexOf("\n");
  let parsed: unknown;
  // Non-JSON counts as "down"; another server’s 200 must not be read as saved.
  try { parsed = cut > 0 ? JSON.parse(stdout.slice(0, cut)) : undefined; } catch { throw failed("down"); }
  return { status: Number(stdout.slice(cut + 1)), body: parsed };
}
const missing = (error: unknown) => failed(/ENOENT|not found/i.test(String((error as Error)?.message)) ? "curl" : "down");

// Some curl builds warn but ignore pins. A deliberately wrong pin must fail before any secret is sent.
let pinning: Promise<void> | undefined;
const WRONG = "A".repeat(43) + "=";
function pins($: EngineInterface, to: To) {
  pinning ??= probe($, to).catch((error: unknown) => { pinning = undefined; throw error; });
  return pinning;
}
async function probe($: EngineInterface, to: To) {
  const wrong = to.pin === WRONG ? "B".repeat(43) + "=" : WRONG;
  const r = await $.process.run(CURL, { stdin: curlConfig(to.base, wrong, "", "/v1", HELLO, HTTP_MS), timeoutMs: HTTP_MS + 2000 })
    .catch((error: unknown) => { throw missing(error); });
  if (r.exitCode === 90) return;
  if (r.exitCode === 0) throw failed("unpinned");
  replyOf(r.exitCode, r.stdout);
}

export const said = (a: Answer | undefined) => a?.error?.message;
export const reasonOf = (a: Answer | undefined) => a?.error?.reason;

/** One request of the protocol. Throws only when no answer came; an error body is an answer. */
export async function v1($: EngineInterface, to: To, key: string, body: object, timeoutMs = HTTP_MS): Promise<Answer> {
  const r = await post($, to, key, "/v1", { v: 1, ...body }, timeoutMs);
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

export async function ask($: EngineInterface, j: Joined, body: object, relay: Relay, isWanted: () => boolean): Promise<Answer | undefined> {
  let out = "";
  let stream;
  await pins($, j);
  // Pin validation can race with Leave or a change to not shared.
  if (!isWanted()) return undefined;
  try {
    stream = $.process.spawn({ argv: CURL, input: curlConfig(j.base, j.pin, j.key, "/v1", { v: 1, ...body }, ASK_MS) });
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
