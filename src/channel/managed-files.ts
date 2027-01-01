import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import {
  closeSync, constants, fchmodSync, fchownSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync,
  openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync, type BigIntStats,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isErrno } from "../platform/errno.ts";
import { LockBusy, lockDirectory } from "../platform/lock.ts";

export class EditError extends Error {}
export class StaleEdit extends EditError {
  constructor() { super("Instructions changed. Preview again before applying."); }
}
export class UnconfirmedEdit extends Error {
  readonly recovery?: string;
  constructor(path?: string) { super("Cannot confirm atomic edit"); this.recovery = path; }
}
export const MAX_BYTES = 1_048_576;
const PRIVATE_DIR = 0o700;
const PERMISSIONS = 0o7777n;
const OTHER_WRITE = 0o022n;
const UNSAFE_FILE = 0o7133n;
const OWNER_RW = 0o600n;

function identity(s: BigIntStats) {
  return [s.dev, s.ino, s.birthtimeNs, s.uid, s.gid, s.mode].join(":");
}

function version(s: BigIntStats) {
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.nlink, s.uid, s.gid, s.mode].join(":");
}

function directory(s: BigIntStats) {
  if (!s.isDirectory() || s.uid !== BigInt(process.geteuid!()) || (s.mode & OTHER_WRITE)) throw new Error();
  return identity(s);
}

function read(path: string, stat: BigIntStats) {
  if (!stat.isFile() || stat.nlink !== 1n || stat.uid !== BigInt(process.geteuid!())
    || (stat.mode & UNSAFE_FILE) || (stat.mode & OWNER_RW) !== OWNER_RW) throw new Error();
  if (stat.size > MAX_BYTES) throw new EditError("Instructions exceed the 1 MiB edit limit.");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const expected = version(stat);
    if (version(fstatSync(fd, { bigint: true })) !== expected) throw new StaleEdit();
    const data = Buffer.alloc(Number(stat.size));
    for (let offset = 0; offset < data.length;) {
      const count = readSync(fd, data, offset, data.length - offset, null);
      if (!count) throw new StaleEdit();
      offset += count;
    }
    if (version(fstatSync(fd, { bigint: true })) !== expected || version(lstatSync(path, { bigint: true })) !== expected) {
      throw new StaleEdit();
    }
    if (!isUtf8(data) || data.includes(0)) throw new EditError("Expected UTF-8 Markdown without NUL bytes.");
    return { version: expected, text: data.toString(), mode: Number(stat.mode & PERMISSIONS), gid: Number(stat.gid) };
  } finally { closeSync(fd); }
}

export function snapshot(home: string, path: string) {
  if (resolve(home) !== home || resolve(path) !== path || !path.startsWith(home + "/")
    || /[\p{Cc}\p{Cs}]/u.test(path)) throw new Error();
  const canonical = realpathSync.native(home);
  if (canonical !== home && !(process.platform === "darwin" && /^\/(tmp|var)\//.test(home) && canonical === "/private" + home)) {
    throw new Error();
  }
  let dir = home;
  const chain = [directory(lstatSync(home, { bigint: true }))];
  const parts = path.slice(home.length + 1).split("/").slice(0, -1);
  for (const part of parts) {
    const child = join(dir, part);
    const stat = lstatSync(child, { bigint: true, throwIfNoEntry: false });
    if (!stat) break;
    chain.push(directory(stat));
    dir = child;
  }
  const missing = parts.slice(chain.length - 1);
  const stat = missing.length ? undefined : lstatSync(path, { bigint: true, throwIfNoEntry: false });
  const content = stat ? read(path, stat) : { version: undefined, text: "" };
  return { dir, chain, missing, ...content };
}

type Snapshot = ReturnType<typeof snapshot>;

function write(path: string, text: string, file: Snapshot) {
  const fd = openSync(path, "wx", Number(OWNER_RW));
  try {
    try {
      writeFileSync(fd, text);
      if (file.version !== undefined) {
        if (fstatSync(fd).gid !== file.gid) fchownSync(fd, -1, file.gid);
        fchmodSync(fd, file.mode);
      } else fchmodSync(fd, Number(OWNER_RW));
      fsyncSync(fd);
    } finally { closeSync(fd); }
  } catch (error) {
    unlinkSync(path);
    throw error;
  }
}

export async function publish(home: string, path: string, file: Snapshot, next: string) {
  const lock = await lockDirectory(file.dir).catch(error => {
    if (error instanceof LockBusy) throw new EditError("Instructions are busy. Preview again before retrying.");
    throw error;
  });
  try {
    const id = directory(fstatSync(lock.fd, { bigint: true }));
    if (id !== file.chain.at(-1) || !isDeepStrictEqual(snapshot(home, path), file)) throw new StaleEdit();
    const dir = dirname(path);
    if (file.missing.length) {
      mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR });
      const created = snapshot(home, path);
      if (created.version || created.missing.length || file.chain.some((id, i) => created.chain[i] !== id)) throw new StaleEdit();
      file = created;
    }
    const backup = file.version ? join(dir, ".shipgang-" + randomUUID() + ".bak") : undefined;
    const stage = join(dir, ".shipgang-" + randomUUID() + ".tmp");
    if (backup) write(backup, file.text, file);
    try {
      if (backup) fsyncSync(lock.fd);
      write(stage, next, file);
      try {
        if (!isDeepStrictEqual(snapshot(home, path), file)) throw new StaleEdit();
        if (backup) renameSync(stage, path);
        else linkSync(stage, path);
      } catch (error) {
        unlinkSync(stage);
        if (isErrno(error, "EEXIST")) throw new StaleEdit();
        throw error;
      }
    } catch (error) {
      if (backup) unlinkSync(backup);
      throw error;
    }
    // From here on, a failure cannot mean “nothing changed”.
    try {
      if (!backup) unlinkSync(stage);
      const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { fsyncSync(fd); } finally { closeSync(fd); }
    } catch { throw new UnconfirmedEdit(backup); }
    return backup;
  } finally { await lock.close().catch(() => {}); }
}
