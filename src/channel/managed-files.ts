import { isUtf8 } from "node:buffer";
import childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type BigIntStats,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { LockBusy, lockDirectory } from "../platform/lock.ts";

export class EditError extends Error {}
export class StaleEdit extends EditError {
  constructor() { super("Instructions changed. Preview again before applying."); }
}
export class UnavailableEdit extends EditError {
  constructor() { super("System Python 3 or atomic file operations unavailable. No edit was made."); }
}
export class UnconfirmedEdit extends Error {
  readonly recovery?: string;
  constructor(path?: string) { super("Cannot confirm atomic edit"); this.recovery = path; }
}
export const MAX_BYTES = 1_048_576;
const TIMEOUT_MS = 3000;
const OTHER_WRITE = 0o022n;
const UNSAFE_FILE = 0o7133n;
const OWNER_RW = 0o600n;
const UNAVAILABLE = 69;
const REJECTED = 70;
const STALE = 71;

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
    return { version: expected, text: data.toString() };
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

// Apple's /usr/bin/python3 is a developer-tools shim that can request installation.
function runtime() {
  if (process.platform === "linux") return "/usr/bin/python3";
  for (const root of ["/Library/Developer/CommandLineTools", "/Applications/Xcode.app/Contents/Developer"]) {
    try {
      const python = realpathSync.native(join(root, "usr/bin/python3"));
      if (!python.startsWith(root + "/Library/Frameworks/Python3.framework/")) continue;
      const info = lstatSync(python, { bigint: true });
      if (!info.isFile() || info.uid !== 0n || (info.mode & OTHER_WRITE)) continue;
      accessSync(python, constants.X_OK);
      return python;
    } catch { /* A machine can have either or neither toolchain. */ }
  }
  throw new UnavailableEdit();
}

// Node's rename can destroy a racing editor's replacement. Exchange instead, keeping the
// actual displaced inode as recovery. All writes are relative to the pinned directory fd.
const PUBLISH = String.raw`
import sys
try:
    import ctypes, json, os, stat
    libc = ctypes.CDLL(None)
    if sys.platform == 'darwin':
        rename, exclusive = libc.renameatx_np, 4  # RENAME_EXCL
    else:
        rename, exclusive = libc.renameat2, 1  # RENAME_NOREPLACE
except Exception:
    sys.exit(${UNAVAILABLE})
exchange = 2  # RENAME_SWAP / RENAME_EXCHANGE

class Stale(Exception):
    pass

def info(path):
    return os.stat(path, dir_fd=d, follow_symlinks=False)

def version(s):
    return ':'.join(map(str, (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns,
                              s.st_nlink, s.st_uid, s.st_gid, s.st_mode)))

try:
    p = json.load(sys.stdin.buffer)
    d, name, stage = 3, p['name'], p['stage']
    os.umask(0o077)
    for part in p['missing']:
        os.mkdir(part, 0o700, dir_fd=d)
        os.fsync(d)
        d = os.open(part, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=d)
        parent = os.fstat(d)
        if parent.st_uid != os.geteuid() or stat.S_IMODE(parent.st_mode) != 0o700:
            raise Stale()

    replace = 'version' in p
    if replace:
        if version(info(name)) != p['version']:
            raise Stale()
        old = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=d)
        before = os.fstat(old)
        if version(before) != p['version'] or os.pread(old, before.st_size + 1, 0) != p['before'].encode('utf-8'):
            raise Stale()

    fd = os.open(stage, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=d)
    new = os.fstat(fd)
    try:
        with os.fdopen(fd, 'wb', closefd=False) as out:
            out.write(p['next'].encode('utf-8'))
        if replace:
            if before.st_gid != new.st_gid:
                os.fchown(fd, -1, before.st_gid)
            os.fchmod(fd, stat.S_IMODE(before.st_mode))
        os.fsync(fd)
        os.fsync(d)
        if not os.path.samestat(new, info(stage)) or info(stage).st_nlink != 1:
            raise Stale()
        if replace and version(info(name)) != p['version']:
            raise Stale()
        if rename(d, os.fsencode(stage), d, os.fsencode(name), exchange if replace else exclusive):
            raise OSError()
    except Exception:
        if os.path.samestat(new, info(stage)):
            os.unlink(stage, dir_fd=d)
        raise
except Stale:
    sys.exit(${STALE})
except Exception:
    sys.exit(${REJECTED})

# Only failures before publication can claim that the target was not changed.
os.fsync(d)
if replace:
    if not os.path.samestat(before, info(stage)) or os.fstat(old).st_nlink != 1:
        sys.exit(1)
    os.fchmod(old, 0o600)
    os.fsync(old)
`;

function commit(fd: number, input: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(runtime(), ["-I", "-S", "-B", "-c", PUBLISH], {
      cwd: "/", env: {}, stdio: ["pipe", "ignore", "ignore", fd], timeout: TIMEOUT_MS, killSignal: "SIGKILL",
    });
    let started = false;
    child.once("spawn", () => { started = true; });
    child.once("error", () => {
      if (!started) reject(new UnavailableEdit());
    });
    child.once("close", code => {
      if (code === UNAVAILABLE) reject(new UnavailableEdit());
      else if (code === STALE) reject(new StaleEdit());
      else if (code === REJECTED) reject(new EditError("Failed before saving the instructions. Check permissions and disk space."));
      else resolve(code === 0);
    });
    child.stdin!.on("error", () => {});
    child.stdin!.end(input);
  });
}

function recovery(home: string, path: string, backup: string, file: Snapshot, next: string) {
  try {
    const saved = snapshot(home, backup);
    // A killed writer can leave the unpublished stage at the same name.
    if (!saved.version || saved.text === next) return;
    if (saved.text === file.text || snapshot(home, path).text === next) return backup;
  } catch { /* No verified recovery path to display. */ }
}

export async function publish(home: string, path: string, file: Snapshot, next: string) {
  const lock = await lockDirectory(file.dir).catch(error => {
    if (error instanceof LockBusy) throw new EditError("Instructions are busy. Preview again before retrying.");
    throw error;
  });
  try {
    const id = directory(fstatSync(lock.fd, { bigint: true }));
    if (id !== file.chain.at(-1) || !isDeepStrictEqual(snapshot(home, path), file)) throw new StaleEdit();
    const stage = ".shipgang-" + randomUUID() + ".bak";
    const backup = join(dirname(path), stage);
    const ok = await commit(lock.fd, JSON.stringify({
      name: basename(path), stage, missing: file.missing, version: file.version, before: file.text, next,
    }));
    try {
      if (!ok || snapshot(home, path).text !== next || (file.version && snapshot(home, backup).text !== file.text)) {
        throw new Error();
      }
    } catch {
      throw new UnconfirmedEdit(file.version ? recovery(home, path, backup, file, next) : undefined);
    }
    return file.version ? backup : undefined;
  } finally { await lock.close().catch(() => {}); }
}
