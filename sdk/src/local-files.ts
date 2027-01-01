// The folder ~/.shipgang/v1 and the checks a program makes there before it trusts a path in it.
import { chmod, link, lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomHex, sha256Hex, ShipGangError, isRecord } from "./protocol.ts";

export const SOCKET_NAME = /^[\da-f]{16}\.sock$/;
const TEMP_NAME = /^[\da-f]{16}\.new$/;
// Longer than any start takes from listen to rename, so only what a crash left behind goes.
const TEMP_STALE_MS = 60_000;
export const RECEIVER_ID = /^[\da-f]{32}$/;
const KEY = /^[\da-f]{64}$/;
// sun_path is 108 bytes on Linux and 104 on macOS, the closing zero included. Linux cuts a longer path without an error.
const PATH_MAX = process.platform === "linux" ? 107 : 103;

export interface Identity { dev: bigint; ino: bigint; ctime: bigint }

const uid = () => process.getuid?.() ?? -1;
const codeIs = (e: unknown, code: string) => e instanceof Error && "code" in e && e.code === code;
export const isGone = (e: unknown) => codeIs(e, "ENOENT");
const refuse = (path: string, rule: string) => new ShipGangError("unavailable", path + " " + rule);

export const same = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino && a.ctime === b.ctime;

export function folderOf(home = homedir()): string {
  const dir = join(home, ".shipgang", "v1");
  const longest = Buffer.byteLength(join(dir, "0".repeat(16) + ".sock"));
  if (longest > PATH_MAX) {
    const room = PATH_MAX - (longest - Buffer.byteLength(home));
    throw refuse(dir, "is too long for a socket: this system allows a home folder of at most " + room + " bytes");
  }
  return dir;
}

async function ownFolder(path: string, exact: boolean) {
  const s = await lstat(path, { bigint: true });
  const mode = Number(s.mode) & 0o777;
  if (!s.isDirectory() || Number(s.uid) !== uid()) throw refuse(path, "is not a folder of this user");
  // Whoever may write the parent can swap the folder for one of their own.
  if (exact ? mode !== 0o700 : (mode & 0o022) !== 0) throw refuse(path, "must have mode " + (exact ? "0700" : "without write for others"));
}

export async function checkFolder(dir: string): Promise<void> {
  await ownFolder(dirname(dir), false);
  await ownFolder(dir, true);
}

export async function makeFolder(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await checkFolder(dir);
}

export async function socketIdentity(path: string): Promise<Identity> {
  const s = await lstat(path, { bigint: true });
  const ours = s.isSocket() && Number(s.uid) === uid() && (Number(s.mode) & 0o777) === 0o600 && s.nlink === 1n;
  if (!ours) throw refuse(path, "is not a socket of this user with mode 0600");
  return { dev: s.dev, ino: s.ino, ctime: s.ctimeNs };
}

// Deletes the path only if it is still the socket that was looked at, so a new receiver under that name stays.
export async function unlinkIf(path: string, seen: Identity): Promise<void> {
  const now = await socketIdentity(path).catch(() => undefined);
  if (now && same(now, seen)) await rm(path, { force: true });
}

export async function sweepTemps(dir: string): Promise<void> {
  const old = Date.now() - TEMP_STALE_MS;
  await Promise.all((await readdir(dir)).filter(name => TEMP_NAME.test(name)).map(async file => {
    const path = join(dir, file);
    const s = await lstat(path).catch(() => undefined);
    if (s?.isSocket() && s.uid === uid() && s.mtimeMs < old) await rm(path, { force: true });
  }));
}

export async function publishSocket(temp: string, final: string): Promise<Identity> {
  await chmod(temp, 0o600);
  await rename(temp, final);
  return socketIdentity(final);
}

// Keys are kept per app: the app's name is hashed so any name makes a safe folder name.
const keysFolder = async (dir: string, app: string) => join(dir, "keys", (await sha256Hex(app)).slice(0, 32));

// One membership per relay for every app of this account, as the relay counts machines, not apps.
export const relayPath = (dir: string, pinHash: string) => join(dir, "relays", pinHash + ".json");
const PIN_HASH_HEX = 32;
export const pinHash = async (pin: string) => (await sha256Hex(pin)).slice(0, PIN_HASH_HEX);

