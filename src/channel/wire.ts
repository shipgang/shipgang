import { createHash, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { chmodSync, realpathSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { basename, join } from "node:path";
import { forget, markOwner } from "../messaging/channel-owners.ts";
import { CHANNEL_DIR, CODE, MAX_QUESTION_MS, UUID } from "../../plugin/shared/channel.ts";
import { endpoint } from "../platform/ipc.ts";
import { readLine, writeLine } from "../../sdk/src/local-line.ts";

export class Unconfirmed extends Error {}
export const FRAME = 32_768;
const MAX_CONNECTIONS = 12;
const HANDSHAKE_MS = 3000;
const MAX_PATH = 100;
export class SocketPathTooLong extends Error {
  constructor() { super(`Private socket path exceeds ${MAX_PATH} bytes. Use a shorter home directory.`); }
}
const CODE_LENGTH = 24;

// In paired mode only the fingerprint leaves the app before connection.
export function fingerprint(app: string, key: string) {
  return createHash("sha256").update(JSON.stringify([app, key])).digest("hex").slice(0, CODE_LENGTH);
}

export function pathFor(dir: string, code: string) {
  if (!CODE.test(code)) throw new Error("Invalid pairing code");
  const path = join(realpathSync(dir), code + ".sock");
  if (Buffer.byteLength(path) > MAX_PATH) throw new SocketPathTooLong();
  return path;
}

type Handler = (data: unknown, signal: AbortSignal) => Promise<object> | object;
export async function listen(dir: string, app: string, code: string, handle: Handler) {
  const path = pathFor(dir, code);
  const server = createServer();
  const sockets = new Set<Socket>();
  let marker: string | undefined;
  let live = true;
  const close = () => {
    live = false;
    if (server.listening) server.close();
    if (marker) forget(marker);
    for (const peer of sockets) peer.destroy();
  };
  server.maxConnections = MAX_CONNECTIONS;
  let identity: string;
  server.on("connection", socket => {
    if (!live || !identity) return socket.destroy();
    const stop = new AbortController();
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => { sockets.delete(socket); stop.abort(); });
    const timer = setTimeout(() => socket.destroy(), HANDSHAKE_MS);
    socket.once("close", () => clearTimeout(timer));
    void readLine(socket, FRAME).then(async read => {
      if ("fault" in read || !live || endpoint(path) !== identity) return socket.destroy();
      const { key, data } = JSON.parse(read.line);
      if (typeof key !== "string" || !UUID.test(key) || !timingSafeEqual(Buffer.from(code), Buffer.from(fingerprint(app, key)))) return socket.destroy();
      clearTimeout(timer);
      socket.setTimeout(MAX_QUESTION_MS + HANDSHAKE_MS, () => socket.destroy());
      const result = await handle(data, stop.signal);
      if (!live || socket.destroyed || !writeLine(socket, result, FRAME)) socket.destroy();
    }).catch(() => socket.destroy());
  });
  try {
    server.listen(path);
    await once(server, "listening");
    server.on("error", close);
    chmodSync(path, 0o600);
    identity = endpoint(path);
    if (basename(dir) === CHANNEL_DIR) marker = markOwner(dir, code + "!" + identity);
    return { close, identity };
  } catch (error) { close(); throw error; }
}

export function call(path: string, identity: string, key: string, data: unknown, wait = false): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (endpoint(path) !== identity) throw new Error("Channel changed; pair again");
    const line = JSON.stringify({ key, data }) + "\n";
    if (Buffer.byteLength(line) > FRAME) throw new Error("Message too large");
    const socket = connect(path);
    const timer = setTimeout(() => socket.destroy(), HANDSHAKE_MS + (wait ? MAX_QUESTION_MS : 0));
    let sent = false;
    socket.once("error", () => socket.destroy());
    socket.once("close", () => {
      clearTimeout(timer);
      reject(sent ? new Unconfirmed("Outcome unknown; do not resend") : new Error("Channel offline"));
    });
    socket.once("connect", () => {
      try {
        if (endpoint(path) !== identity) return socket.destroy();
        sent = true;
        // Not ended as writeLine does: the host would then close its side before it answers.
        socket.write(line);
      } catch { socket.destroy(); }
    });
    // A reply that is not JSON ends like a lost one, through close.
    void readLine(socket, FRAME).then(read => { if (!("fault" in read)) resolve(JSON.parse(read.line)); }).catch(() => {}).finally(() => socket.destroy());
  });
}
