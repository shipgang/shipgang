// The session's receiver: an SDK host on its own socket, the bridge into the session, and the control socket the hooks call.
import { randomUUID } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createHost } from "../../sdk/src/host.ts";
import { serve as publish, type LocalServer, type PairRequest, type Pairings } from "../../sdk/src/local-server.ts";
import { isRecord, PAIR_MS } from "../../sdk/src/protocol.ts";
import { MAX_APPS, MAX_QUESTION_MS, UUID } from "../../plugin/shared/channel.ts";
import { registerEndpoint, resolveEndpoint, unregisterEndpoint } from "../messaging/registry.ts";
import { bridge, type Dispatch } from "./bridge.ts";
import { firstFree, hold, holderOf, letGo, ownId } from "./holders.ts";
import { currentEpoch, watchEpoch } from "./epoch.ts";
import { fingerprint, listen } from "./wire.ts";

const OWNER = "@owner";
export const ownerCode = (key: string) => fingerprint(OWNER, key);
const HOLD_RETRY_MS = 2_000;
const SAVE_MS = 1_000;
const NAME_MAX = 100;
const HEX32 = /^[\da-f]{32}$/;
const KEY_HASH = /^[\da-f]{64}$/;
const MAX_NAMES = 16;
// A holder that is not told its pairings in this time gives the name back.
const CLAIM_MS = 10_000;
// An app that is suspended never closes its connection. Under the half second a session waits to hear that its name is free.
const CLOSE_MS = 300;

type Request = { id: string; app: string; code: string; expires: number; decide(allowed: boolean): void };

export const validName = (name: unknown): name is string => typeof name === "string" && !!name.trim() && name.length <= NAME_MAX
  && !/\p{Cc}/u.test(name);

export function pairingsOf(value: unknown): Pairings | undefined {
  if (!isRecord(value) || typeof value.receiver !== "string" || !HEX32.test(value.receiver) || !Array.isArray(value.keys)) return;
  const keys = value.keys.flatMap(k => isRecord(k) && typeof k.keyHash === "string" && KEY_HASH.test(k.keyHash) && validName(k.name)
    ? [{ keyHash: k.keyHash, name: k.name }] : []);
  return { receiver: value.receiver, keys };
}

