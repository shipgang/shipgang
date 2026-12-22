import { lstatSync, realpathSync } from "node:fs";
import type { Socket } from "node:net";
import { dirname } from "node:path";

const PERMISSIONS = 0o7777;
const LF = 10;

// Pin the private endpoint across launch and connect, before disclosing the nonce.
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
