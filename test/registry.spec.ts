import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { listEndpoints, registerEndpoint, resolveEndpoint, unregisterEndpoint } from "../src/messaging/registry.ts";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "ep-"));
  const dir = join(root, "registry");
  const snapshot = join(dir, "endpoints.json");
  const servers: Server[] = [];
  t.after(async () => {
    for (const server of servers) if (server.listening) await close(server);
    await rm(root, { recursive: true, force: true });
  });
  async function listen(name = "a.sock") {
    const socketPath = join(root, name);
    const server = createServer(() => assert.fail("registry must not connect"));
    servers.push(server);
    server.listen(socketPath);
    await once(server, "listening");
    await chmod(socketPath, 0o600);
    return { socketPath, server };
  }
  return { dir, root, snapshot, listen, sessionId: randomUUID() };
}

async function close(server: Server) {
  const closed = once(server, "close");
  server.close();
  await closed;
}

test("opt-in registration stores only private metadata; alias updates preserve the instance", async (t) => {
  const { dir, snapshot, sessionId, listen } = await fixture(t);
  const { socketPath } = await listen();
  assert.deepEqual(await listEndpoints(dir), []);
  await assert.rejects(lstat(dir), { code: "ENOENT" });
  const data = { socketPath, sessionId, alias: "api", body: "not metadata", token: "private", cwd: "/example" };
  const first = await registerEndpoint(dir, data);
  const s = await lstat(socketPath, { bigint: true });
  assert.deepEqual(first, {
    vendor: "claude", transport: "uds", sessionId, instanceId: first.instanceId, alias: "api",
    address: "claude:" + sessionId + "#" + first.instanceId, socketPath, dev: String(s.dev), ino: String(s.ino),
  });
  assert.equal((await lstat(dir)).mode & 0o777, 0o700);
  assert.equal((await lstat(snapshot)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(dir), ["endpoints.json"]);
  const [stored] = JSON.parse(await readFile(snapshot, "utf8"));
  assert.deepEqual(Object.keys(stored).sort(), ["alias", "ctimeNs", "dev", "ino", "instanceId", "sessionId", "socketPath"]);
  assert.deepEqual(await listEndpoints(dir), [first]);
  assert.deepEqual(await resolveEndpoint(dir, "@api"), first);
  const renamed = await registerEndpoint(dir, { ...data, alias: "backend" });
  assert.deepEqual(renamed, { ...first, alias: "backend" });
  await assert.rejects(resolveEndpoint(dir, "@api"), /not found/);
  assert.deepEqual(await resolveEndpoint(dir, first.address), renamed);
  assert.deepEqual(await resolveEndpoint(dir, "@backend"), renamed);
  await registerEndpoint(dir, { socketPath, sessionId });
  await assert.rejects(resolveEndpoint(dir, "@backend"), /not found/);
  assert.equal((await resolveEndpoint(dir, first.address)).alias, undefined);
  assert.equal(await unregisterEndpoint(dir, first.address), true);
  assert.equal(await unregisterEndpoint(dir, first.address), false);
  assert.deepEqual(await listEndpoints(dir), []);
  assert.equal((await lstat(socketPath, { bigint: true })).ino, s.ino);
});

test("parallel registrations allow duplicate aliases and session IDs but never resolve them by guesswork", async (t) => {
  const { dir, sessionId, listen } = await fixture(t);
  const sockets = await Promise.all([listen(), listen("b.sock"), listen("c.sock")]);
  const peers = await Promise.all(sockets.map(({ socketPath }) => registerEndpoint(dir, { sessionId, socketPath, alias: "api" })));
  assert.equal(new Set(peers.map((e) => e.address)).size, peers.length);
  assert.equal((await listEndpoints(dir)).length, peers.length);
  await assert.rejects(resolveEndpoint(dir, "@api"), /Ambiguous/);
  for (const peer of peers) assert.deepEqual(await resolveEndpoint(dir, peer.address), peer);
  for (const target of ["", "*", "@", "@*", "api", "@API", sessionId, "claude:" + sessionId, peers[0].address + "#"]) {
    await assert.rejects(resolveEndpoint(dir, target));
  }
  await assert.rejects(unregisterEndpoint(dir, "@api"), /qualified/);
  await assert.rejects(registerEndpoint(dir, { sessionId: randomUUID(), socketPath: peers[0].socketPath }), /already/);
  const wrong = peers[0].address.replace(sessionId, randomUUID());
  await assert.rejects(resolveEndpoint(dir, wrong), /not found/);
  assert.equal(await unregisterEndpoint(dir, wrong), false);
  assert.deepEqual(await resolveEndpoint(dir, peers[0].address), peers[0]);
});

test("exit and path reuse cannot redirect an old address or unregister the replacement", async (t) => {
  const { dir, sessionId, listen } = await fixture(t);
  const { server, socketPath } = await listen();
  const data = { sessionId, socketPath, alias: "api" };
  const old = await registerEndpoint(dir, data);
  await close(server);
  assert.deepEqual(await listEndpoints(dir), []);
  await assert.rejects(resolveEndpoint(dir, old.address), /Stale/);
  await listen();
  await assert.rejects(resolveEndpoint(dir, "@api"), /Stale/);
  const next = await registerEndpoint(dir, data);
  assert.notEqual(next.address, old.address);
  await assert.rejects(resolveEndpoint(dir, old.address), /not found/);
  assert.equal(await unregisterEndpoint(dir, old.address), false);
  assert.deepEqual(await resolveEndpoint(dir, next.address), next);
  await assert.rejects(unregisterEndpoint(dir, data), /exact registration/);
  assert.deepEqual(await listEndpoints(dir), [next]);
});

test("checks both device and inode even if the path still has a private socket", async (t) => {
  const { dir, snapshot, sessionId, listen } = await fixture(t);
  const { socketPath } = await listen();
  const { address } = await registerEndpoint(dir, { sessionId, socketPath });
  const [row] = JSON.parse(await readFile(snapshot, "utf8"));
  for (const field of ["dev", "ino"]) {
    await writeFile(snapshot, JSON.stringify([{ ...row, [field]: String(BigInt(row[field]) + 1n) }]));
    await assert.rejects(resolveEndpoint(dir, address), /Stale/);
    assert.deepEqual(await listEndpoints(dir), []);
  }
});

test("rejects invalid identities, arbitrary files, symlinks and non-private sockets without modifying them", async (t) => {
  const { dir, root, sessionId, listen } = await fixture(t);
  const { socketPath } = await listen();
  const file = join(root, "file");
  const linkPath = join(root, "link");
  const parent = join(root, "loop");
  await writeFile(file, "untouched", { mode: 0o600 });
  await symlink(socketPath, linkPath);
  await symlink(root, parent);
  for (const path of [file, linkPath, join(parent, "a.sock"), join(root, "absent"), "relative", socketPath + "\0"]) {
    await assert.rejects(registerEndpoint(dir, { sessionId, socketPath: path }));
  }
  await assert.rejects(registerEndpoint(dir, { sessionId: "../bad", socketPath }), /session ID/);
  for (const alias of ["", "*", "@api", "api\n", "a/b", "a".repeat(65)]) {
    await assert.rejects(registerEndpoint(dir, { sessionId, socketPath, alias }), /alias/);
  }
  const registered = await registerEndpoint(dir, { sessionId, socketPath });
  await chmod(socketPath, 0o666);
  await assert.rejects(resolveEndpoint(dir, registered.address), /Stale/);
  await assert.rejects(registerEndpoint(dir, { sessionId, socketPath }), /private/);
  assert.equal((await lstat(socketPath)).mode & 0o777, 0o666);
  assert.equal(await readFile(file, "utf8"), "untouched");
});

const registryURL = new URL("../src/messaging/registry.ts", import.meta.url).href;

test("registration finishes a revoke interrupted by SIGKILL before rename", async t => {
  const { dir, snapshot, sessionId, listen } = await fixture(t);
  const first = await registerEndpoint(dir, { sessionId, socketPath: (await listen()).socketPath });
  const other = await registerEndpoint(dir, { sessionId, socketPath: (await listen("b.sock")).socketPath });
  const before = await readFile(snapshot, "utf8");
  const script = `
    import fs from "node:fs/promises";
    import { syncBuiltinESMExports } from "node:module";
    fs.rename = async () => {
      process.send("staged");
      await new Promise(resolve => setTimeout(resolve, 10000));
    };
    syncBuiltinESMExports();
    const { unregisterEndpoint } = await import(process.argv[1]);
    await unregisterEndpoint(process.argv[2], process.argv[3]);
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, registryURL, dir, first.address], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
  const [state] = await once(child, "message", { signal: AbortSignal.timeout(4000) });
  assert.equal(state, "staged");
  await assert.rejects(unregisterEndpoint(dir, other.address), /busy/);
  const exit = once(child, "exit");
  child.kill("SIGKILL");
  assert.deepEqual(await exit, [null, "SIGKILL"]);
  assert.equal(await readFile(snapshot, "utf8"), before);
  const stage = snapshot + ".revoke." + first.address;
  assert.equal((await lstat(stage)).mode & 0o777, 0o600);
  const next = await registerEndpoint(dir, first);
  assert.notEqual(next.address, first.address);
  await assert.rejects(resolveEndpoint(dir, first.address), /not found/);
  assert.deepEqual(await listEndpoints(dir), [other, next]);
  assert.deepEqual(await readdir(dir), ["endpoints.json"]);
});

test("listing retries a partial ENOSPC revoke from the committed snapshot", async t => {
  const { dir, snapshot, sessionId, listen } = await fixture(t);
  const first = await registerEndpoint(dir, { sessionId, socketPath: (await listen()).socketPath });
  const other = await registerEndpoint(dir, { sessionId, socketPath: (await listen("b.sock")).socketPath });
  const script = `
    import fs from "node:fs/promises";
    import { syncBuiltinESMExports } from "node:module";
    const open = fs.open;
    fs.open = async (path, ...args) => {
      const file = await open(path, ...args);
      if (path.includes(".revoke.")) file.writeFile = async () => {
        await file.write("[");
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      };
      return file;
    };
    syncBuiltinESMExports();
    const { unregisterEndpoint } = await import(process.argv[1]);
    await unregisterEndpoint(process.argv[2], process.argv[3]);
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, registryURL, dir, first.address], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ENOSPC/);
  assert.equal(await readFile(snapshot + ".revoke." + first.address, "utf8"), "[");
  assert.deepEqual(await listEndpoints(dir), [other]);
  assert.deepEqual(await readdir(dir), ["endpoints.json"]);
});

