import { randomUUID } from "node:crypto";
import { closeSync, constants, copyFileSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, type BigIntStats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { LockBusy, lockDirectory } from "../platform/lock.ts";
import { trustedParent } from "../messaging/home.ts";
import { isErrno } from "../platform/errno.ts";

export type Storage = {
  db: DatabaseSync;
  locked: boolean;
  verify: () => BigIntStats;
  backup: () => void;
  close: () => Promise<void>;
};

const SLUG = /^[a-z][a-z0-9-]{0,47}$/;
const PERMISSIONS = 0o7777n;
const DIRECTORY = 0o700;
const FILE = 0o600;
const LEGACY_HOME = 0o755n;
const BUSY_MS = 50;
const READER_BUSY_MS = 1;
const SNAPSHOT_BUDGET_MS = 200;
const SQLITE_BUSY = 5;
const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;
const PRIMARY_CODE = 0xff;
const JOURNAL = "INCOMPLETE: A board journal remains. Keep the folder and choose another board name.";
const CORRUPT = "CORRUPT: invalid board database. Restore a known-good backup.";

function checkParent(root: string) {
  let parent = dirname(root);
  while (!lstatSync(parent, { throwIfNoEntry: false })) parent = dirname(parent);
  const canonical = realpathSync.native(parent);
  if (trustedParent(parent, canonical)) return;
  throw new Error("UNSAFE: symlinked board home ancestor");
}

function check(s: BigIntStats, mode: number, expected?: BigIntStats, home = false) {
  const valid = mode === DIRECTORY ? s.isDirectory() : s.isFile() && s.nlink === 1n;
  const actual = s.mode & PERMISSIONS;
  const allowed = actual === BigInt(mode) || (home && actual === LEGACY_HOME);
  if (!valid || s.uid !== BigInt(process.geteuid!()) || !allowed) {
    if (home) throw new Error("UNSAFE: check SHIPGANG_HOME ownership and permissions (0700 or 0755). No changes made.");
    throw new Error("UNSAFE: expected private, owned board directories (0700) and files (0600)");
  }
  if (expected && (s.dev !== expected.dev || s.ino !== expected.ino)) {
    throw new Error("CHANGED: board storage replaced. Close and reopen the board.");
  }
  return s;
}

function exists() {
  return Object.assign(new Error("EXISTS: board name in use. Try Start board or choose a new name. Nothing overwritten."), { code: "EEXIST" });
}

function directories(root: string, dir: string, create: boolean) {
  checkParent(root);
  const paths = [root, dirname(dir), dir];
  const identities = paths.map(path => {
    if (create) {
      try { mkdirSync(path, { mode: DIRECTORY, recursive: path !== dir }); }
      catch (error) {
        if (path !== dir || !isErrno(error, "EEXIST")) throw error;
      }
    }
    return check(lstatSync(path, { bigint: true }), DIRECTORY, undefined, path === root);
  });
  return (lock?: FileHandle) => {
    checkParent(root);
    paths.forEach((path, i) => check(lstatSync(path, { bigint: true }), DIRECTORY, identities[i], path === root));
    if (lock) check(fstatSync(lock.fd, { bigint: true }), DIRECTORY, identities.at(-1));
  };
}

function checkSidecars(path: string) {
  const options = { bigint: true, throwIfNoEntry: false } as const;
  let journal = lstatSync(path + "-journal", options);
  // SQLite can unlink its DELETE journal during lstat. Recheck the name, not the vanished inode.
  if (journal?.nlink === 0n) journal = lstatSync(path + "-journal", options);
  if (journal) check(journal, FILE);
  if (lstatSync(path + "-wal", options) || lstatSync(path + "-shm", options)) {
    throw new Error("UNSAFE: unexpected WAL files. Recover the board offline.");
  }
}

function newFile(path: string) {
  // Never open/close a raw fd on an existing DB: POSIX close can drop SQLite's locks.
  const fd = openSync(path, "wx", FILE);
  try { return check(fstatSync(fd, { bigint: true }), FILE); }
  finally { closeSync(fd); }
}

// Long SQLite backoffs repeatedly miss the narrow shared-lock window between durable commits.
function readSnapshot<T>(run: () => T): T {
  const until = performance.now() + SNAPSHOT_BUDGET_MS;
  for (;;) {
    try { return run(); }
    catch (error) {
      if (!(error instanceof Error && "errcode" in error && error.errcode === SQLITE_BUSY) || performance.now() >= until) throw error;
    }
  }
}

export function transaction<T>(storage: Storage, write: boolean, run: (db: DatabaseSync) => T) {
  if (!storage.locked && !write) return readSnapshot(() => transactionOnce(storage, false, run));
  return transactionOnce(storage, write, run);
}

function transactionOnce<T>(storage: Storage, write: boolean, run: (db: DatabaseSync) => T) {
  storage.verify();
  const db = storage.db;
  db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
  try {
    const result = run(db);
    if (write) storage.verify();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* SQLite can roll back failed commits itself. */ }
    throw error;
  }
}

