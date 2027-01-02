import { once } from "node:events";
import { chmodSync, lstatSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import type { Server, Socket } from "node:net";
import { basename, dirname, join } from "node:path";

const PERMISSIONS = 0o7777;
const LF = 10;

export function endpoint(path: string) {
  const dir = lstatSync(dirname(path), { bigint: true });
  const socket = lstatSync(path, { bigint: true });
  const uid = BigInt(process.geteuid!());
  if (realpathSync(path) !== path || !dir.isDirectory() || dir.uid !== uid || (Number(dir.mode) & PERMISSIONS) !== 0o700 ||
      !socket.isSocket() || socket.uid !== uid || (Number(socket.mode) & PERMISSIONS) !== 0o600 || socket.nlink !== 1n) {
    throw new Error("Unsafe worker endpoint");
  }
  return [dir.dev, dir.ino, socket.dev, socket.ino, socket.ctimeNs].join(".");
}

/** Listens beside the path, then takes it by rename, so nobody meets a socket that does not answer yet.
 * Both this and remove need the folder's lock: another process may be taking the same path. */
export async function publish(server: Server, path: string) {
  const beside = path + ".";
  // What a start that died in the middle left.
  for (const name of readdirSync(dirname(path))) if (name.startsWith(basename(beside))) rmSync(join(dirname(path), name), { force: true });
  server.listen(beside + process.pid);
  await once(server, "listening");
  chmodSync(beside + process.pid, 0o600);
  renameSync(beside + process.pid, path);
  const mark = () => {
    const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    return s && [s.dev, s.ino, s.ctimeNs].join(".");
  };
  const mine = mark();
  const own = () => mark() === mine;
  return { own, remove: () => { if (own()) rmSync(path); } };
}

export function frames(socket: Socket, limit: number, receive: (line: string) => void) {
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  let partial = "";
  let size = 0;
  socket.on("data", (data: Buffer) => {
    try {
      for (let from = 0; from < data.length && !socket.destroyed;) {
        const end = data.indexOf(LF, from);
        const part = data.subarray(from, end === -1 ? data.length : end);
        size += part.length;
        if (size > limit) return socket.destroy();
        partial += utf8.decode(part, { stream: end === -1 });
        if (end === -1) return;
        receive(partial);
        size = 0;
        partial = "";
        from = end + 1;
      }
    } catch { socket.destroy(); }
  });
}