test("independent writers serialize registrations and revoke without losing a binding", async t => {
  const { dir, sessionId, listen } = await fixture(t);
  const old = await registerEndpoint(dir, { sessionId, socketPath: (await listen()).socketPath });
  const sockets = await Promise.all(Array.from({ length: 5 }, (_, i) => listen(i + ".sock")));
  const run = promisify(execFile);
  async function writer(input: string | { socketPath: string; sessionId: string }) {
    const script = `
      const { registerEndpoint, unregisterEndpoint } = await import(process.argv[1]);
      const data = JSON.parse(process.argv[3]);
      const write = typeof data === "string" ? unregisterEndpoint : registerEndpoint;
      console.log(JSON.stringify(await write(process.argv[2], data)));
    `;
    const args = ["--input-type=module", "-e", script, registryURL, dir, JSON.stringify(input)];
    const { stdout } = await run(process.execPath, args, { timeout: 5000 });
    return JSON.parse(stdout);
  }
  const [removed, ...peers] = await Promise.all([
    writer(old.address), ...sockets.map(({ socketPath }) => writer({ socketPath, sessionId })),
  ]);
  assert.equal(removed, true);
  await assert.rejects(resolveEndpoint(dir, old.address), /not found/);
  assert.deepEqual(new Set(await listEndpoints(dir)), new Set(peers));
});

