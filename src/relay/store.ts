// The relay's files: a durable write for what it accepted, a quick one for what only says who was seen.
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Change, MessageRecord, Saved, Store } from "../../sdk/src/host.ts";

export function load<T>(path: string, fresh: () => T): T {
  try { return JSON.parse(readFileSync(path, "utf8")) as T; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  return fresh();
}

/** durable: on disk before the relay answers, also across a power loss where the system allows, else a lost claim could
 * run twice. Without it, for what only says who was seen. */
export function write(path: string, text: string, durable: boolean) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path + ".tmp", text, { mode: 0o600, flush: durable });
  renameSync(path + ".tmp", path);
  if (!durable) return;
  const dir = openSync(dirname(path), "r");
  try { fsyncSync(dir); } finally { closeSync(dir); }
}

/** The host's records in one file, rewritten whole at each change: a few hundred messages at most. */
export function fileStore(path: string): Store & { owners(): Set<string> } {
  let epoch = "";
  let records = new Map<string, MessageRecord>();
  return {
    async load() {
      const saved = load<Saved | undefined>(path, () => undefined);
      if (!saved) return undefined;
      epoch = saved.epoch;
      for (const r of saved.records) records.set(r.id, r);
      return saved;
    },
    // Memory changes only after the write: a change that failed must not reach the file with the next one.
    async save(change: Change) {
      const next = new Map(records);
      for (const r of change.put) next.set(r.id, r);
      for (const id of change.drop) next.delete(id);
      const nextEpoch = change.epoch ?? epoch;
      write(path, JSON.stringify({ epoch: nextEpoch, records: [...next.values()] }), true);
      [records, epoch] = [next, nextEpoch];
    },
    /** Who asked the questions still open. */
    owners: () => new Set([...records.values()].filter(r => r.state === "open" && r.kind === "question").map(r => r.from)),
  };
}
