import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { advertise, claim, discover } from "../src/channel/offers.ts";

const code = "0123456789abcdef01234567";
async function setup(t: TestContext) {
  const dir = await mkdtemp(join(realpathSync("/tmp"), "acb-"));
  const live = await advertise(dir, "demo", "review", code);
  t.after(async () => { await live.cancel(); await rm(dir, { recursive: true, force: true }); });
  return { dir, live };
}

test("one of two simultaneous sessions can consume an offer, without trusting the short code", async t => {
  const { dir, live } = await setup(t);
  const [offer] = (await discover(dir)).offers;
  assert.equal(live.match, "0123-4567-89AB");
  assert.deepEqual(offer, { app: "demo", alias: "review", code, expires: live.expires, pid: process.pid });
  for (const different of [{ app: "other" }, { alias: "other" }, { code: code.slice(0, -1) + "a" }, { expires: live.expires - 1 }]) {
    assert.equal(await claim(dir, { ...offer, ...different }), false);
  }
  assert.deepEqual((await Promise.all([claim(dir, offer), claim(dir, offer)])).sort(), [false, true]);
  assert.deepEqual((await discover(dir)).offers, []);
});

test("cancel, expiry, malformed names, non-private markers and symlinks cannot request pairing", async t => {
  const { dir, live } = await setup(t);
  await live.cancel();
  const prefix = "pair!" + code + "!";
  const suffix = "!review!" + process.pid + "!";
  const path = (app: string, expires = live.expires) => join(dir, prefix + app + suffix + expires);
  await writeFile(path("old", Date.now() - 1), "", { mode: 0o600 });
  await writeFile(path("demo"), "", { mode: 0o644 });
  await writeFile(path("wrong name"), "", { mode: 0o600 });
  await symlink(path("demo"), path("other"));
  assert.deepEqual((await discover(dir)).offers, []);
  await assert.rejects(advertise(dir, "../demo", "review", code));
});