test("an unpublished attempt can be abandoned without publishing its stage or hiding existing shares", async t => {
  const { dir, sessionId, listen, snapshot } = await fixture(t);
  const peer = await registerEndpoint(dir, { sessionId, socketPath: (await listen()).socketPath });
  const candidate = { sessionId, socketPath: (await listen("other.sock")).socketPath, attemptId: randomUUID() };
  await writeFile(snapshot + ".register", "{", { mode: 0o600 });
  await assert.rejects(listEndpoints(dir), /interrupted/);
  assert.equal(await unregisterEndpoint(dir, candidate), false);
  assert.deepEqual(await listEndpoints(dir), [peer]);
  assert.deepEqual(await readdir(dir), ["endpoints.json"]);
});

test("recovery rejects linked or non-private staging files without altering them", async t => {
  const { dir, snapshot, root, sessionId, listen } = await fixture(t);
  const { socketPath } = await listen();
  const peer = await registerEndpoint(dir, { sessionId, socketPath });
  const other = join(root, "other");
  await writeFile(other, "partial", { mode: 0o600 });
  for (const path of [snapshot + ".register", snapshot + ".revoke." + peer.address]) {
    for (const makeLink of [symlink, link]) {
      await makeLink(other, path);
      await assert.rejects(listEndpoints(dir), /Unsafe/);
      await assert.rejects(unregisterEndpoint(dir, peer.address), /Unsafe/);
      await assert.rejects(resolveEndpoint(dir, peer.address), /Unsafe/);
      assert.equal(await readFile(other, "utf8"), "partial");
      await unlink(path);
    }
    await writeFile(path, "{");
    await chmod(path, 0o644);
    await assert.rejects(unregisterEndpoint(dir, peer.address), /Unsafe/);
    await unlink(path);
  }
  assert.equal(await unregisterEndpoint(dir, peer.address), true);
});

test("receipt loss: revoke only the matching attempt, session and socket", async t => {
  const { dir, sessionId, listen } = await fixture(t);
  const { socketPath } = await listen();
  const proof = { sessionId, socketPath, attemptId: randomUUID() };
  await registerEndpoint(dir, proof);
  const other = await registerEndpoint(dir, { sessionId, socketPath: (await listen("other.sock")).socketPath });
  assert.equal(await unregisterEndpoint(dir, { ...proof, sessionId: randomUUID() }), false);
  assert.equal(await unregisterEndpoint(dir, { ...proof, socketPath: other.socketPath }), false);
  assert.equal(await unregisterEndpoint(dir, proof), true);
  assert.deepEqual(await listEndpoints(dir), [other]);
});

