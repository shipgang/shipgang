// The locks that let one live session hold a name, and one live receiver an id.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rmdir, stat, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { findReceivers } from "../../sdk/src/local-client.ts";
import { isErrno } from "../platform/errno.ts";
import { lockDirectory, LockBusy } from "../platform/lock.ts";

const HOLDER_HEX = 32;

export const holderOf = (project: string, name: string) => createHash("sha256").update(project + "\0" + name).digest("hex").slice(0, HOLDER_HEX);

// A held directory lock is released by the system when its process ends, even on SIGKILL.
// A receiver of the same id that ends removes its folder, maybe between our mkdir and our lock: then the path is free, and one more try takes it.
export async function hold(dir: string, holder: string, kind = "holders", again = true): Promise<FileHandle | undefined> {
  const path = join(dir, kind, holder);
  await mkdir(path, { recursive: true, mode: 0o700 });
  const lock = await lockDirectory(path, 0).catch((e: unknown) => {
    if (e instanceof LockBusy) return undefined;
    if (again && isErrno(e, "ENOENT")) return null;
    throw e;
  });
  if (lock === null) return hold(dir, holder, kind, false);
  if (!lock) return;
  // A directory removed between our open and our lock is no longer the one others find at this path.
  const [held, now] = await Promise.all([lock.stat(), stat(path).catch(() => undefined)]);
  if (now?.ino === held.ino && now.dev === held.dev) return lock;
  await lock.close();
  if (again) return hold(dir, holder, kind, false);
}

// Removed while still locked, so a start that opened it meanwhile finds it busy, and one after makes it anew.
export async function letGo(dir: string, id: string, lock: FileHandle) {
  await rmdir(join(dir, "receivers", id)).catch(() => {});
  await lock.close();
}

// Holds one name while a session that does not listen under it edits its stored pairings.
export async function holdName(dir: string, project: string, name: string) {
  return hold(dir, holderOf(project, name));
}

// Which of these names a live session of this project listens under now.
export async function heldNames(dir: string, project: string, names: string[]): Promise<string[]> {
  const held: string[] = [];
  for (const name of names) {
    // oxlint-disable-next-line no-await-in-loop -- each lock is taken and given back before the next
    const lock = await hold(dir, holderOf(project, name));
    if (lock) await lock.close();
    else held.push(name);
  }
  return held;
}

// Names are per project, as their locks are; a receiver that says no folder, such as an older version, counts everywhere.
async function liveNames(dir: string, project: string) {
  const { receivers } = await findReceivers({ name: "ShipGang", home: dirname(dir) });
  return new Set(receivers.filter(r => r.hello.folder === undefined || r.hello.folder === project).map(r => r.hello.name));
}

// Also a name a live receiver answers to without holding it, such as one of an older version.
export async function takenNames(dir: string, project: string, names: string[]): Promise<string[]> {
  const [held, live] = await Promise.all([heldNames(dir, project, names), liveNames(dir, project)]);
  return names.filter(name => held.includes(name) || live.has(name));
}

// The first of these names no live session answers to; parallel starts serialise on the name's lock.
export async function firstFree(dir: string, project: string, names: string[]) {
  const live = await liveNames(dir, project);
  for (const name of names.filter(n => !live.has(n))) {
    // oxlint-disable-next-line no-await-in-loop -- the first lock taken wins
    const lock = await hold(dir, holderOf(project, name));
    if (lock) return { name, lock };
  }
}

// An id two live receivers share would deliver one's questions to the other, as with a session open in two terminals.
export async function ownId(dir: string, wanted: string) {
  const lock = await hold(dir, wanted, "receivers");
  if (lock) return { receiver: wanted, lock };
  const receiver = randomUUID().replaceAll("-", "");
  return { receiver, lock: await hold(dir, receiver, "receivers") };
}
