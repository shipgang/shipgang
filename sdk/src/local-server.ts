// A receiver's own socket in ~/.shipgang/v1: it publishes the socket, lets apps pair, and passes each request to its host.
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { checkRequest, errorBody, keyHashOf, matchingCode, PAIR_MS, randomHex, ShipGangError, socketFields, type ErrorBody, isRecord } from "./protocol.ts";
import type { Caller, Host } from "./host.ts";
import {
  folderOf, makeFolder, publishSocket, RECEIVER_ID, same, socketIdentity, sweepTemps, unlinkIf, type Identity,
} from "./local-files.ts";
import { parseLine, readLine, writeLine } from "./local-line.ts";

export interface PairRequest { name: string; code: string; signal: AbortSignal }
export interface Pairings { receiver: string; keys: { keyHash: string; name: string }[] }
// The embedding program keeps the pairings, so the receiver id and the keys survive a restart.
export interface PairStore { load(): Promise<Pairings | undefined>; save(pairings: Pairings): Promise<void> }

export interface ServeOptions {
  host: Host;
  home?: string;
  // Shows the name and code to the person; the signal ends when the app hangs up or after PAIR_MS. Without it, pairing is denied.
  // busy: the person was not asked, such as while another pairing waits; its text says why.
  approve?: (request: PairRequest) => Promise<boolean | { busy: string }>;
  pairings?: PairStore;
}

export interface LocalServer {
  readonly receiver: string;
  readonly path: () => string;
  unpair(keyHash: string): Promise<void>;
  // Stop the host first, so calls it holds answer before the connections close.
  close(): Promise<void>;
}

const LINE_MS = 3_000;
const MAX_CONNECTIONS = 256;
// A full listen queue on macOS refuses like a dead socket, so a sender may delete the socket of a receiver that is only suspended.
const WATCH_MS = 2_000;
const RECEIVER_OPS = new Set(["receive", "claim", "shown", "release", "finish", "close"]);
const LOCAL = "local";

const denied = (message: string) => errorBody(new ShipGangError("denied", message));

async function loadPairings(store: PairStore | undefined): Promise<Pairings> {
  const saved = await store?.load();
  if (saved && RECEIVER_ID.test(saved.receiver)) return { receiver: saved.receiver, keys: [...saved.keys] };
  const fresh = { receiver: randomHex(16), keys: [] };
  await store?.save(fresh);
  return fresh;
}

function listen(dir: string, handler: (socket: Socket) => void): Promise<{ server: Server; temp: string }> {
  const temp = join(dir, randomHex(8) + ".new");
  const server = createServer({ allowHalfOpen: true }, handler);
  server.maxConnections = MAX_CONNECTIONS;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ path: temp, backlog: 511 }, () => {
      server.off("error", reject);
      resolve({ server, temp });
    });
  });
}

