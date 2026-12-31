import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdtempSync, realpathSync, rmdirSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { TeamRun, WorkerCall } from "../../plugin/types/index.d.ts";
import { AUTH_MS, endpoint, frames, MAX_INPUT, MAX_OUTPUT, MAX_PENDING, workerRequest } from "./worker-protocol.ts";

const entry = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "../worker.ts" : "./worker.mjs", import.meta.url));
const NONCE_BYTES = 32;
const PROBE_MS = 60_000;
const MAX_BIND_MS = 1_800_000;
const MAX_CALLS = 64;
const SECOND = 1000;
type Handle = (call: WorkerCall) => unknown;
type Status = "pending" | "available" | "unsupported";
export type WorkerChannel = {
  server: { name: string; command: string; args: string[]; env: { name: string; value: string }[] };
  status(): Status;
  bind(run: TeamRun, handle: Handle, lost?: () => void): void;
  onProbe(activate: () => void): void;
  revoke(): void;
  close(): Promise<void>;
};

export async function openChannel(): Promise<WorkerChannel> {
  let nonce = "Bearer " + randomBytes(NONCE_BYTES).toString("hex");
  const token = { name: "SHIPGANG_WORKER_TOKEN", value: nonce };
  const dir = mkdtempSync(join(realpathSync("/tmp"), "shipgang-worker-"));
  const path = join(dir, "s");
  const listener = createServer();
  const peers = new Set<Socket>();
  let state: Status = "pending";
  let owner: Pick<TeamRun, "epoch" | "instance"> | undefined;
  let binding: { promptId: string; deadline: number; handle: Handle; lost?: () => void } | undefined;
  const used = new Set<string>();
  const attempts = new Map<number, number>();
  let activation: (() => void) | undefined;
  let expiry: NodeJS.Timeout | undefined;
  let bootstrap: NodeJS.Timeout;
  let until: number;
  let peer: Socket | undefined;
  let identity: string;

  function retire() {
    if (!nonce) return;
    nonce = token.value = "";
    if (listener.listening) listener.close();
    try { rmdirSync(dir); } catch { /* Never recursively delete a replaced endpoint. */ }
  }
  try {
    chmodSync(dir, 0o700);
    listener.maxConnections = MAX_PENDING;
    listener.listen(path);
    await once(listener, "listening");
    chmodSync(path, 0o600);
    identity = endpoint(path);
  } catch {
    retire();
    throw new Error("Cannot start private worker channel");
  }
  const closed = new Promise<void>(resolve => listener.once("close", resolve));
  function revoke() {
    clearTimeout(expiry);
    binding = undefined;
    if (activation && state === "pending" && peer) {
      clearTimeout(bootstrap);
      until = Infinity;
    }
    activation = undefined;
  }
  function close() {
    if (state !== "unsupported") {
      state = "unsupported";
      clearTimeout(bootstrap);
      if (binding?.lost) queueMicrotask(binding.lost);
      revoke();
      retire();
      for (const socket of peers) socket.destroy();
    }
    return closed;
  }
  function status() {
    if (state === "pending" && Date.now() >= until || peer?.destroyed) void close();
    return state;
  }
  function wait(ms: number) {
    clearTimeout(bootstrap);
    until = Date.now() + ms;
    bootstrap = setTimeout(close, ms).unref();
  }
  function bind(run: TeamRun, handle: Handle, lost?: () => void) {
    if (status() !== "available") return;
    const { promptId, deadline, epoch, instance, id, generation, attempt } = run;
    const ms = deadline - Date.now();
    if (binding || used.has(promptId) || !z.uuid().safeParse(promptId).success || !z.uuid().safeParse(instance).success ||
        ![epoch, id, generation, attempt, deadline].every(n => Number.isSafeInteger(n) && n > 0) || ms <= 0 || ms > MAX_BIND_MS ||
        attempt <= (attempts.get(id) ?? 0) || (owner && (owner.epoch !== epoch || owner.instance !== instance))) {
      throw new Error("STALE: invalid worker binding");
    }
    owner ??= { epoch, instance };
    used.add(promptId);
    attempts.set(id, attempt);
    binding = { promptId, deadline, handle, lost };
    expiry = setTimeout(revoke, ms).unref();
  }

  async function dispatch(request: z.infer<typeof workerRequest>) {
    if (status() === "unsupported") return;
    if (request.op === "probe") {
      clearTimeout(bootstrap);
      state = "available";
      const activate = activation;
      activation = undefined;
      try { activate?.(); } catch { void close(); return; }
      return { available: true };
    }
    const { promptId, requestId = randomUUID(), index: _index, ...action } = request;
    const current = binding;
    if (!current || current.promptId !== promptId || Date.now() >= current.deadline) return;
    const result = await current.handle({ action, requestId });
    if (current === binding && Date.now() < current.deadline) return result ?? null;
  }
  function respond(socket: Socket, index: number, result: unknown) {
    if (socket.destroyed) return;
    let reply = "";
    try { if (result !== undefined) reply = JSON.stringify({ index, result }); } catch { /* Fail closed. */ }
    if (!reply || Buffer.byteLength(reply) > MAX_OUTPUT) reply = JSON.stringify({ index });
    if (socket.writableLength > MAX_OUTPUT) socket.destroy();
    else socket.write(reply + "\n");
  }

  wait(AUTH_MS);
  listener.on("error", close);
  listener.on("connection", socket => {
    socket.on("error", () => socket.destroy());
    if (peer || status() !== "pending") return socket.destroy();
    peers.add(socket);
    socket.on("close", () => {
      peers.delete(socket);
      if (peer === socket) void close();
    });
    let pending = 0, count = 0, start = Date.now();
    frames(socket, MAX_INPUT, line => {
      if (status() === "unsupported") return;
      if (peer !== socket) {
        if (peer || !nonce || !timingSafeEqual(Buffer.from(line), Buffer.from(nonce)) || endpoint(path) !== identity) {
          return socket.destroy();
        }
        peer = socket;
        // Unlink immediately: even a crashed owner leaves no reconnectable endpoint.
        retire();
        for (const other of peers) if (other !== socket) other.destroy();
        // A vendor may not call tools until the first reviewed turn. No task is bound while idle.
        clearTimeout(bootstrap);
        until = Infinity;
        if (activation) wait(PROBE_MS);
        socket.write("ready\n");
        return;
      }
      if (Date.now() - start >= SECOND) { start = Date.now(); count = 0; }
      if (++pending > MAX_PENDING || ++count > MAX_CALLS) return socket.destroy();
      const request = workerRequest.parse(JSON.parse(line));
      void dispatch(request).catch(() => undefined).then(result => {
        pending--;
        respond(socket, request.index, result);
      });
    });
  });
  return {
    server: { name: "team-worker", command: process.execPath, args: [entry], env: [
      { name: "SHIPGANG_WORKER_SOCKET", value: path }, { name: "SHIPGANG_WORKER_IDENTITY", value: identity }, token,
    ] },
    status, bind, revoke, close,
    onProbe(activate) {
      if (status() === "pending") {
        activation = activate;
        if (peer) wait(PROBE_MS);
      }
      else if (state === "available") activate();
      else throw new Error("STALE: worker disconnected");
    },
  };
}
