import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LiveFile } from "../src/live/format.ts";

export const started = Math.round(performance.timeOrigin);
export const uuid = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
export const file = (n: number, over: Partial<LiveFile> = {}): LiveFile => ({
  v: 1, instance: uuid(n), pid: process.pid, started, at: Date.now(),
  session: { id: uuid(100 + n), name: "s" + n, cwd: "/work/p" + n, address: "claude:" + uuid(100 + n) + "#" + uuid(n) }, talk: [], agents: [], ...over,
});

export function folder(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "orca-live-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const live = join(dir, "live");
  mkdirSync(live, { mode: 0o700 });
  const put = (name: string, value: unknown, mode = 0o600) => {
    const path = join(live, name);
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value), { mode });
    chmodSync(path, mode);
    return path;
  };
  return { dir, live, put };
}

