import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { FORMAT, metadata } from "./journal.ts";
import { openStorage, transaction } from "./storage.ts";

export function workspace(cwd: string) {
  try {
    const path = realpathSync(cwd);
    const work = statSync(path, { bigint: true });
    if (work.isDirectory()) return { cwd: path, identity: work.dev + ":" + work.ino };
  } catch (error) {
    throw new Error("WORKSPACE: cannot access the original project. Restore it or detach the board.", { cause: error });
  }
  throw new Error("WORKSPACE: select an existing project");
}

export async function reattach(root: string, name: string, cwd: string, approval?: string) {
  const storage = await openStorage(root, name, false);
  try {
    if (!storage.locked) throw new Error("BUSY: close the board in the other session first");
    const review = (db: DatabaseSync) => {
      const meta = metadata(db);
      const target = workspace(cwd);
      if (meta.board !== name) throw new Error("WORKSPACE: board name differs from its folder");
      if (meta.cwd === target.cwd && meta.identity === target.identity) throw new Error("WORKSPACE: already attached. Open the board.");
      const file = storage.verify();
      const stamp = [file.dev, file.ino, file.ctimeNs, file.size].join(":");
      const token = createHash("sha256").update(JSON.stringify([stamp, meta, cwd, target])).digest("hex");
      if (approval && approval !== token) throw new Error("STALE: board or folder changed. Review again.");
      return { previous: meta.cwd, target, format: meta.format, token };
    };
    const preview = transaction(storage, false, review);
    if (!approval) return { previous: preview.previous, next: preview.target.cwd, token: preview.token };
    storage.backup();
    transaction(storage, true, db => {
      const { format, target } = review(db);
      db.prepare("UPDATE meta SET cwd=?, identity=?, epoch=epoch+1, revision=revision+1").run(target.cwd, target.identity);
      // Old reservations need a fresh path review in the new tree.
      if (format === FORMAT) db.prepare("UPDATE claims SET workspace=?, stale=1, version=version+1 WHERE closed IS NULL").run(target.identity);
    });
  } finally { await storage.close(); }
}
