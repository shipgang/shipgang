import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { isErrno } from "./errno.ts";

const FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
// Darwin sys/fcntl.h; Node accepts numeric open flags but doesn't export O_EXLOCK.
const DARWIN_EXLOCK = 0x20;
const LOCK_DELAY_MS = 10;
// Several terminals opened at once on a slow machine take turns; half a second was too short for three.
const LOCK_TIMEOUT_MS = 2000;
const MS_PER_SECOND = 1000;

// flock(2) belongs to the open file description shared with fd 3, not the helper process.
export class LockBusy extends Error {}

function linuxLock(fd: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const wait = String(timeoutMs / MS_PER_SECOND);
    const child = spawn("/usr/bin/flock", ["-x", "-w", wait, "3"], {
      stdio: ["ignore", "ignore", "ignore", fd], env: {},
    });
    child.once("error", reject);
    child.once("exit", code => {
      if (code === 0) resolve();
      else if (code === 1) reject(new LockBusy("Registry busy"));
      else reject(new Error("Registry locking unavailable"));
    });
  });
}

// The directory survives snapshot replacement. Closing its last descriptor releases the lock, even on SIGKILL.
export async function lockDirectory(dir: string, timeoutMs = LOCK_TIMEOUT_MS) {
  if (process.platform === "linux") {
    const file = await open(dir, FLAGS);
    try {
      await linuxLock(file.fd, timeoutMs);
      return file;
    } catch (e) {
      await file.close();
      throw e;
    }
  }
  if (process.platform !== "darwin") throw new Error("Registry locking unavailable");
  for (let waited = 0; ; waited += LOCK_DELAY_MS) {
    try { return await open(dir, FLAGS | DARWIN_EXLOCK); }
    catch (e) {
      if (!isErrno(e, "EAGAIN")) throw e;
      if (waited >= timeoutMs) throw new LockBusy("Registry busy");
      await delay(LOCK_DELAY_MS);
    }
  }
}
