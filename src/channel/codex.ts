import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { UUID } from "../../plugin/shared/channel.ts";
import { endpoint } from "../platform/ipc.ts";
import { isRecord } from "../../sdk/src/protocol.ts";
import { changed, label, selected, type Candidate, type Target } from "./targets.ts";
import { fingerprint, Unconfirmed } from "./wire.ts";

const MAX_THREADS = 100;
const MAX_OUTPUT = 4_194_304;
const TIMEOUT = 3500;
type Rpc = (method: string, params: object) => Promise<Record<string, unknown>>;

// Use only the existing local app-server. A CLI fallback can create an embedded server.
async function daemon<T>(fn: (rpc: Rpc, identity: string) => Promise<T>) {
  const home = process.env.CODEX_HOME || join(homedir(), ".codex");
  const path = await realpath(join(home, "app-server-control/app-server-control.sock"));
  const identity = endpoint(path);
  if (!/^\/[a-zA-Z0-9_./-]+$/.test(path)) throw changed();
  const socket = new WebSocket("ws+unix:" + path + ":/", { maxPayload: MAX_OUTPUT, perMessageDeflate: false, handshakeTimeout: TIMEOUT });
  const opened = Promise.withResolvers<void>();
  let seq = 0;
  let pending: ReturnType<typeof Promise.withResolvers<Record<string, unknown>>> | undefined;
  const fail = () => { opened.reject(changed()); pending?.reject(changed()); };
  socket.on("error", fail).on("close", fail).once("open", opened.resolve);
  const timeout = setTimeout(() => socket.terminate(), TIMEOUT);
  socket.on("message", data => {
    try {
      const msg = JSON.parse(data.toString());
      if (!isRecord(msg) || msg.id !== seq || msg.method !== undefined) return;
      if (msg.error != null || !isRecord(msg.result)) pending?.reject(changed());
      else pending?.resolve(msg.result);
    } catch { socket.terminate(); }
  });
  const rpc: Rpc = (method, params) => {
    if (socket.readyState !== WebSocket.OPEN || endpoint(path) !== identity) throw changed();
    timeout.refresh();
    pending = Promise.withResolvers<Record<string, unknown>>();
    socket.send(JSON.stringify({ method, params, id: ++seq }));
    return pending.promise;
  };
  try {
    await opened.promise;
    await rpc("initialize", { clientInfo: { name: "shipgang", version: "0.8.0" }, capabilities: { experimentalApi: true } });
    socket.send(JSON.stringify({ method: "initialized" }));
    return await fn(rpc, identity);
  } finally { clearTimeout(timeout); socket.terminate(); }
}

async function loaded(rpc: Rpc, identity: string) {
  const first = await rpc("thread/loaded/list", { limit: MAX_THREADS });
  if (!Array.isArray(first.data) || first.nextCursor != null || first.data.length > MAX_THREADS) throw changed();
  const ids = new Set(first.data.filter(id => typeof id === "string" && UUID.test(id)));
  if (!ids.size) return [];
  const { data, nextCursor } = await rpc("thread/list", { limit: MAX_THREADS, sourceKinds: ["cli"], includedThreadIds: [...ids] });
  if (!Array.isArray(data) || nextCursor != null) throw changed();
  const rows: Candidate[] = [];
  for (const row of data) {
    if (!isRecord(row) || typeof row.id !== "string" || !ids.has(row.id) || row.source !== "cli" || row.parentThreadId || row.attachedToThreadId
      || !isRecord(row.status) || (row.status.type !== "idle" && row.status.type !== "active")) continue;
    rows.push({ cli: "codex", id: row.id, name: label(row.name), route: "queue", pin: fingerprint(identity, row.id), blocked: row.status.type !== "idle" });
  }
  return rows;
}
export const codexSessions = () => daemon(loaded);
export function codexInvite(to: Target, text: string, offered: () => boolean) {
  return daemon(async (rpc, identity) => {
    selected(await loaded(rpc, identity), to);
    if (!offered()) return;
    const clientUserMessageId = randomUUID();
    const result = await rpc("thread/queue/add", { threadId: to.id, clientUserMessageId, input: [{ type: "text", text, text_elements: [] }] })
      .catch(() => { throw new Unconfirmed(); });
    const queued = result.queuedSubmission;
    if (!isRecord(queued) || queued.clientUserMessageId !== clientUserMessageId || typeof queued.id !== "string" || !queued.id.trim()
      || !Array.isArray(queued.input) || queued.input.length !== 1 || !isRecord(queued.input[0])
      || queued.input[0].type !== "text" || queued.input[0].text !== text) throw new Unconfirmed();
  });
}