export async function serve(options: ServeOptions): Promise<LocalServer> {
  const { host, approve } = options;
  const dir = folderOf(options.home);
  const state = await loadPairings(options.pairings);
  let keys = new Map(state.keys.map(k => [k.keyHash, k.name]));
  let saving = Promise.resolve();
  const revoked = new Set<string>();

  // A store replaces the whole set. Base each change on the previous successful save, even when two apps pair together.
  function change(key: string, name?: string) {
    const run = saving.then(async () => {
      if (keys.get(key) === name) return;
      const next = new Map(keys);
      for (const hash of revoked) next.delete(hash);
      if (name !== undefined) next.set(key, name);
      await options.pairings?.save({ receiver: state.receiver, keys: [...next].map(([keyHash, app]) => ({ keyHash, name: app })) });
      keys = next;
    });
    saving = run.catch(() => undefined);
    return run;
  }

  async function callerOf(name: string, key: string | undefined): Promise<Caller | ErrorBody> {
    if (host.hello().access !== "pair") return { from: LOCAL, name };
    if (key === undefined) return denied("this receiver asks each app to pair first");
    const keyHash = await keyHashOf(key);
    const paired = revoked.has(keyHash) ? undefined : keys.get(keyHash);
    return paired === undefined ? denied("this key is not paired with this receiver") : { from: "key:" + keyHash, name: paired };
  }

  async function pair(name: string, keyHash: string, signal: AbortSignal): Promise<object> {
    if (host.hello().access !== "pair") throw new ShipGangError("unsupported", "this receiver lets every program of this user ask");
    if (revoked.has(keyHash)) return denied("this app was unpaired");
    if (keys.has(keyHash)) return { paired: true };
    if (!approve) return denied("this receiver cannot ask the person");
    // Not AbortSignal.any with AbortSignal.timeout: on some Node 22 releases that timeout is collected and never fires.
    const limit = new AbortController();
    const end = () => limit.abort();
    const timer = setTimeout(end, PAIR_MS);
    signal.addEventListener("abort", end, { once: true });
    const code = await matchingCode(name, keyHash);
    const allowed = await approve({ name, code, signal: limit.signal }).catch(() => false).finally(() => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
    });
    // An app that hung up while the person decided is not paired: it never learned the answer.
    if (typeof allowed === "object") return errorBody(new ShipGangError("busy", allowed.busy));
    if (!allowed || limit.signal.aborted) return denied("the person did not allow this app");
    await change(keyHash, name);
    return { paired: true };
  }

  async function respond(value: unknown, signal: AbortSignal): Promise<object> {
    const request = checkRequest(value, host.limits);
    const { name, key } = socketFields(isRecord(value) ? value : {});
    if (request.op === "pair") return pair(name, request.keyHash, signal);
    // A receiver on its own socket collects in its own process; another program must not take its messages.
    if (RECEIVER_OPS.has(request.op)) throw new ShipGangError("unsupported", request.op + " is not offered on this socket");
    if (request.op === "hello") {
      const hello = await host.handle({ from: LOCAL, name }, value, signal);
      return "error" in hello ? hello : { ...hello, receiver: state.receiver };
    }
    const caller = await callerOf(name, key);
    return "error" in caller ? caller : host.handle(caller, value, signal);
  }

  async function answer(socket: Socket) {
    socket.on("error", () => {});
    const timer = setTimeout(() => socket.destroy(), LINE_MS);
    const read = await readLine(socket);
    clearTimeout(timer);
    if ("fault" in read && read.fault === "closed") {
      socket.destroy();
      return;
    }
    // Over a socket a hang-up and a half-close look the same, so either one ends a held request or a pairing.
    const ended = new AbortController();
    socket.once("end", () => ended.abort()).once("close", () => ended.abort()).resume();
    try {
      if (!writeLine(socket, await respond(parseLine(read), ended.signal))) socket.destroy();
    } catch (e) {
      // A fault of the host itself gets no answer, so the app asks again instead of trusting a guess.
      if (e instanceof ShipGangError) writeLine(socket, errorBody(e));
      else socket.destroy();
    }
  }

  await makeFolder(dir);
  await sweepTemps(dir);
  let current = await publish();
  // close waits for a running turn, else a socket it publishes meanwhile would stay behind.
  let watching: Promise<void> | undefined;

  async function publish(): Promise<{ server: Server; path: string; id: Identity }> {
    const { server, temp } = await listen(dir, socket => void answer(socket));
    const path = join(dir, randomHex(8) + ".sock");
    try {
      return { server, path, id: await publishSocket(temp, path) };
    } catch (e) {
      server.close();
      throw e;
    }
  }

  async function watch() {
    try {
      const seen = await socketIdentity(current.path).catch(() => undefined);
      if (seen && same(seen, current.id)) return;
      await makeFolder(dir);
      const old = current;
      current = await publish();
      old.server.close();
    } catch {
      // The folder is not usable now; the next turn tries again.
    }
  }
  const watcher = setInterval(() => {
    watching ??= watch().finally(() => {
      watching = undefined;
    });
  }, WATCH_MS);
  watcher.unref();

  return {
    receiver: state.receiver,
    path: () => current.path,
    async unpair(keyHash) {
      if (!keys.has(keyHash) && !revoked.has(keyHash)) return;
      // A failed save may bring the key back after restart, but cannot grant it access now.
      revoked.add(keyHash);
      const [saved, ended] = await Promise.allSettled([change(keyHash), host.withdraw("key:" + keyHash)]);
      if (saved.status === "rejected") {
        throw new Error("Unpaired now, but the key may work again after a restart: " + String(saved.reason), { cause: saved.reason });
      }
      if (ended.status === "rejected") throw ended.reason;
      revoked.delete(keyHash);
    },
    async close() {
      clearInterval(watcher);
      await watching;
      await unlinkIf(current.path, current.id);
      await new Promise(resolve => current.server.close(resolve));
    },
  };
}
