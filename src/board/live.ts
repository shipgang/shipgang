import { type FSWatcher, opendirSync, watch } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { LiveFile } from "../live/format.ts";
import { current, privateFolder, readLive } from "../live/reader.ts";

const ENTRIES_MAX = 256;
const READ_MAX = 4096;
const FUTURE_MS = 60_000;
const NAME = /^([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\.json$/i;

export function shipgangV1() {
  const set = process.env.SHIPGANG_HOME;
  return join(set && isAbsolute(set) ? set : join(homedir(), ".shipgang"), "v1");
}

function entries(folder: string) {
  const names: string[] = [];
  try {
    const dir = opendirSync(folder);
    try { for (let e = dir.readSync(); e && names.length < READ_MAX; e = dir.readSync()) if (e.isFile()) names.push(e.name); }
    finally { dir.closeSync(); }
  } catch {}
  return names;
}

/** The running servers' files, keyed by instance. One watcher plus a rescan, since watchers miss events on some file systems. */
export class LiveFiles {
  files = new Map<string, LiveFile>();
  private watcher?: FSWatcher;
  private readonly verified = new Map<string, number>();
  private readonly folder: string;
  private readonly changed: () => void;

  constructor(folder: string, changed: () => void) {
    this.folder = folder;
    this.changed = changed;
  }

  async scan(now = Date.now()) {
    let names: string[] = [];
    if (privateFolder(this.folder)) {
      this.watch();
      names = entries(this.folder);
    } else this.unwatch();
    const read: LiveFile[] = [];
    for (const name of names.filter(n => NAME.test(n)).slice(0, ENTRIES_MAX)) {
      const file = readLive(join(this.folder, name));
      if (file && file.instance === NAME.exec(name)![1] && file.at < now + FUTURE_MS && file.started < now + FUTURE_MS) read.push(file);
    }
    this.files = new Map((await current(read, this.verified, now)).map(f => [f.instance, f]));
  }

  private watch() {
    if (this.watcher) return;
    try {
      // A .ping is touched at each cd and a .req is for its session alone; some systems give no name.
      this.watcher = watch(this.folder, { persistent: false }, (_, name) => { if (!name || String(name).endsWith(".json")) this.changed(); });
      this.watcher.on("error", () => this.unwatch());
    } catch {}
  }

  private unwatch() {
    this.watcher?.close();
    this.watcher = undefined;
  }

  close() { this.unwatch(); }
}
