import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { UUID } from "../../shared/channel.ts";

const OTHER = 0o077;
const MAX_PANES = 512;

// Orca IDs and vendor IDs are different namespaces. Never infer a link from a display name.
export async function providerIds(ids: { cli: string; id: string }[], home = homedir()) {
  const result = new Map<string, { cli: string; id: string }>();
  if (!ids.length || ids.length > MAX_PANES || !process.geteuid) return result;
  const root = process.platform === "darwin" ? join(home, "Library/Application Support") : join(home, ".config");
  const file = join(root, "Orca/agent-hooks/agent-identities.db");
  const uid = process.geteuid();
  const folder = lstatSync(dirname(file), { throwIfNoEntry: false });
  if (!folder?.isDirectory() || folder.uid !== uid || (folder.mode & OTHER) || realpathSync(dirname(file)) !== dirname(file)) return result;
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const info = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (!info && suffix) continue;
    if (!info?.isFile() || info.nlink !== 1 || info.uid !== uid || (info.mode & OTHER)) return result;
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
    const lookup = db.prepare(
      "SELECT orca_session_id FROM provider_links WHERE execution_host='local' AND wsl_distro='' " +
      "AND agent=? AND provider_session_id=? AND locator='' LIMIT 2"
    );
    const seen = new Set<string>();
    for (const row of ids) {
      const agent = row.cli === "agy" ? "antigravity" : row.cli;
      const matches = lookup.all(agent, row.id);
      const id = matches[0]?.orca_session_id;
      if (matches.length !== 1 || typeof id !== "string" || !UUID.test(id)) continue;
      if (seen.has(id)) { result.delete(id); continue; }
      seen.add(id);
      result.set(id, row);
    }
    return result;
  } finally { db.close(); }
}
