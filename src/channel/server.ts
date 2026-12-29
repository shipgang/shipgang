import { randomUUID } from "node:crypto";
import { CODE, isOffer, LOCAL_APP as LOCAL, MAX_APPS, NAME, UUID } from "../../shared/channel.ts";
import { registerEndpoint, unregisterEndpoint, resolveEndpoint } from "../messaging/registry.ts";
import { currentEpoch, watchEpoch } from "./epoch.ts";
import { relay } from "../messaging/relay.ts";
import { questions, record } from "./questions.ts";
import { fingerprint, listen } from "./wire.ts";
import { claim, discover } from "./offers.ts";
export class RequestClosed extends Error {}

const OWNER = "@owner";
export const ownerCode = (key: string) => fingerprint(OWNER, key);
export async function serve(dir: string, cli: string, input: unknown) {
  if (!record(input)) throw new Error("Invalid setup");
  const { key, alias, sessionId, socketPath, epoch } = input;
  if (typeof key !== "string" || !UUID.test(key) || typeof sessionId !== "string" || !UUID.test(sessionId)
    || typeof socketPath !== "string" || typeof alias !== "string" || !NAME.test(alias)) throw new Error("Invalid setup");
  const local = input.access === "local";
  if (local && (input.app !== undefined || input.code !== undefined || input.offer !== undefined)) throw new Error("Mixed access modes");
  if (local && !await currentEpoch(dir, epoch)) throw new Error("Local access changed");
  const binding = { sessionId, socketPath, attemptId: randomUUID(), ...(local && { alias }) };
  // A crashed child can leave the old path behind. Never unlink a predecessor’s socket.
  const { address, instanceId } = await registerEndpoint(dir, binding, { fresh: true });
  const target = { alias, sessionId, instanceId: randomUUID() };
  const apps = new Map<string, { close(): void }>();
  const used = new Set<string>();
  let owner: { close(): void } | undefined;
  let shared: { close(): void } | undefined;
  function revokeAll() {
    shared?.close();
    if (shared) store.revoke(LOCAL);
    shared = undefined;
    for (const app of apps.keys()) revoke(app);
  }
  let watcher: ReturnType<typeof watchEpoch> | undefined;
  async function check() {
    if (closed || revoked) return false;
    if (!local) return true;
    if (!await currentEpoch(dir, epoch).catch(() => false)) await close().catch(() => {});
    return !closed && !revoked;
  }
  let closed = false;
  let adding = false;
  let revoked = false;
  let enabled = !local || input.deferred !== true;
  const store = questions(target, async wake => {
    try { await resolveEndpoint(dir, address); } catch { return "refused"; }
    if (!await check()) return "refused";
    return relay(dir, cli, address, wake, true);
  });
  function revoke(app: string) {
    store.revoke(app);
    apps.get(app)?.close();
    apps.delete(app);
  }
  async function close() {
    if (closed) return;
    closed = true;
    watcher?.close();
    owner?.close();
    revokeAll();
    await unregisterEndpoint(dir, binding);
  }
  async function add(app: unknown, code: unknown, offer: unknown) {
    if (typeof app !== "string" || !NAME.test(app) || typeof code !== "string" || !CODE.test(code)
      || used.has(code) || apps.has(app) || apps.size >= MAX_APPS || adding) return { error: "unavailable" };
    adding = true;
    let socket: { close(): void } | undefined;
    try {
      const request = offer === undefined
        ? (await discover(dir)).offers.find(o => o.code === code && o.alias === alias && o.app === app) : offer;
      if (request !== undefined && (!isOffer(request) || request.app !== app || request.code !== code || request.alias !== alias)) {
        return { error: "expired" };
      }
      if (closed || revoked) return { error: "closed" };
      const handle = store.grant(app, offer !== undefined);
      // Reserve the endpoint first, but never serve an unclaimed request.
      socket = await listen(dir, app, code, (data, signal) => apps.has(app) ? handle(data, signal) : { error: "unavailable" });
      if (request && !await claim(dir, request)) return { error: "expired" };
      if (closed || revoked) return { error: "closed" };
      apps.set(app, socket);
      used.add(code);
      return { ok: true };
    } catch { return { error: "unavailable" }; }
    finally {
      if (!apps.has(app)) { socket?.close(); store.revoke(app); }
      adding = false;
    }
  }
  async function control(data: unknown) {
    if (!record(data) || closed || revoked || data.sessionId !== sessionId) return { error: "invalid" };
    if (data.op === "stop") {
      revoked = true;
      revokeAll();
      return { ok: true };
    }
    if (local && !await check()) return { error: "closed" };
    if (local && data.op === "enable") {
      enabled = true;
      return { ok: true };
    }
    if (local && data.op === "auto" && typeof data.on === "boolean") {
      store.auto(data.on);
      return { ok: true };
    }
    if (!local && data.op === "grant") return add(data.app, data.code, data.offer);
    if (data.op === "list") return { apps: [...apps.keys()] };
    if (data.op === "revoke" && typeof data.app === "string" && apps.has(data.app)) {
      revoke(data.app);
      return { ok: true, empty: !apps.size };
    }
    if (data.op === "identify" && typeof data.wake === "string") return store.identify(data.wake, data.busy);
    if (data.op === "enter" && typeof data.ticket === "string") return store.enter(data.ticket);
    if (data.op === "busy" && typeof data.ticket === "string") return store.busy(data.ticket);
    if (data.op === "review" && typeof data.ticket === "string") return store.review(data.ticket, data.text);
    if (data.op === "answer" && typeof data.ticket === "string") return store.answer(data.ticket, data.text, data.auto === true);
    return { error: "invalid" };
  }
  try {
    const socket = await listen(dir, OWNER, ownerCode(key), control);
    owner = socket;
    if (local) {
      const handle = store.grant(LOCAL, true);
      shared = await listen(dir, LOCAL, fingerprint(LOCAL, instanceId), async (data, signal) => {
        if (!enabled || closed || revoked || !record(data)) return { error: "unavailable" };
        const { client, ...request } = data;
        if (typeof client !== "string" || !UUID.test(client)) return { error: "invalid" };
        if (!await check() || signal.aborted) return { error: "unavailable" };
        return handle(request, signal, client);
      });
      watcher = watchEpoch(dir, () => { void check(); });
      if (!await check()) throw new Error("Local access changed");
      return { identity: socket.identity, close, check };
    }
    const first = await add(input.app, input.code, input.offer);
    if (first.error === "expired") throw new RequestClosed();
    if (!first.ok) throw new Error("Cannot pair");
    return { identity: socket.identity, close, check };
  } catch (error) { await close(); throw error; }
}
