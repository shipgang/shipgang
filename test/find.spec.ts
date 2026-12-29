import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { find } from "../src/channel/find.ts";

for (const git of [true, false]) test("search stays in the project and leaves out secrets, " + (git ? "with Git" : "without Git"), async t => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "sg-find-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, "project");
  const put = (path: string) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), "NEEDLE in " + path + "\n");
  };
  for (const path of ["src/a.ts", "lib/file.txt", ".env", ".env.example", "prod.env", "infra/main.tfvars", ".kube/config", "credentials-prod.json", "id_rsa_work", "server.key.bak", "secrets/db.txt"]) put("project/" + path);
  put("outside/file.txt");
  if (git) for (const args of [["init", "-q"], ["add", "-A", "-f"]]) execFileSync("git", args, { cwd: root });
  // Git still lists lib/file.txt.
  rmSync(join(root, "lib"), { recursive: true });
  symlinkSync(join(home, "outside"), join(root, "lib"));
  const { matches, partial } = await find(root, "needle", Date.now() + 5000);
  assert.deepEqual(matches, [{ path: ".env.example", text: "1: NEEDLE in project/.env.example" }, { path: "src/a.ts", text: "1: NEEDLE in project/src/a.ts" }]);
  assert.equal(partial, false);
  if (git) {
    // Git can't read this repository, so its ignore rules are unknown.
    writeFileSync(join(root, ".git/HEAD"), "broken");
    await assert.rejects(find(root, "needle", Date.now() + 5000));
  }
});
