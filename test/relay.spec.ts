import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync, closeSync, constants, linkSync, lstatSync, openSync, readdirSync, readFileSync,
  symlinkSync, utimesSync, writeFileSync, writeSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { cli, fixture, marker } from "./relay-fixture.ts";
import { unregisterEndpoint } from "../src/messaging/registry.ts";
import { readPipe, relayBody } from "../src/messaging/relay.ts";

test("relay accepts natural joins and CRLF but rejects invisible payloads at either boundary", async t => {
  const { dir, fifo, address } = await fixture(t);
  const good = "🧑🏾‍💻 ❤️ می‌روم क्‍ष";
  assert.equal(relayBody("﻿" + good + "\r\nline"), good + "\nline");
  for (const bad of ["️", "ㅤ", "ﾠ", "͏", "⠀", "\ud800", "‍", "\u{e0100}", "\r", "﻿"]) {
    assert.throws(() => relayBody("ab" + bad + "cd"), /hidden/);
  }
  const { ticket, path } = fifo();
  const read = readPipe(dir, ticket);
  writeFileSync(path, JSON.stringify({ address, receipt: randomUUID(), body: "bad͏" }));
  await assert.rejects(read, /hidden/);
});

test("a missing mkfifo refuses delivery without blaming the relay executable", async t => {
  const { env, args } = await fixture(t);
  const script = `
    import cp from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    cp.execFileSync = () => { throw Object.assign(new Error("missing mkfifo"), { code: "ENOENT" }); };
    syncBuiltinESMExports();
    await import(process.argv[1]);
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, ...args], {
    env, encoding: "utf8", input: marker, timeout: 4000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout.trim(), JSON.stringify({ state: "refused" }), result.stderr);
  assert.doesNotMatch(result.stderr, /claude was not found/);
});

test("SIGKILL before rendezvous leaves no writer that can hand the body to a late reader", async t => {
  const { home, dir, env, args, fake } = await fixture(t);
  const ready = createServer();
  t.after(() => { ready.close(); });
  ready.listen(join(home, "ready"));
  await once(ready, "listening");
  fake(`
    const socket = require("node:net").connect(require("node:path").join(process.env.HOME, "ready"));
    socket.setTimeout(5000, () => socket.destroy());
    socket.write(process.env.SHIPGANG_HANDOFF);
  `);
  const caller = spawn(process.execPath, args, { env });
  t.after(() => { if (caller.exitCode === null && !caller.signalCode) caller.kill("SIGKILL"); });
  caller.stdin.end(marker);
  const signal = AbortSignal.timeout(4000);
  const [socket] = await once(ready, "connection", { signal });
  t.after(() => { socket.destroy(); });
  const [data] = await once(socket, "data", { signal });
  const ticket = data.toString();
  const path = join(dir, ticket + ".fifo");
  assert.ok(lstatSync(path).isFIFO());
  const exit = once(caller, "exit", { signal });
  caller.kill("SIGKILL");
  assert.deepEqual(await exit, [null, "SIGKILL"]);
  socket.end();
  const late = spawnSync(process.execPath, [cli, "read", ticket], { env, encoding: "utf8", timeout: 4000 });
  assert.equal(late.status, 1);
  assert.equal(late.stdout, "");
  assert.doesNotMatch(late.stderr, new RegExp(marker));
});

test("the reader times out on a stalled partial frame", async t => {
  const { env, fifo } = await fixture(t);
  const stalled = fifo();
  const fd = openSync(stalled.path, constants.O_RDWR | constants.O_NONBLOCK);
  t.after(() => closeSync(fd));
  writeSync(fd, marker);
  const result = spawnSync(process.execPath, [cli, "read", stalled.ticket], { env, encoding: "utf8", timeout: 4000 });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.doesNotMatch(result.stderr, new RegExp(marker));
});

test("dispatch prunes only stale private tickets and transfers a full multibyte body without argv or env exposure", async t => {
  const { dir, env, args, fake, fifo, address, sessionId } = await fixture(t);
  const stale = fifo();
  const fresh = fifo();
  const other = fifo("unrelated");
  const shared = fifo();
  chmodSync(shared.path, 0o644);
  const linked = fifo();
  linkSync(linked.path, join(dir, "alias"));
  const file = join(dir, randomUUID() + ".fifo");
  writeFileSync(file, "untouched", { mode: 0o600 });
  const symlink = join(dir, randomUUID() + ".fifo");
  symlinkSync(other.path, symlink);
  const old = new Date(Date.now() - 120_000);
  for (const path of [stale.path, other.path, shared.path, linked.path, file]) utimesSync(path, old, old);
  await assert.rejects(readPipe(dir, stale.ticket), /Invalid pipe/);
  const expected = readdirSync(dir).filter(name => name !== stale.ticket + ".fifo").sort();
  const body = marker.padEnd(16_384, "界");
  const digest = createHash("sha256").update(body).digest("hex");
  fake(`
    if (JSON.stringify([process.argv, process.env]).includes("${marker}")) process.exit(2);
    const raw = require("node:child_process").execFileSync(process.execPath, [${JSON.stringify(cli)}, "read", process.env.SHIPGANG_HANDOFF]);
    const data = JSON.parse(raw);
    if (data.address !== "${address}" || data.sessionId !== "${sessionId}") process.exit(3);
    const { body } = JSON.parse(data.text.split("\\n")[1]);
    if (require("node:crypto").createHash("sha256").update(body).digest("hex") !== "${digest}") process.exit(4);
    console.log("shipgang-relay: " + data.receipt + ":queued");
  `);
  const result = spawnSync(process.execPath, args, { env, input: body, encoding: "utf8", timeout: 4000 });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { state: "queued" });
  assert.deepEqual(readdirSync(dir).filter(name => !name.startsWith("sender-")).sort(), expected);
  assert.ok(lstatSync(fresh.path).isFIFO());
  assert.ok(lstatSync(symlink).isSymbolicLink());
  assert.equal(readFileSync(file, "utf8"), "untouched");
});

test("a replaced ticket cannot receive bytes or be removed on dispatch failure", async t => {
  const { dir, env, args, fake } = await fixture(t);
  fake(`
    const fs = require("node:fs");
    const path = process.env.SHIPGANG_HANDOFF + ".fifo";
    fs.writeFileSync("replacement", "untouched", { mode: 0o600 });
    fs.renameSync("replacement", path);
    setTimeout(() => process.exit(1), 1000);
  `);
  const result = spawnSync(process.execPath, args, { env, input: marker, encoding: "utf8", timeout: 4000 });
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stdout), { state: "unknown" });
  const files = readdirSync(dir).filter(name => name.endsWith(".fifo"));
  assert.equal(files.length, 1);
  const replacement = join(dir, files[0]);
  assert.ok(lstatSync(replacement).isFile());
  assert.equal(readFileSync(replacement, "utf8"), "untouched");
});

test("a waiting reader revalidates the exact instance after receiving the body", async t => {
  const { dir, address, fifo } = await fixture(t);
  const { ticket, path } = fifo();
  const pending = readPipe(dir, ticket);
  await unregisterEndpoint(dir, address);
  writeFileSync(path, JSON.stringify({ address, body: marker, receipt: randomUUID() }));
  await assert.rejects(pending, /Endpoint not found/);
});
