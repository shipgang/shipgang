import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { find } from "../src/channel/find.ts";

test("dense files return the first lines of each in file order, and say there are more", async t => {
  const root = mkdtempSync(join(tmpdir(), "sg-dense-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (let i = 0; i < 32; i++) writeFileSync(join(root, i + ".txt"), "needle\n".repeat(5000));
  const { matches, partial } = await find(root, "needle", Date.now() + 5000);
  assert.equal(partial, true);
  assert.equal(matches.length, 300);
  assert.deepEqual(matches.slice(9, 11), [{ path: "0.txt", text: "10: needle" }, { path: "1.txt", text: "1: needle" }]);
  const one = join(root, "one");
  mkdirSync(one);
  writeFileSync(join(one, "a.txt"), "needle\n".repeat(11));
  assert.deepEqual(await find(one, "needle", Date.now() + 5000).then(r => [r.matches.length, r.partial]), [10, true]);
});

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
  // Repositories inside: a submodule, and one the project's Git does not track.
  const inner = (name: string) => {
    for (const path of [name + "/x.ts", name + "/.env", name + "/ignored.txt"]) put("project/" + path);
    writeFileSync(join(root, name, ".gitignore"), "ignored.txt\n");
    execFileSync("git", ["init", "-q"], { cwd: join(root, name) });
  };
  if (git) {
    inner("api");
    execFileSync("git", ["-C", join(root, "api"), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "t"]);
    for (const args of [["init", "-q"], ["add", "-A", "-f"]]) execFileSync("git", args, { cwd: root });
    inner("web");
  }
  // Git still lists lib/file.txt.
  rmSync(join(root, "lib"), { recursive: true });
  symlinkSync(join(home, "outside"), join(root, "lib"));
  const { matches, partial } = await find(root, "needle", Date.now() + 5000);
  const at = (path: string) => ({ path, text: "1: NEEDLE in project/" + path });
  assert.deepEqual(matches, git ? [at(".env.example"), at("api/x.ts"), at("src/a.ts"), at("web/x.ts")] : [at(".env.example"), at("src/a.ts")]);
  assert.equal(partial, false);
  if (git) {
    // Git can't read this repository, so its ignore rules are unknown.
    writeFileSync(join(root, ".git/HEAD"), "broken");
    await assert.rejects(find(root, "needle", Date.now() + 5000));
  }
});