export async function readSecret(path: string): Promise<string | undefined> {
  // The folder keeps other users out, so it is checked as well as the file.
  try {
    await ownFolder(dirname(path), true);
  } catch (e) {
    if (isGone(e)) return undefined;
    throw e;
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch((e: unknown) => {
    if (isGone(e)) return undefined;
    throw e;
  });
  if (!handle) return undefined;
  try {
    const s = await handle.stat();
    if (!s.isFile() || s.uid !== uid() || (s.mode & 0o777) !== 0o600) throw refuse(path, "is not a file of this user with mode 0600");
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

// Read as OpenSSH reads a key (authfile.c): a link is followed, as dotfiles and secret mounts use them, and the file
// opened is checked. Copied with scp, one of this user arrives 0644 and is set to 0600; another owner's is read as it is.
export async function readJoinFile(path: string): Promise<string | undefined> {
  const handle = await open(path, constants.O_RDONLY).catch((e: unknown) => {
    if (isGone(e)) return undefined;
    throw e;
  });
  if (!handle) return undefined;
  try {
    const s = await handle.stat();
    if (!s.isFile()) throw refuse(path, "is not a file");
    if (s.uid === uid() && (s.mode & 0o077) !== 0) {
      await handle.chmod(0o600).catch((e: unknown) => {
        throw refuse(path, "is open to other users and could not be set to 0600 (" + (e instanceof Error ? e.message : String(e)) + "); set it with chmod 600");
      });
    }
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

async function tempSecret(path: string, text: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await ownFolder(dirname(dirname(path)), true);
  await ownFolder(dirname(path), true);
  const temp = join(dirname(path), randomHex(8) + ".tmp");
  const handle = await open(temp, "wx", 0o600);
  try {
    await handle.chmod(0o600);
    await handle.writeFile(text);
    await handle.sync();
  } catch (e) {
    // What was written of it is part of a key.
    await rm(temp, { force: true });
    throw e;
  } finally {
    await handle.close();
  }
  return temp;
}

export async function writeSecret(path: string, text: string): Promise<void> {
  const temp = await tempSecret(path, text);
  await rename(temp, path).catch(async (e: unknown) => {
    await rm(temp, { force: true });
    throw e;
  });
}

// Two processes that start at once end with one file: the second reads the first one's instead of writing its own.
export async function createSecret(path: string, text: string): Promise<string> {
  const temp = await tempSecret(path, text);
  try {
    await link(temp, path);
    return text;
  } catch (e) {
    if (!codeIs(e, "EEXIST")) throw e;
    const there = await readSecret(path);
    if (there === undefined) throw refuse(path, "was deleted while it was made");
    return there;
  } finally {
    await rm(temp, { force: true });
  }
}

async function keyFile(dir: string, app: string, receiver: string): Promise<string> {
  if (!RECEIVER_ID.test(receiver)) throw new ShipGangError("invalid", "a receiver id is 32 hex digits");
  return join(await keysFolder(dir, app), receiver + ".key");
}

// The receiver's name and socket are kept with the key: a socket that stops answering does not tell its name.
export interface Pairing { key: string; name: string; socket: string }

function parsePairing(path: string, text: string): Pairing {
  const p: unknown = JSON.parse(text);
  if (!isRecord(p) || typeof p.key !== "string" || !KEY.test(p.key) || typeof p.name !== "string" || typeof p.socket !== "string") {
    throw refuse(path, "does not hold a pairing");
  }
  return { key: p.key, name: p.name, socket: p.socket };
}

export async function readPairing(dir: string, app: string, receiver: string): Promise<Pairing | undefined> {
  const path = await keyFile(dir, app, receiver);
  const text = await readSecret(path);
  return text === undefined ? undefined : parsePairing(path, text);
}

export async function writePairing(dir: string, app: string, receiver: string, pairing: Pairing): Promise<void> {
  await writeSecret(await keyFile(dir, app, receiver), JSON.stringify(pairing));
}

// Paired receivers' names by the socket each last answered on.
export async function pairedNames(dir: string, app: string): Promise<Map<string, string>> {
  const folder = await keysFolder(dir, app);
  const files = await readdir(folder).catch((e: unknown) => {
    if (isGone(e)) return [];
    throw e;
  });
  const read = async (file: string) => {
    const path = join(folder, file);
    try {
      const text = await readSecret(path);
      return text === undefined ? undefined : parsePairing(path, text);
    } catch {
      return undefined;
    }
  };
  const pairings = await Promise.all(files.filter(file => file.endsWith(".key")).map(read));
  return new Map(pairings.filter(p => p !== undefined).map(p => [p.socket, p.name]));
}

// Another process of this app may have paired again after the key was refused: that key is kept and returned.
export async function dropKey(dir: string, app: string, receiver: string, refused: string | undefined): Promise<string | undefined> {
  const found = await readPairing(dir, app, receiver).catch(() => undefined);
  if (found && found.key !== refused) return found.key;
  await rm(await keyFile(dir, app, receiver), { force: true });
  return undefined;
}
