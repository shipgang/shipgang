import assert from "node:assert/strict";
import { chmod, link, mkdtemp, realpath, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { currentEpoch, localEpoch } from "../src/channel/epoch.ts";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(await realpath("/tmp"), "epoch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, path: join(dir, "local.epoch") };
}

test("Local generation: concurrent initialization converges; only one stop wins and deletion cannot restore old consent", async t => {
  const { dir, path } = await fixture(t);
  const [a, b] = await Promise.all([localEpoch(dir), localEpoch(dir)]);
  assert.equal(a, b);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const outcomes = await Promise.allSettled([localEpoch(dir, a), localEpoch(dir, a)]);
  assert.equal(outcomes.filter(x => x.status === "fulfilled").length, 1);
  assert.equal(await currentEpoch(dir, a), false);
  const next = await localEpoch(dir);
  await unlink(path);
  await assert.rejects(currentEpoch(dir, next));
  const fresh = await localEpoch(dir);
  assert.notEqual(fresh, next);
  assert.notEqual(fresh, a);
});

for (const issue of ["wrong mode", "hardlink", "symlink", "invalid", "oversized"]) test("Local generation rejects " + issue, async t => {
  const { dir, path } = await fixture(t);
  const epoch = await localEpoch(dir);
  if (issue === "wrong mode") await chmod(path, 0o644);
  if (issue === "hardlink") await link(path, path + ".other");
  if (issue === "symlink") {
    await link(path, path + ".other");
    await unlink(path);
    await symlink(path + ".other", path);
  }
  if (issue === "invalid") await writeFile(path, "z".repeat(epoch.length));
  if (issue === "oversized") await writeFile(path, epoch.repeat(100));
  await assert.rejects(localEpoch(dir));
  await assert.rejects(localEpoch(dir, epoch));
  await assert.rejects(currentEpoch(dir, epoch));
});
