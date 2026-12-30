import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// `claude plugin test .` runs every *.test.ts under the root with ShipGang's hooks, so the contacts plugin's own
// tests keep another suffix and run here, from a copy of its folder, with its hooks.
const dir = mkdtempSync(join(tmpdir(), "contacts-ui-"));
try {
  cpSync("contacts", dir, { recursive: true });
  const tests = join(dir, "tests");
  for (const f of readdirSync(tests)) if (f.endsWith(".ui.ts")) renameSync(join(tests, f), join(tests, f.replace(/\.ui\.ts$/, ".test.ts")));
  const { status, error } = spawnSync("claude", ["plugin", "test", dir], { stdio: "inherit" });
  if (error) throw error;
  process.exitCode = status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
