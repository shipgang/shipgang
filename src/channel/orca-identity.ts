import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { orcaCli } from "../../plugin/shared/auto-connect.ts";
import { UUID } from "../../plugin/shared/channel.ts";

const OTHER = 0o077;

async function identities(home: string) {
  if (!process.geteuid) return;
  const root = process.platform === "darwin" ? join(home, "Library/Application Support") : join(home, ".config");
  const file = join(root, "Orca/agent-hooks/agent-identities.db");
  const uid = process.geteuid();
  const folder = lstatSync(dirname(file), { throwIfNoEntry: false });
  if (!folder?.isDirectory() || folder.uid !== uid || (folder.mode & OTHER) || realpathSync(dirname(file)) !== dirname(file)) return;
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const info = lstatSync(file + suffix, { throwIfNoEntry: false });
    if (!info && suffix) continue;
    if (!info?.isFile() || info.nlink !== 1 || info.uid !== uid || (info.mode & OTHER)) return;
  }
  const { DatabaseSync } = await import("node:sqlite");
  return new DatabaseSync(file, { readOnly: true });
}

// Orca IDs and vendor IDs are different namespaces. Never infer a link from a display name.
export async function providerIds(orcaIds: string[], home = homedir()) {
  const result = new Map<string, { cli: string; id: string }>();
  const db = orcaIds.length && await identities(home);
  if (!db) return result;
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
    // Orca appends links without a timestamp. Only Claude follows the last one after /clear;
    // an invitation needs a single unambiguous provider link.
    const rows = db.prepare(
      "SELECT orca_session_id, agent, provider_session_id FROM provider_links WHERE rowid IN (" +
      "SELECT max(rowid) FROM provider_links WHERE execution_host='local' AND wsl_distro='' AND locator='' " +
      "AND orca_session_id IN (SELECT value FROM json_each(?)) GROUP BY orca_session_id " +
      "HAVING count(*)=1 OR (min(agent)='claude' AND max(agent)='claude'))"
    );
    for (const { orca_session_id: orca, agent, provider_session_id: id } of rows.all(JSON.stringify(orcaIds))) {
      if (typeof orca === "string" && typeof agent === "string" && typeof id === "string" && UUID.test(id)) {
        result.set(orca, { cli: orcaCli(agent), id });
      }
    }
    return result;
  } finally { db.close(); }
}
