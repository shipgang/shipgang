import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const older = 'data:text/javascript,Object.defineProperty(process.versions,"node",{value:"22.17.0"})';

test("the installed server refuses an older Node.js before any other startup check and says how to fix it", () => {
  // A relative HOME fails the next startup check, so this message proves the version check ran first.
  const run = spawnSync(process.execPath, ["--import", older, new URL("../dist/server.mjs", import.meta.url).pathname, "--panel"],
    { input: "", encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: "relative" }, timeout: 10_000 });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, "[shipgang] ShipGang needs Node.js 22.18 or newer; found 22.17.0. Install a newer Node.js, put it first on PATH, then restart Claude Code.\n");
});

test("the live helper other CLIs run answers an older Node.js with the fix, not a connection error", () => {
  const run = spawnSync(process.execPath, ["--import", older, new URL("../skills/live-chat/scripts/live.mjs", import.meta.url).pathname, "list"],
    { input: "", encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: "relative" }, timeout: 10_000 });
  assert.equal(run.status, 1);
  assert.deepEqual(JSON.parse(run.stdout), { error: "ShipGang needs Node.js 22.18 or newer; found 22.17.0. Install a newer Node.js, put it first on PATH, then run the command again." });
});
