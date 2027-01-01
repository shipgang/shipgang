// Closes that come while a receive is still starting, as an app that stops during a slow join, and what a close leaves running.
import { after, mock, test } from "node:test";
import { spawn } from "node:child_process";
import fs, { readdir } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import { connect, createServer, type Socket } from "node:net";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openGang } from "../src/gang.ts";
import { folderOf } from "../src/local-files.ts";
import { dir, gang, machine } from "./relay-fixture.ts";
import { freshHome, removeHomes } from "./support.ts";

after(removeHomes);

// Every connection reaches the relay only after a pause, as over a slow network.
async function slowPath(port: number, ms: number) {
  const open: Socket[] = [];
  const server = createServer(socket => {
    open.push(socket);
    socket.on("error", () => {});
    setTimeout(() => {
      const up = connect(port, "127.0.0.1").on("error", () => socket.destroy());
      open.push(up);
      socket.pipe(up).pipe(socket);
    }, ms);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { port: typeof address === "object" && address ? address.port : 0, stop: () => {
    for (const socket of open) socket.destroy();
    server.close();
  } };
}

test("a close during a join that never ends does not wait for it: no receive was sent, so there is nothing to close there", async () => {
  const [, cluster = "", pin = ""] = readFileSync(join(dir, "join"), "utf8").trim().split(/\s+/);
  const open: Socket[] = [];
  const shut = createServer(socket => void open.push(socket.on("error", () => {})));
  await new Promise<void>(resolve => shut.listen(0, "127.0.0.1", resolve));
  const address = shut.address();
  try {
    const home = machine(false);
    mkdirSync(join(home, ".shipgang-machines"), { mode: 0o700, recursive: true });
    writeFileSync(join(home, ".shipgang-machines", "join"), "127.0.0.1:" + (typeof address === "object" && address ? address.port : 0) + " " + cluster + " " + pin + "\n", { mode: 0o600 });
    const app = await gang("held", home);
    const receiving = app.receive(() => "yes", { machines: true });
    await sleep(200);
    const began = performance.now();
    await app.close();
    await receiving;
    assert.ok(performance.now() - began < 1_000, "close took " + Math.round(performance.now() - began) + " ms");
  } finally {
    for (const socket of open) socket.destroy();
    shut.close();
  }
});

test("a close during a slow join ends the receive that was starting: no other machine reaches the app after", async () => {
  const [where = "", cluster = "", pin = ""] = readFileSync(join(dir, "join"), "utf8").trim().split(/\s+/);
  const slow = await slowPath(Number(where.split(":").at(-1)), 1_500);
  try {
    const home = machine(false);
    mkdirSync(join(home, ".shipgang-machines"), { mode: 0o700, recursive: true });
    writeFileSync(join(home, ".shipgang-machines", "join"), "127.0.0.1:" + slow.port + " " + cluster + " " + pin + "\n", { mode: 0o600 });
    const app = await gang("closing", home);
    let ran = 0;
    const receiving = app.receive(() => String(++ran), { machines: true });
    await sleep(200);
    await app.close();
    await receiving;
    await sleep(5_000);
    const asker = await gang("asker", machine());
    assert.deepEqual((await asker.list()).filter(c => c.name.startsWith("closing@")).map(c => c.name), []);
    assert.equal(ran, 0);
  } finally {
    slow.stop();
  }
});

for (const earlier of [false, true]) {
  test("a receive called while close runs" + (earlier ? ", after another receive," : "") + " opens a host of its own, and close ends", { timeout: 10_000 }, async () => {
    const home = await freshHome();
    const app = await openGang({ name: "late", join: false, onPair: () => {} }, home);
    const asker = await openGang({ name: "asker", join: false, onPair: () => {} }, home);
    try {
      if (earlier) await app.receive(() => "first");
      const closing = app.close();
      await app.receive(() => "yes");
      await closing;
      assert.equal((await asker.ask("late", "Ready?", { signal: AbortSignal.timeout(3_000) })).text, "yes");
    } finally {
      await Promise.all([app.close(), asker.close()]);
    }
  });
}

test("a first host start that fails after close and a newer receive leaves the newer host to the next close", { timeout: 10_000 }, async () => {
  const home = await freshHome();
  const folder = folderOf(home);
  const gate = Promise.withResolvers<void>();
  let first = true;
  const real = fs.mkdir.bind(fs);
  mock.method(fs, "mkdir", async (...args: Parameters<typeof fs.mkdir>) => {
    if (args[0] !== folder || !first) return real(...args);
    first = false;
    await gate.promise;
    throw new Error("the first start fails");
  });
  syncBuiltinESMExports();
  try {
    const app = await openGang({ name: "late", join: false, onPair: () => {} }, home);
    const failing = assert.rejects(app.receive(() => "first"), { message: "the first start fails" });
    const closing = app.close();
    await app.receive(() => "yes");
    gate.resolve();
    await failing;
    await closing;
    await app.close();
    assert.deepEqual((await readdir(folder)).filter(f => f.endsWith(".sock")), []);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
});

// In a process of its own, as only the process's exit shows what a close left running.
const stuck = `import { Collector } from ${JSON.stringify(new URL("../src/receive.ts", import.meta.url).href)};
const started = Promise.withResolvers();
let first = true;
const collector = new Collector(async (body, signal) => {
  if (body.op === "claim") return { claim: "mine" };
  if (body.op === "shown") return { state: "open", shown: "yes" };
  if (body.op !== "receive") return {};
  if (!first) await new Promise(resolve => signal?.addEventListener("abort", resolve, { once: true }));
  if (!first) return { messages: [], ended: [] };
  first = false;
  return { messages: [{ offer: "o", text: "hi", name: "app", from: "app", mode: "answer", kind: "question", deadline: Date.now() + 60_000 }], ended: [] };
}, "worker", () => (started.resolve(), new Promise(() => {})));
await collector.start();
await started.promise;
await collector.close();`;

test("a handler that never ends does not keep the process alive after close until its question's deadline", { timeout: 20_000 }, async () => {
  const child = spawn(process.execPath, ["--input-type=module", "-e", stuck], { stdio: ["ignore", "inherit", "inherit"] });
  const began = performance.now();
  const kill = setTimeout(() => child.kill("SIGKILL"), 15_000);
  const [code, signal] = await new Promise<[number | null, string | null]>(resolve => child.once("exit", (c, s) => resolve([c, s])));
  clearTimeout(kill);
  assert.deepEqual([code, signal], [0, null], "the process did not end by itself");
  assert.ok(performance.now() - began < 12_000);
});