function configure(db: DatabaseSync, create: boolean, reader: boolean) {
  db.exec(
    `PRAGMA busy_timeout=${reader ? READER_BUSY_MS : BUSY_MS}; PRAGMA trusted_schema=OFF;
     PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;`,
  );
  if (process.platform === "darwin") db.exec("PRAGMA fullfsync=ON");
  // Changing journal mode can write to disk even before takeover is confirmed.
  if (db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "delete") {
    throw new Error("UNSAFE: expected DELETE journal mode. Recover the board offline.");
  }
  // Materialize a valid empty header so a truncated file is never mistaken for a new board.
  if (create) db.exec("PRAGMA user_version=0");
  else if (db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") throw new Error(CORRUPT);
}

async function acquire(dir: string, create: boolean) {
  try { return await lockDirectory(dir); }
  catch (error) {
    if (!(error instanceof LockBusy)) throw error;
    if (create) throw exists();
  }
}

export function boardExists(root: string, board: string) {
  return lstatSync(join(root, "teams", board), { throwIfNoEntry: false }) !== undefined;
}

export async function openStorage(root: string, board: string, create: boolean): Promise<Storage> {
  if (typeof board !== "string" || !SLUG.test(board)) throw new Error("INVALID: expected a lowercase board slug");
  if (!isAbsolute(root) || resolve(root) !== root || /\p{Cc}/u.test(root)) {
    throw new Error("INVALID: expected a normalized absolute board home");
  }
  if (process.platform !== "darwin" && process.platform !== "linux") throw new Error("UNSUPPORTED: board locking unavailable");
  const { DatabaseSync } = await import("node:sqlite").catch(() => {
    throw new Error("UNAVAILABLE: Team requires node:sqlite. Use Node 22.18 or newer.");
  });
  const dir = join(root, "teams", board);
  const path = join(dir, "board.sqlite");
  const verifyDirectories = directories(root, dir, create);
  const lock = await acquire(dir, create);
  let connection: DatabaseSync | undefined;
  try {
    verifyDirectories(lock);
    const file = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    const existing = file && check(file, FILE);
    const journal = lstatSync(path + "-journal", { throwIfNoEntry: false });
    if (journal && !existing?.size) throw new Error(JOURNAL);
    if (!create && !existing?.size) {
      throw Object.assign(new Error("INCOMPLETE: board database missing or empty. For an interrupted setup, use Create board. Otherwise restore offline."), { code: "ENOENT" });
    }
    // Only resume an interrupted create under the writer lock. Never reset a schema or discard a sidecar.
    if (create && readdirSync(dir).some(name => name !== "board.sqlite")) throw exists();
    const identity = existing ?? newFile(path);
    let initialized = !create;
    let closing: Promise<void> | undefined;
    function verify() {
      if (closing || connection?.isOpen === false) throw new Error("CLOSED: board storage closed");
      verifyDirectories(lock);
      const current = check(lstatSync(path, { bigint: true }), FILE, identity);
      if (initialized && !current.size) throw new Error(CORRUPT);
      checkSidecars(path);
      return current;
    }
    verify();
    const url = pathToFileURL(path).href + (lock ? "?mode=rw" : "?mode=ro");
    const db = new DatabaseSync(url, { readOnly: !lock });
    connection = db;
    verify();
    if (create && existing?.size && (db.prepare("PRAGMA user_version").get()?.user_version !== 0
      || db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get())) throw exists();
    if (lock) configure(db, create, false);
    else readSnapshot(() => configure(db, false, true));
    // SQLite recovers hot journals, but a kill before the first commit can leave a cold one.
    if (journal && lock && lstatSync(path + "-journal", { throwIfNoEntry: false })
      && !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) throw new Error(JOURNAL);
    initialized = true;
    verify();
    return {
      db, locked: !!lock, verify,
      backup() {
        if (!lock) throw new Error("READ_ONLY: another session owns this board");
        // The directory lock excludes writers. Copy outside a transaction: closing a raw fd can drop SQLite locks.
        const original = verify();
        const dest = join(dir, "before-attach-" + randomUUID() + ".sqlite");
        try {
          copyFileSync(path, dest, constants.COPYFILE_EXCL);
          const fd = openSync(dest, constants.O_RDWR | constants.O_NOFOLLOW);
          try {
            const copy = check(fstatSync(fd, { bigint: true }), FILE);
            if (copy.size !== original.size) throw new Error("Incomplete copy");
            fsyncSync(fd);
            const saved = new DatabaseSync(pathToFileURL(dest).href + "?mode=ro", { readOnly: true });
            try { configure(saved, false, true); } finally { saved.close(); }
            check(lstatSync(dest, { bigint: true }), FILE, copy);
            fsyncSync(lock.fd);
          } finally { closeSync(fd); }
        } catch (cause) {
          throw new Error("BACKUP: could not verify a private copy. Board unchanged.", { cause });
        }
      },
      async close() {
        if (!closing) {
          if (db.isOpen) db.close();
          closing = lock?.close() ?? Promise.resolve();
        }
        await closing;
      },
    };
  } catch (error) {
    try { connection?.close(); }
    finally { await lock?.close(); }
    if (error instanceof Error && "errcode" in error && typeof error.errcode === "number") {
      const code = error.errcode & PRIMARY_CODE;
      if (code === SQLITE_CORRUPT || code === SQLITE_NOTADB) throw new Error(CORRUPT);
    }
    throw error;
  }
}