// wake: hands the session at this address a question's wake.
// tell: what the hooks show without being asked, such as the name now held or an app asking to pair.
export async function serve(dir: string, wake: (address: string, text: string) => Promise<Dispatch>, input: unknown, tell: (event: object) => void = () => {}) {
  if (!isRecord(input)) throw new Error("Invalid setup");
  const { key, sessionId, socketPath, epoch, project } = input;
  const local = input.access === "local";
  // Local picks the first free of its names, under an id of its own; a paired name waits for its turn.
  const names: unknown = local ? input.names : [input.name];
  if (typeof key !== "string" || !UUID.test(key) || typeof sessionId !== "string" || !UUID.test(sessionId)
    || typeof socketPath !== "string" || typeof project !== "string" || !project || !Array.isArray(names) || !names.length
    || names.length > MAX_NAMES || !names.every(validName) || local && (typeof input.receiver !== "string" || !HEX32.test(input.receiver))) {
    throw new Error("Invalid setup");
  }
  if (local && !await currentEpoch(dir, epoch)) throw new Error("Local access changed");
  const taking = local ? await firstFree(dir, project, names) : undefined;
  if (local && !taking) throw new Error("Names taken");
  const name: string = taking?.name ?? names[0];
  const holder = holderOf(project, name);
  // Apps look for receivers beside this folder, in the same home.
  const home = dirname(dir);
  const binding = { sessionId, socketPath, attemptId: randomUUID() };
  // A crashed child can leave its old path behind. Never unlink a predecessor's socket.
  const { address } = await registerEndpoint(dir, binding, { fresh: true });
  // A wake that never starts would keep the session busy for every other app this long.
  const options = { name, access: local ? "open" as const : "pair" as const, limits: { waitMs: MAX_QUESTION_MS } };
  // So an app can show the sessions of one project; a path the SDK cannot carry is left out, never a reason not to listen.
  const host = await createHost({ ...options, folder: project }).catch((e: unknown) => {
    if (e instanceof RangeError) return createHost(options);
    throw e;
  });
  const requests = new Map<string, Request>();
  const saving = new Set<(p: Pairings) => void>();
  let saved: Pairings | undefined;
  let claimTimer: ReturnType<typeof setTimeout> | undefined;
  let server: LocalServer | undefined;
  let lock: FileHandle | undefined = taking?.lock;
  let idLock: { id: string; lock: FileHandle } | undefined;
  let owner: { close(): void } | undefined;
  let watcher: ReturnType<typeof watchEpoch> | undefined;
  let enabled = !local || input.deferred !== true;
  let closed = false, stopped = false;
  let quietSince = Date.now();
  let finished!: () => void;
  const ended = new Promise<void>(resolve => { finished = resolve; });

  const apps = () => saved?.keys.map(k => k.name) ?? [];
  async function check() {
    if (closed || stopped) return false;
    // The close is not awaited: a check made while the bridge decides a message would wait for itself.
    if (local && !await currentEpoch(dir, epoch).catch(() => false)) {
      void close().catch(() => {});
      return false;
    }
    // Pairing listens for one window; paired apps keep it listening.
    if (!local && lock && !saved?.keys.length && !requests.size && Date.now() - quietSince > PAIR_MS) {
      void close().catch(() => {});
      return false;
    }
    return !closed && !stopped;
  }

  const session = bridge(host, name, async text => {
    try { await resolveEndpoint(dir, address); } catch { return "refused"; }
    if (!await check()) return "refused";
    return wake(address, text);
  }, check);

  const seen: typeof host = { ...host, async handle(...call) {
    const answer = await host.handle(...call);
    if ("state" in answer && answer.state === "answered") session.read(String((answer as { id?: unknown }).id));
    return answer;
  } };

  // The person is asked only when the request can be shown; any other answer says why.
  async function approve({ name: app, code, signal }: PairRequest): Promise<boolean | { busy: string }> {
    quietSince = Date.now();
    if ([...requests.values()].some(r => r.app === app)) return { busy: "another request from this app is waiting" };
    if (apps().includes(app)) return { busy: "an app of this name is already paired here; revoke it under App access to pair again" };
    if (stopped) return { busy: "this session no longer listens" };
    if (requests.size + apps().length >= MAX_APPS) return { busy: "too many apps are paired or waiting here" };
    return new Promise(resolve => {
      const id = randomUUID();
      const decide = (allowed: boolean) => {
        if (!requests.delete(id)) return;
        signal.removeEventListener("abort", gone);
        quietSince = Date.now();
        tell({ changed: true });
        resolve(allowed);
      };
      const gone = () => decide(false);
      requests.set(id, { id, app, code, expires: Date.now() + PAIR_MS, decide });
      tell({ asks: { app, code } });
      signal.addEventListener("abort", gone, { once: true });
    });
  }

  const store = {
    load: async () => saved,
    async save(pairings: Pairings) {
      saved = pairings;
      for (const told of saving) told(pairings);
      saving.clear();
    },
  };
  const nextSave = () => new Promise<Pairings | undefined>(resolve => {
    const timer = setTimeout(() => { saving.delete(told); resolve(undefined); }, SAVE_MS);
    const told = (p: Pairings) => { clearTimeout(timer); resolve(p); };
    saving.add(told);
  });

  async function start() {
    if (server || closed || stopped || !enabled) return;
    if (local) {
      server = await publish({ host: seen, home, pairings: store });
      return;
    }
    if (!(lock = await hold(dir, holder))) {
      void waitTurn().catch(() => close());
      return;
    }
    locked();
  }

  // The stored pairings are read only once the name is held, so a revoke saved before cannot come back.
  function locked() {
    claimTimer = setTimeout(() => { if (!server) void close(); }, CLAIM_MS);
    claimTimer.unref();
    tell({ locked: true });
  }

  // Another live session holds the name: take it when that one ends.
  async function waitTurn() {
    while (!lock) {
      // oxlint-disable-next-line no-await-in-loop -- one try at a time
      await delay(HOLD_RETRY_MS);
      if (closed || stopped) return;
      // oxlint-disable-next-line no-await-in-loop -- one try at a time
      lock = await hold(dir, holder);
    }
    if (closed || stopped) return;
    locked();
  }

  async function shutdown() {
    stopped = true;
    clearTimeout(claimTimer);
    // A copy: deciding takes the request out of the map.
    for (const r of Array.from(requests.values())) r.decide(false);
    // First, so an unread question ends busy: a stopped host answers each waiting app with the state as it is.
    await session.close().catch(() => {});
    host.stop();
    await Promise.race([server?.close().catch(() => {}), delay(CLOSE_MS)]);
    server = undefined;
    await lock?.close().catch(() => {});
    if (idLock) await letGo(dir, idLock.id, idLock.lock).catch(() => {});
    lock = idLock = undefined;
  }

  // Every caller waits for the same shutdown, also one that comes after a check began it.
  let closing: Promise<void> | undefined;
  function close() {
    closing ??= (async () => {
      closed = true;
      watcher?.close();
      await shutdown();
      owner?.close();
      await unregisterEndpoint(dir, binding).catch(() => false);
      finished();
    })();
    return closing;
  }

  const view = () => ({
    listening: !!server, held: !local && !lock && !stopped && enabled, locked: !!lock, local, apps: apps(), receiver: saved?.receiver,
    requests: [...requests.values()].map(({ id, app, code, expires }) => ({ id, app, code, expires })),
  });

  const sharing: Record<string, (data: Record<string, unknown>) => Promise<object> | object> = {
    state: view,
    async stop() {
      await shutdown();
      return { ok: true };
    },
    async enable() {
      if (!local) return { error: "invalid" };
      enabled = true;
      await start();
      return { ok: !!server };
    },
    async listen({ pairings }) {
      if (local || !lock || server) return { error: "invalid" };
      saved = pairingsOf(pairings);
      clearTimeout(claimTimer);
      quietSince = Date.now();
      server = await publish({ host: seen, home, approve, pairings: store });
      return { ok: true };
    },
    window() {
      quietSince = Date.now();
      return { ok: !!server };
    },
    async allow({ id, code }) {
      const r = typeof id === "string" ? requests.get(id) : undefined;
      if (!r || r.code !== code || r.expires <= Date.now()) return { error: "expired" };
      const next = nextSave();
      r.decide(true);
      const pairings = await next;
      return pairings ? { ok: true, pairings } : { error: "expired" };
    },
    decline({ id }) {
      const r = typeof id === "string" ? requests.get(id) : undefined;
      if (!r) return { error: "expired" };
      r.decide(false);
      return { ok: true };
    },
    async revoke({ app }) {
      const found = saved?.keys.find(k => k.name === app);
      if (!found || !server) return { error: "unavailable" };
      await server.unpair(found.keyHash);
      quietSince = Date.now();
      return { ok: true, empty: !saved?.keys.length, pairings: saved };
    },
  };

  async function control(data: unknown) {
    if (!isRecord(data) || closed || data.sessionId !== sessionId || typeof data.op !== "string") return { error: "invalid" };
    const op = Object.hasOwn(sharing, data.op) ? sharing[data.op] : Object.hasOwn(session.ops, data.op) ? session.ops[data.op] : undefined;
    if (!op) return { error: "invalid" };
    if (stopped && data.op !== "state" && data.op !== "stop") return { error: "closed" };
    return op(data);
  }

  try {
    const socket = await listen(dir, OWNER, ownerCode(key), control);
    owner = socket;
    if (local) {
      const id = await ownId(dir, input.receiver as string);
      idLock = id.lock && { id: id.receiver, lock: id.lock };
      saved = { receiver: id.receiver, keys: [] };
      watcher = watchEpoch(dir, () => { void check(); });
      if (!await check()) throw new Error("Local access changed");
    }
    await start();
    return { identity: socket.identity, locked: !local && !!lock, name, receiver: saved?.receiver, control, close, check, ended,
      busy: () => session.busy() || requests.size > 0 };
  } catch (error) { await close(); throw error; }
}
