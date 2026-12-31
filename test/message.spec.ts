import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { lockDirectory } from "../src/platform/lock.ts";

const cli = fileURLToPath(new URL("../plugin/skills/relay-message/scripts/message.mjs", import.meta.url));

test("shipped helper lists addresses only and revokes the exact instance", async t => {
  const home = mkdtempSync(join(tmpdir(), "msg-"));
  const socketPath = join(home, "session.sock");
  const sessionId = randomUUID();
  const socket = createServer(() => assert.fail("no socket probes"));
  t.after(() => {
    socket.close();
    rmSync(home, { recursive: true, force: true });
  });
  socket.listen(socketPath);
  await once(socket, "listening");
  chmodSync(socketPath, 0o600);
  function run(action: string, input = "") {
    const result = spawnSync(process.execPath, [cli, action], { env: { HOME: home }, input, encoding: "utf8", timeout: 3000 });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  assert.deepEqual(run("list"), []);
  const { address } = run("register", JSON.stringify({ sessionId, socketPath, alias: "fixture" }));
  assert.ok(address.startsWith("claude:" + sessionId + "#"));
  assert.deepEqual(run("list"), [{ address, alias: "fixture" }]);
  const marker = "this-is-untrusted-input";
  const fake = join(home, "claude");
  writeFileSync(fake, `#!` + process.execPath + `
const { execFileSync } = require("node:child_process");
const { appendFileSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const root = process.argv[process.argv.indexOf("--plugin-dir") + 1];
const cli = join(root, "message.mjs");
const ticket = process.env.SHIPGANG_HANDOFF;
appendFileSync(join(process.env.HOME, "calls"), "1");
const data = JSON.parse(execFileSync(process.execPath, [cli, "read", ticket]));
if (!data.text.includes("untrusted data") || !data.text.includes("this-is-untrusted-input")) process.exit(2);
if (process.env.CLAUDE_CODE_MESSAGING_TOKEN || JSON.stringify([process.argv, process.env]).includes("this-is-untrusted-input")) process.exit(3);
const state = readFileSync(join(process.env.HOME, "state"), "utf8");
console.log("shipgang-relay: " + (state === "unknown" ? "fake:queued" : data.receipt + ":" + state));
`, { mode: 0o700 });
  const send = (target: string, input = marker, optIn = true) => spawnSync(process.execPath, [cli, "relay", ...(optIn ? ["--experimental"] : []), target], {
    env: { HOME: home, PATH: home, CLAUDE_CODE_MESSAGING_TOKEN: "must-not-leak" },
    input, encoding: "utf8", timeout: 4000,
  });
  assert.equal(send(address, marker, false).status, 1);
  assert.equal(send(address, "x".repeat(16_385)).status, 1);
  assert.equal(send("@fixture").status, 1);
  const registry = join(home, ".shipgang-peers");
  const locks = [];
  try {
    for (let i = 0; i < 4; i++) {
      const path = join(registry, "sender-" + i);
      mkdirSync(path, { mode: 0o700 });
      locks.push(await lockDirectory(path));
    }
    assert.deepEqual(JSON.parse(send(address).stdout), { state: "busy" });
  } finally { await Promise.all(locks.map(lock => lock.close())); }
  for (const hidden of ["\u202e", "\u{e0061}", "\u200b", "\u0085", "\u2028", "\u2029"]) {
    const invalid = send(address, marker + hidden);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /hidden characters/);
  }
  for (const state of ["queued", "refused", "unknown"]) {
    writeFileSync(join(home, "state"), state);
    const result = send(address);
    assert.equal(result.status, state === "queued" ? 0 : 1, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { state });
    assert.deepEqual(readdirSync(registry).filter(name => !name.startsWith("sender-")), ["endpoints.json"]);
  }
  assert.deepEqual(run("revoke", address), { removed: true });
  assert.equal(send(address).status, 1);
  assert.equal(readFileSync(join(home, "calls"), "utf8"), "111");
  assert.deepEqual(run("list"), []);
});