test("receipt loss: a pinned attempt can retire a vanished socket but never its replacement", async t => {
  const { dir, sessionId, listen, snapshot } = await fixture(t);
  const { server, socketPath } = await listen();
  const pending = { sessionId, socketPath, attemptId: randomUUID() };
  const data = { ...pending, alias: "review", body: "not metadata" };
  const peer = await registerEndpoint(dir, data);
  assert.equal("attemptId" in peer, false);
  assert.equal((await readFile(snapshot, "utf8")).includes("not metadata"), false);
  await assert.rejects(registerEndpoint(dir, { ...pending, attemptId: "not an id" }), /attempt/);
  await assert.rejects(unregisterEndpoint(dir, { sessionId, socketPath }), /exact registration/);
  assert.equal(await unregisterEndpoint(dir, { ...pending, sessionId: randomUUID() }), false);
  await close(server);
  assert.equal(await unregisterEndpoint(dir, pending), true);
  assert.deepEqual(JSON.parse(await readFile(snapshot, "utf8")), []);
  await listen();
  const replacement = await registerEndpoint(dir, { ...pending, attemptId: randomUUID() });
  assert.equal(await unregisterEndpoint(dir, pending), false);
  assert.equal(await unregisterEndpoint(dir, { ...pending, address: peer.address }), false);
  assert.deepEqual(await listEndpoints(dir), [replacement]);
  assert.equal(await unregisterEndpoint(dir, { ...pending, address: replacement.address }), true);
});

test("source helper forwards the pending attempt across socket replacement and hides it from list", async t => {
  const { root, sessionId, listen } = await fixture(t);
  const { socketPath, server } = await listen();
  const cli = fileURLToPath(new URL("../src/message.ts", import.meta.url));
  function run(action: string, data?: object) {
    const result = spawnSync(process.execPath, [cli, action], {
      env: { HOME: root }, input: JSON.stringify(data), encoding: "utf8", timeout: 3000,
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const first = { sessionId, socketPath, attemptId: randomUUID() };
  run("register", first);
  await close(server);
  await listen();
  const next = { ...first, attemptId: randomUUID() };
  await assert.rejects(registerEndpoint(join(root, ".shipgang-peers"), first), /already bound/);
  const { address } = run("register", next);
  assert.deepEqual(run("revoke-own", first), { removed: false });
  assert.deepEqual(run("list"), [{ address }]);
  assert.deepEqual(run("revoke-own", next), { removed: true });
});

test("rejects insecure directories and linked, malformed or duplicate snapshots without overwriting them", async (t) => {
  const { dir, root, snapshot, sessionId, listen } = await fixture(t);
  const { socketPath } = await listen();
  const data = { sessionId, socketPath };
  const other = join(root, "other");
  await mkdir(other, { mode: 0o700 });
  await symlink(other, dir);
  await assert.rejects(registerEndpoint(dir, data), /directory/);
  await assert.rejects(registerEndpoint(join(dir, "subdir"), data), /Symlinked/);
  assert.deepEqual(await readdir(other), []);
  await unlink(dir);
  await mkdir(dir);
  await chmod(dir, 0o755);
  await assert.rejects(listEndpoints(dir), /0700/);
  await chmod(dir, 0o700);
  const { address } = await registerEndpoint(dir, data);
  await chmod(snapshot, 0o644);
  await assert.rejects(resolveEndpoint(dir, address), /Unsafe/);
  await chmod(snapshot, 0o600);
  const backup = join(other, "snapshot");
  await rename(snapshot, backup);
  const saved = await readFile(backup, "utf8");
  for (const makeLink of [link, symlink]) {
    await makeLink(backup, snapshot);
    await assert.rejects(listEndpoints(dir));
    await assert.rejects(registerEndpoint(dir, data));
    await assert.rejects(unregisterEndpoint(dir, address));
    assert.equal(await readFile(backup, "utf8"), saved);
    await unlink(snapshot);
  }
  const [row] = JSON.parse(saved);
  for (const text of ["{", "[{}]", JSON.stringify([row, row]), JSON.stringify([{ ...row, vendor: "other" }])]) {
    await writeFile(snapshot, text, { mode: 0o600 });
    await assert.rejects(resolveEndpoint(dir, address));
    await assert.rejects(registerEndpoint(dir, data));
    assert.equal(await readFile(snapshot, "utf8"), text);
  }
  assert.deepEqual(await readdir(dir), ["endpoints.json"]);
});
