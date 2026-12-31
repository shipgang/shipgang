import type { EngineInterface } from "claude-code";

// How this machine reaches its relay: curl, because $.http.fetch can neither pin a key nor take a CA.
export const JOINED = "relay";
const HTTP_MS = 5000;
// The relay holds an ask up to 25 s; past that the network is gone.
const ASK_MS = 35_000;
/** `file`: joined with the join file, which may move it to another address; a join by hand is never changed by it.
 * `pin`: the sha256 of the relay's key, which every call checks before anything is sent. */
export type Joined = { base: string; key: string; machine: string; pin: string; file?: true };
export type To = { base: string; pin: string };
/** Why no answer came. `other`: another key answers at that address, so nothing went out. */
/** `unpinned`: this machine's curl lets a key through that the pin does not match, so it sends nothing. */
export type Failure = "other" | "curl" | "unpinned" | "down";
export type Reply = { status: number; body?: unknown };
/** `terminal` lasts as long as this process, so a contact id still reaches it after a /clear. */
/** `refused`: the relay turned down this session's join with the file, so it does not ask again every few seconds.
 * `wake` ends the wait of the loop, `ask` is the curl that waits for the relay.
 * `unlisted`: why the last list had none of the relay's terminals.
 * `child`: the relay this session runs for a machine that hosts; `ready` is false when it ended before it listened.
 * `hostSaid`: why the last one it started ended. `hostWait`: after starts that could not run, how long the last pause is and
 * when it ends. */
export type Relay = { terminal: string; removed: boolean; refused?: boolean; stop?: () => void; wake?: () => void;
  ask?: AsyncGenerator<unknown, unknown>; unlisted?: string; child?: { stop: () => void; ready: Promise<boolean> }; hostSaid?: string;
  hostWait?: { ms: number; until: number } };

/** Ends the wait at once: the relay addresses messages by the session id and title the ask carries. */
export function kick(relay: Relay) {
  relay.wake?.();
  void relay.ask?.return(undefined).catch(() => undefined);
}

/** A record without a pin counts as not joined: it sends nothing, and a join replaces it. */
export async function joined($: EngineInterface) {
  const j = (await $.store.get(JOINED)) as Joined | undefined;
  return j?.key && j.pin ? j : undefined;
}
export const at = (base: string) => base.replace(/^https?:\/\//, "");
const failed = (why: Failure, unsent = false) => Object.assign(new Error(why), { why, unsent });
export const failure = (error: unknown): Failure => (error as { why?: Failure } | undefined)?.why ?? "down";
/** Nothing answered at that address, so the request never left this machine. */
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
  // Not the relay's JSON: no answer, so a 200 from something else is never read as "saved" or "sent".
  try { parsed = cut > 0 ? JSON.parse(stdout.slice(0, cut)) : undefined; } catch { throw failed("down"); }
  return { status: Number(stdout.slice(cut + 1)), body: parsed };
}
const missing = (error: unknown) => failed(/ENOENT|not found/i.test(String((error as Error)?.message)) ? "curl" : "down");

// curl built on a TLS library that cannot pin only warns that it ignores the pin, and `insecure` then lets any key through.
// So once per process, before the first call with a pin, a pin that cannot match has to stop curl.
let pinning: Promise<void> | undefined;
const WRONG = "A".repeat(43) + "=";
function pins($: EngineInterface, to: To) {
  pinning ??= probe($, to).catch((error: unknown) => { pinning = undefined; throw error; });
  return pinning;
}
async function probe($: EngineInterface, to: To) {
  const wrong = to.pin === WRONG ? "B".repeat(43) + "=" : WRONG;
  const r = await $.process.run(CURL, { stdin: curlConfig(to.base, wrong, "", "/hello", {}, HTTP_MS), timeoutMs: HTTP_MS + 2000 })
    .catch((error: unknown) => { throw missing(error); });
  if (r.exitCode === 90) return;
  if (r.exitCode === 0) throw failed("unpinned");
  replyOf(r.exitCode, r.stdout);
}

/** `to.pin` empty: only for /hello on the tailnet, which carries nothing secret. */
export async function post($: EngineInterface, to: To, key: string, path: string, body: object, timeoutMs = HTTP_MS): Promise<Reply> {
  if (to.pin) await pins($, to);
  const r = await $.process.run(CURL, { stdin: curlConfig(to.base, to.pin, key, path, body, timeoutMs), timeoutMs: timeoutMs + 2000 })
    .catch((error: unknown) => { throw missing(error); });
  return replyOf(r.exitCode, r.stdout);
}

/** The ask the relay holds until a message comes. A spawned curl, so a terminal that closes or moves on leaves none behind. */
export async function ask($: EngineInterface, j: Joined, body: object, relay: Relay, isWanted: () => boolean): Promise<Reply | undefined> {
  let out = "";
  let stream;
  await pins($, j);
  // Nothing ends the wait above: a session set to not shared during it must not ask after its leave.
  if (!isWanted()) return undefined;
  try {
    stream = $.process.spawn({ argv: CURL, input: curlConfig(j.base, j.pin, j.key, "/inbox", body, ASK_MS) });
    relay.ask = stream;
    for await (const chunk of stream) if (chunk.stream === "stdout") out += chunk.text;
  } catch (error) {
    throw missing(error);
  } finally {
    if (relay.ask === stream) relay.ask = undefined;
  }
  return replyOf((await stream.result).code, out);
}
