import { lstatSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { CODE, UUID } from "../../shared/channel.ts";
import { endpoint } from "../platform/ipc.ts";

const PERMISSIONS = 0o7777;
const PROBE_MS = 100;
export const markerPath = (dir: string, id: string) => join(dir, "owner!" + process.pid + "!" + id);

// Keep the registry readable by older helpers. The host inbox belongs to Claude, not the channel process.
export function markOwner(dir: string, id: string) {
  const path = markerPath(dir, id);
  writeFileSync(path, "", { flag: "wx", mode: 0o600 });
  return path;
}

export function forget(path: string) {
  try { unlinkSync(path); } catch { /* A later registration can retry cleanup. */ }
}

function gone(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

// A shared home can expose sockets whose PIDs are invisible in this namespace.
function refused(path: string) {
  return new Promise<boolean>(resolve => {
    const socket = connect(path);
    function finish(dead: boolean) {
      socket.destroy();
      resolve(dead);
    }
    socket.once("connect", () => finish(false));
    socket.once("error", error => finish((error as NodeJS.ErrnoException).code === "ECONNREFUSED"));
    socket.setTimeout(PROBE_MS, () => finish(false));
  });
}

// Called under the registry lock. Keep row markers until the new snapshot is durable.
export async function retireChannels(dir: string, rows: { instanceId: string }[]) {
  const retired: string[] = [];
  const registrations: { path: string; pid: string; id: string }[] = [];
  const keep = new Set<string>();
  const root = realpathSync(dir);
  for (const name of readdirSync(root)) {
    if (!name.startsWith("owner!")) continue;
    const [, pid, id, identity, extra] = name.split("!");
    if (extra !== undefined || !/^\d+$/.test(pid) || !gone(Number(pid))) continue;
    const path = join(root, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.uid !== process.geteuid!() || stat.size || stat.nlink !== 1 || (stat.mode & PERMISSIONS) !== 0o600) continue;
    if (identity === undefined && UUID.test(id)) {
      registrations.push({ path, pid, id });
    } else if (identity && CODE.test(id)) {
      const socket = join(root, id + ".sock");
      try {
        if (endpoint(socket) === identity) {
          if (!await refused(socket)) { keep.add(pid); continue; }
          if (endpoint(socket) === identity) unlinkSync(socket);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") { keep.add(pid); continue; }
      }
      retired.push(path);
    }
  }
  for (const { path, pid, id } of registrations) {
    if (keep.has(pid)) continue;
    const index = rows.findIndex(row => row.instanceId === id);
    if (index !== -1) rows.splice(index, 1);
    retired.push(path);
  }
  return retired;
}
