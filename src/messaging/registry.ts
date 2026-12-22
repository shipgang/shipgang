import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { type FileHandle, lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { lockDirectory } from "../platform/lock.ts";
import { forget, markerPath, markOwner, retireChannels } from "./channel-owners.ts";
import { trustedParent } from "./home.ts";

export interface Registration {
  sessionId: string;
  socketPath: string;
  alias?: string;
}

export interface Endpoint extends Registration {
  vendor: "claude";
  transport: "uds";
  instanceId: string;
  address: string;
  dev: string;
  ino: string;
}

type ShareRequest = Registration & { attemptId?: string };
type RecordData = ShareRequest & { instanceId: string; dev: string; ino: string; ctimeNs: string };

const SNAPSHOT = "endpoints.json";
const REVOKE = SNAPSHOT + ".revoke.";
const FIELDS = new Set(["attemptId", "sessionId", "socketPath", "alias", "instanceId", "dev", "ino", "ctimeNs"]);
const MAX_BYTES = 1_048_576;
const PERMISSIONS = 0o777;
const PRIVATE_SOCKET_MASK = 0o677n;
const PREFIX = "claude:";
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ALIAS = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const matches = (s: unknown, re: RegExp): s is string => typeof s === "string" && re.test(s);
const isError = (e: unknown, code: string) => e instanceof Error && "code" in e && e.code === code;

function checkPath(path: string) {
  if (typeof path !== "string" || !isAbsolute(path) || resolve(path) !== path || /\p{Cc}/u.test(path)) {
    throw new Error("Expected a normalized absolute path");
  }
}

async function checkParent(path: string) {
  const parent = dirname(path);
  const canonical = await realpath(parent);
  if (trustedParent(parent, canonical)) return;
  throw new Error("Symlinked parent directory");
}

function registration({ sessionId, socketPath, alias }: Registration): Registration {
  if (!matches(sessionId, UUID)) throw new Error("Invalid Claude session ID");
  if (alias !== undefined && !matches(alias, ALIAS)) throw new Error("Invalid alias");
  checkPath(socketPath);
  return { sessionId, socketPath, ...(alias === undefined ? {} : { alias }) };
}

function attempt({ attemptId }: ShareRequest) {
  if (attemptId === undefined) return {};
  if (!matches(attemptId, UUID)) throw new Error("Invalid registration attempt");
  return { attemptId };
}

const addressOf = (r: RecordData) => PREFIX + r.sessionId + "#" + r.instanceId;

function endpoint(row: RecordData): Endpoint {
  const { instanceId, dev, ino } = row;
  const address = addressOf(row);
  return { ...registration(row), vendor: "claude", transport: "uds", instanceId, address, dev, ino };
}

// This is evidence of path continuity, not a listener probe or same-UID authentication.
async function binding(path: string) {
  try {
    await checkParent(path);
    const s = await lstat(path, { bigint: true });
    if (!s.isSocket() || s.uid !== BigInt(process.geteuid!()) || (s.mode & PRIVATE_SOCKET_MASK) !== 0o600n) return;
    // Inodes can be recycled immediately after unlink.
    return { dev: String(s.dev), ino: String(s.ino), ctimeNs: String(s.ctimeNs) };
  } catch (e) {
    if (!isError(e, "ENOENT") && !isError(e, "ENOTDIR")) throw e;
  }
}

async function current(row: RecordData): Promise<boolean> {
  const s = await binding(row.socketPath);
  return s !== undefined && s.dev === row.dev && s.ino === row.ino && s.ctimeNs === row.ctimeNs;
}

export async function directory(dir: string, create = false) {
  checkPath(dir);
  await checkParent(dir);
  if (create) {
    try { await mkdir(dir, { mode: 0o700 }); }
    catch (e) { if (!isError(e, "EEXIST")) throw e; }
  }
  const s = await lstat(dir).catch((e: unknown) => {
    if (!create && isError(e, "ENOENT")) return;
    throw e;
  });
  if (!s) return false;
  if (!s.isDirectory() || s.uid !== process.geteuid!() || (s.mode & PERMISSIONS) !== 0o700) {
    throw new Error("Expected a private, owned registry directory (0700)");
  }
  return true;
}

function parse(text: string): RecordData[] {
  let rows: unknown;
  try { rows = JSON.parse(text); } catch { throw new Error("Malformed registry JSON"); }
  if (!Array.isArray(rows)) throw new Error("Invalid registry snapshot");
  const ids = new Set<string>();
  const sockets = new Set<string>();
  return rows.map((r) => {
    if (!r || Object.keys(r).some((key) => !FIELDS.has(key)) || !matches(r.instanceId, UUID)
      || !matches(r.dev, /^\d+$/) || !matches(r.ino, /^\d+$/)
      || !matches(r.ctimeNs, /^\d+$/)) throw new Error("Invalid registry record");
    const { instanceId, dev, ino, ctimeNs } = r;
    const key = dev + ":" + ino;
    if (ids.has(instanceId) || sockets.has(key)) throw new Error("Duplicate registry binding");
    ids.add(instanceId);
    sockets.add(key);
    return { ...registration(r), ...attempt(r), instanceId, dev, ino, ctimeNs };
  });
}

function checkFile(s: Stats) {
  if (!s.isFile() || s.nlink !== 1 || s.uid !== process.geteuid!() || (s.mode & PERMISSIONS) !== 0o600 || s.size > MAX_BYTES) {
    throw new Error("Unsafe registry file");
  }
}

async function stageExists(path: string) {
  const s = await lstat(path).catch((e: unknown) => {
    if (isError(e, "ENOENT")) return;
    throw e;
  });
  if (!s) return false;
  checkFile(s);
  return true;
}

async function read(dir: string): Promise<RecordData[]> {
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const file = await open(join(dir, SNAPSHOT), flags).catch((e: unknown) => {
    if (isError(e, "ENOENT")) return;
    throw e;
  });
  if (!file) return [];
  try {
    checkFile(await file.stat());
    return parse(await file.readFile("utf8"));
  } finally { await file.close(); }
}

async function interruptedRevoke(dir: string) {
  const markers = (await readdir(dir)).filter(name => name.startsWith(REVOKE));
  if (!markers.length) return;
  const address = markers[0].slice(REVOKE.length);
  checkAddress(address);
  if (markers.length !== 1 || !await stageExists(join(dir, markers[0]))) throw new Error("Unsafe revoke stage");
  return address;
}

async function publish(dir: string, lock: FileHandle, rows: RecordData[], exists: boolean, revoke?: string) {
  const register = join(dir, SNAPSHOT + ".register");
  const text = JSON.stringify(rows);
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error("Registry full");
  // The name pins the exact revoke even if killed before the first byte is written.
  const stage = revoke ? join(dir, REVOKE + revoke) : register;
  const flags = constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const file = await open(stage, exists ? flags : "wx", 0o600);
  try {
    checkFile(await file.stat());
    if (exists) await file.truncate();
    await file.writeFile(text);
    await file.sync();
  } finally { await file.close(); }
  if (revoke && await stageExists(register)) await unlink(register);
  await rename(stage, join(dir, SNAPSHOT));
  await lock.sync();
  if (revoke) forget(markerPath(dir, revoke.split("#")[1]));
}

type Intent = { revoke?: string; recovered?: RecordData };

async function locked<T>(dir: string, write: false | "register" | "channel" | "revoke", action: (rows: RecordData[], intent: Intent) => Promise<T>): Promise<T> {
  const lock = await lockDirectory(dir);
  try {
    const held = await lock.stat({ bigint: true });
    const currentDir = await lstat(dir, { bigint: true });
    if (held.dev !== currentDir.dev || held.ino !== currentDir.ino || held.uid !== BigInt(process.geteuid!())
      || (Number(held.mode) & PERMISSIONS) !== 0o700) throw new Error("Registry directory changed");
    const register = join(dir, SNAPSHOT + ".register");
    const pending = await interruptedRevoke(dir);
    const rows = await read(dir);
    const intent: Intent = {};
    if (pending) {
      // Only the marker name is durable intent. Its contents may be empty or torn.
      const index = rows.findIndex(row => addressOf(row) === pending);
      if (index !== -1) [intent.recovered] = rows.splice(index, 1);
      await publish(dir, lock, rows, true, pending);
    }
    if (!write && await stageExists(register)) throw new Error("Registry busy or interrupted update");
    const result = await action(rows, intent);
    if (!write) {
      if (await interruptedRevoke(dir) || await stageExists(register)) throw new Error("Registry busy or interrupted update");
      return result;
    }
    const registering = await stageExists(register);
    if (write === "revoke" && !intent.revoke && !registering) return result;
    const retired = write === "channel" ? await retireChannels(dir, rows) : [];
    await publish(dir, lock, rows, !intent.revoke && registering, intent.revoke);
    for (const path of retired) forget(path);
    return result;
  } finally { await lock.close(); }
}

export async function registerEndpoint(dir: string, input: ShareRequest, options?: { fresh: boolean }): Promise<Endpoint> {
  const data = { ...registration(input), ...attempt(input) };
  await directory(dir, true);
  return locked(dir, options?.fresh ? "channel" : "register", async (rows) => {
    const socket = await binding(data.socketPath);
    if (!socket) throw new Error("Expected a private, owned Unix socket");
    const existing = rows.find((r) => r.dev === socket.dev && r.ino === socket.ino && r.ctimeNs === socket.ctimeNs);
    if (existing && (existing.sessionId !== data.sessionId || existing.socketPath !== data.socketPath)) {
      throw new Error("Socket already registered to another endpoint");
    }
    if (data.attemptId && rows.some(r => r !== existing && r.attemptId === data.attemptId)) {
      throw new Error("Registration attempt already bound");
    }
    const row = { ...data, ...socket, attemptId: data.attemptId ?? existing?.attemptId, instanceId: options?.fresh ? randomUUID() : existing?.instanceId ?? randomUUID() };
    // Retire superseded bindings, without removing another live instance of the same session.
    const keep = rows.filter((r) => r.socketPath !== data.socketPath && !(r.dev === socket.dev && r.ino === socket.ino));
    if (options?.fresh) markOwner(dir, row.instanceId);
    rows.splice(0, rows.length, ...keep, row);
    return endpoint(row);
  });
}

export async function listEndpoints(dir: string): Promise<Endpoint[]> {
  if (!await directory(dir)) return [];
  return locked(dir, false, async (rows) => {
    const result: Endpoint[] = [];
    for (const row of rows) if (await current(row)) result.push(endpoint(row));
    return result;
  });
}

function checkAddress(address: string) {
  const [id, instance, extra] = address.split("#");
  if (!id.startsWith(PREFIX) || !matches(id.slice(PREFIX.length), UUID) || !matches(instance, UUID) || extra !== undefined) {
    throw new Error("Expected a fully qualified Claude instance address");
  }
}

/** Aliases are for lookup only. Pin the returned address, never the alias, for subsequent use. */
export async function resolveEndpoint(dir: string, target: string): Promise<Endpoint> {
  const alias = target.startsWith("@") ? target.slice(1) : undefined;
  if (alias === undefined) checkAddress(target);
  else if (!matches(alias, ALIAS)) throw new Error("Invalid alias");
  if (!await directory(dir)) throw new Error("Endpoint not found");
  return locked(dir, false, async (rows) => {
    const found = rows.filter((r) => alias === undefined ? addressOf(r) === target : r.alias === alias);
    if (!found.length) throw new Error("Endpoint not found");
    if (found.length !== 1) throw new Error("Ambiguous alias; select an exact address");
    if (!await current(found[0])) throw new Error("Stale endpoint binding");
    return endpoint(found[0]);
  });
}

export async function unregisterEndpoint(dir: string, target: string | (ShareRequest & { address?: string })): Promise<boolean> {
  if (typeof target === "string") checkAddress(target);
  else {
    registration(target);
    attempt(target);
    if (target.address !== undefined) checkAddress(target.address);
    if (!target.attemptId && !target.address) throw new Error("Expected an exact registration attempt or address");
  }
  if (!await directory(dir)) return false;
  return locked(dir, "revoke", async (rows, intent) => {
    const matchesTarget = (row: RecordData) => {
      if (typeof target === "string") return addressOf(row) === target;
      if (row.sessionId !== target.sessionId || row.socketPath !== target.socketPath) return false;
      return addressOf(row) === target.address || (target.attemptId !== undefined && row.attemptId === target.attemptId);
    };
    const index = rows.findIndex(matchesTarget);
    if (index === -1) return !!intent.recovered && matchesTarget(intent.recovered);
    intent.revoke = addressOf(rows[index]);
    rows.splice(index, 1);
    return true;
  });
}
