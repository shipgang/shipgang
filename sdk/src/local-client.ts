// An app on this machine: finds the receivers in ~/.shipgang/v1, pairs with one, and sends it requests.
import { connect } from "node:net";
import { basename, join } from "node:path";
import { readdir } from "node:fs/promises";
import {
  HELLO_TIMEOUT_MS, isRecord, keyHashOf, matchingCode, newKey, NoAnswer, PAIR_MS, ShipGangError, VERSION, type Hello,
} from "./protocol.ts";
import {
  checkFolder, dropKey, folderOf, isGone, readPairing, RECEIVER_ID, same, socketIdentity, SOCKET_NAME, unlinkIf, writePairing,
  type Identity,
} from "./local-files.ts";
import { parseLine, readLine, withFields } from "./local-line.ts";

interface ClientOptions { name: string; home?: string }
interface Wait { timeoutMs: number; signal?: AbortSignal | undefined }
type Exchange = { value: unknown } | { fault: "refused" | "unsent" | "silent" | "stopped" };

const ANSWER_MS = 10_000;
const MARGIN_MS = 5_000;

// Checks before the connection and again once it stands, so a socket swapped in between never gets the line.
// line is built right before the write, so a field such as age is read then.
async function exchange(dir: string, path: string, seen: Identity, line: () => string, wait: Wait): Promise<Exchange> {
  const ours = async () => {
    await checkFolder(dir);
    return same(await socketIdentity(path), seen);
  };
  // An abort before the write sends nothing; addEventListener never fires for a signal that is already aborted.
  if (wait.signal?.aborted) return { fault: "stopped" };
  if (!(await ours().catch(() => false))) return { fault: "unsent" };
  const socket = connect({ path, allowHalfOpen: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;
  const ended = new Promise<Exchange>(resolve => {
    timer = setTimeout(() => resolve({ fault: "silent" }), wait.timeoutMs);
    let written = false;
    stop = () => resolve(written ? { fault: "silent" } : { fault: "stopped" });
    wait.signal?.addEventListener("abort", stop, { once: true });
    if (wait.signal?.aborted) resolve({ fault: "stopped" });
    socket.once("error", (e: NodeJS.ErrnoException) => {
      if (written) resolve({ fault: "silent" });
      else resolve({ fault: e.code === "ECONNREFUSED" ? "refused" : "unsent" });
    });
    socket.once("connect", () => void (async () => {
      if (!(await ours().catch(() => false))) {
        resolve({ fault: "unsent" });
        return;
      }
      if (wait.signal?.aborted) {
        resolve({ fault: "stopped" });
        return;
      }
      written = true;
      socket.write(line() + "\n");
      const read = await readLine(socket);
      resolve("fault" in read && read.fault === "closed" ? { fault: "silent" } : { value: parseLine(read) });
    })().catch(() => resolve({ fault: "silent" })));
  });
  try {
    return await ended;
  } finally {
    clearTimeout(timer);
    // A caller's signal may outlive thousands of exchanges.
    if (stop) wait.signal?.removeEventListener("abort", stop);
    socket.destroy();
  }
}

const noAnswer = (fault: string) => (fault === "stopped" ? new NoAnswer("no", "stopped") : new NoAnswer(fault === "silent" ? "unknown" : "no"));

function isHello(v: unknown): v is Hello & { receiver: string } {
  return isRecord(v) && Array.isArray(v.versions) && v.versions.includes(VERSION) && typeof v.name === "string"
    && typeof v.access === "string" && isRecord(v.limits) && typeof v.limits.holdMs === "number"
    && typeof v.receiver === "string" && RECEIVER_ID.test(v.receiver);
}


export class LocalReceiver {
  readonly receiver: string;
  readonly hello: Hello;
  readonly path: string;
  readonly #dir: string;
  readonly #app: string;
  readonly #seen: Identity;
  #key: string | undefined;

  constructor(found: { dir: string; app: string; path: string; seen: Identity; hello: Hello & { receiver: string }; key?: string }) {
    this.receiver = found.hello.receiver;
    this.hello = found.hello;
    this.path = found.path;
    this.#dir = found.dir;
    this.#app = found.app;
    this.#seen = found.seen;
    this.#key = found.key;
  }

  get paired(): boolean {
    return this.hello.access !== "pair" || this.#key !== undefined;
  }

  // Resolves the result or the error body; throws only when no answer came.
  async request(body: Record<string, unknown>, options: { signal?: AbortSignal | undefined; timeoutMs?: number } = {}): Promise<Record<string, unknown>> {
    const hold = typeof body.holdMs === "number" ? Math.min(body.holdMs, this.hello.limits.holdMs) : this.hello.limits.holdMs;
    const timeoutMs = options.timeoutMs ?? (body.op === "status" ? hold + MARGIN_MS : ANSWER_MS);
    const extra = { v: VERSION, name: this.#app, ...this.#key !== undefined && { key: this.#key } };
    const line = () => JSON.stringify(withFields(body, extra));
    const result = await exchange(this.#dir, this.path, this.#seen, line, { timeoutMs, signal: options.signal });
    if ("fault" in result) throw noAnswer(result.fault);
    if (!isRecord(result.value)) throw noAnswer("silent");
    return result.value;
  }

  // show gets the matching code before the receiver asks the person, so both screens show it at once.
  async pair(show: (code: string) => void, signal?: AbortSignal): Promise<void> {
    if (this.paired) return;
    const key = newKey();
    const keyHash = await keyHashOf(key);
    show(await matchingCode(this.#app, keyHash));
    const asked = Date.now();
    const result = await this.request({ op: "pair", keyHash }, { timeoutMs: PAIR_MS + MARGIN_MS, ...signal && { signal } });
    if (result.paired === true) {
      await writePairing(this.#dir, this.#app, this.receiver, { key, name: this.hello.name, socket: basename(this.path) });
      this.#key = key;
      return;
    }
    const error = isRecord(result.error) ? result.error : {};
    // The wire says denied either way, and a pairing request ends by itself after PAIR_MS: one that long was never answered.
    if (error.reason === "denied") throw new ShipGangError("denied", (Date.now() - asked >= PAIR_MS ? "Nobody answered the pairing request in time." : "The person did not allow this app.")
      + " To pair with a Claude Code session, run /shipgang pair there, then try again.");
    throw new ShipGangError(typeof error.reason === "string" ? error.reason : "invalid", typeof error.message === "string" ? error.message : "pairing failed");
  }

  async forget(): Promise<void> {
    this.#key = await dropKey(this.#dir, this.#app, this.receiver, this.#key);
  }
}

async function probe(dir: string, app: string, file: string, wait: Wait): Promise<LocalReceiver | "silent" | undefined> {
  const path = join(dir, file);
  const seen = await socketIdentity(path).catch(() => undefined);
  if (!seen) return undefined;
  const line = () => JSON.stringify({ v: VERSION, op: "hello", name: app });
  const result = await exchange(dir, path, seen, line, wait);
  if ("fault" in result) {
    if (result.fault === "refused") await unlinkIf(path, seen).catch(() => {});
    return result.fault === "silent" ? "silent" : undefined;
  }
  if (!isHello(result.value)) return undefined;
  const hello = result.value;
  const pairing = hello.access === "pair" ? await readPairing(dir, app, hello.receiver).catch(() => undefined) : undefined;
  if (pairing && (pairing.socket !== file || pairing.name !== hello.name)) {
    await writePairing(dir, app, hello.receiver, { ...pairing, name: hello.name, socket: file }).catch(() => {});
  }
  return new LocalReceiver({ dir, app, path, seen, hello, ...pairing && { key: pairing.key } });
}

// A live receiver on a busy machine sometimes answers hello late; only a lookup that found nobody waits this long.
const HELLO_AGAIN_MS = 2_000;

// Says hello to every socket at once; one that stays silent for 300 ms is suspended and skipped, one that refuses is dead.
// again says hello once more to the given sockets only, with longer to answer.
export async function findReceivers(options: ClientOptions, again?: { files: string[]; signal?: AbortSignal | undefined }): Promise<{ receivers: LocalReceiver[]; silent: string[] }> {
  const dir = folderOf(options.home);
  try {
    await checkFolder(dir);
  } catch (e) {
    if (isGone(e)) return { receivers: [], silent: [] };
    throw e;
  }
  const files = again?.files ?? (await readdir(dir)).filter(file => SOCKET_NAME.test(file));
  const wait = again ? { timeoutMs: HELLO_AGAIN_MS, signal: again.signal } : { timeoutMs: HELLO_TIMEOUT_MS };
  const found = await Promise.all(files.map(file => probe(dir, options.name, file, wait)));
  return {
    receivers: found.filter(r => r instanceof LocalReceiver),
    silent: files.filter((_file, i) => found[i] === "silent"),
  };
}

