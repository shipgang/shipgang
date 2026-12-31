import { randomUUID } from "node:crypto";
import { constants, watch } from "node:fs";
import { open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { UUID } from "../../plugin/shared/channel.ts";
import { directory } from "../messaging/registry.ts";
import { lockDirectory } from "../platform/lock.ts";
import { isErrno } from "../platform/errno.ts";

// The host store holds consent. This generation can only invalidate it, including in other processes.
const FILE = "local.epoch";
const MODE = 0o7777;
const LENGTH = 36;
async function read(dir: string) {
  const file = await open(join(dir, FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = await file.stat();
    if (!s.isFile() || s.nlink !== 1 || s.uid !== process.geteuid!() || (s.mode & MODE) !== 0o600 || s.size !== LENGTH) {
      throw new Error("Unsafe Local generation");
    }
    const epoch = await file.readFile("utf8");
    if (!UUID.test(epoch)) throw new Error("Invalid Local generation");
    return epoch;
  } finally { await file.close(); }
}

export async function currentEpoch(dir: string, expected: unknown) {
  return typeof expected === "string" && UUID.test(expected) && await directory(dir) && await read(dir) === expected;
}

function existingEpoch(dir: string) {
  return read(dir).catch((error: unknown) => {
    if (!isErrno(error, "ENOENT")) throw error;
  });
}

export async function localEpoch(dir: string, revoke?: string) {
  await directory(dir, true);
  if (revoke === undefined) {
    const existing = await existingEpoch(dir);
    if (existing) return existing;
  }
  const lock = await lockDirectory(dir);
  try {
    const existing = await existingEpoch(dir);
    if (revoke === undefined && existing) return existing;
    if (revoke !== existing) throw new Error("Local generation changed");
    const epoch = randomUUID();
    const stage = join(dir, FILE + "." + randomUUID());
    const file = await open(stage, "wx", 0o600);
    try {
      try { await file.writeFile(epoch); await file.sync(); }
      finally { await file.close(); }
      await rename(stage, join(dir, FILE));
      await lock.sync();
    } catch (error) { await unlink(stage).catch(() => {}); throw error; }
    return epoch;
  } finally { await lock.close(); }
}

// File events only accelerate idle cleanup. Requests and the child heartbeat independently recheck.
export function watchEpoch(dir: string, check: () => void) {
  const watcher = watch(join(dir, FILE), { persistent: false }, check);
  watcher.on("error", check);
  return watcher;
}
