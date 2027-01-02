import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { lockDirectory } from "../src/platform/lock.ts";

const fixture = join(import.meta.dirname, "hub-fixture.ts");
type Hub = { version: string; built: number; pid: number; leaving: boolean };

function home(t: TestContext) {
  // Short: the test, unlike the program, connects by the whole path.
  const dir = realpathSync(mkdtempSync(join(process.platform === "darwin" ? "/tmp" : tmpdir(), "sg-hub-")));
  const socket = join(dir, "hub.sock");
  const running = () => execFileSync("ps", ["-axo", "pid=,args="], { encoding: "utf8" }).split("\n")
    .filter(l => l.includes("hub-fixture.ts serve " + dir + " ")).map(l => Number.parseInt(l, 10));
  t.after(() => {
    for (const pid of running()) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir, socket, running,
    need: async (version: string, built = 1) => JSON.parse((await promisify(execFile)(process.execPath, [fixture, "ensure", dir, version, String(built)], { timeout: 30_000 })).stdout) as Hub,
    ask: (path: string, body: object = {}) => new Promise<{ status?: number; body: Record<string, unknown> }>((resolve, reject) => {
      const req = request({ socketPath: socket, path, method: "POST", agent: false }, res => {
        let text = "";
        res.setEncoding("utf8").on("data", d => { text += d; }).on("end", () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
      });
      req.on("error", reject).end(JSON.stringify(body));
    }),
  };
}
async function until(what: string, done: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!done()) {
    assert.ok(Date.now() < end, what);
    // oxlint-disable-next-line no-await-in-loop -- polls another process
    await delay(50);
  }
}
const ten = (need: (version: string) => Promise<Hub>, ...versions: string[]) =>
  Promise.all(Array.from({ length: 10 }, (_, i) => need(versions[i % versions.length]!)));

test("ten sessions that start at once share one background process, and it can be reached by its user alone", async t => {
  const { need, running, socket, dir } = home(t);
  const pids = new Set((await ten(need, "0.9.0")).map(h => h.pid));
  assert.equal(pids.size, 1);
  await until("the starts that lost leave", () => running().length === 1);
  assert.deepEqual(running(), [...pids]);
  assert.equal(statSync(socket).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
});

test("killed without a word, it is started again by whoever needs it next, once", async t => {
  const { need, running } = home(t);
  const { pid } = await need("0.9.0");
  process.kill(pid, "SIGKILL");
  const pids = new Set((await ten(need, "0.9.0")).map(h => h.pid));
  assert.equal(pids.size, 1);
  assert.ok(!pids.has(pid));
  await until("one is left", () => running().length === 1);
});

test("a newer version takes an older one's place; an older one uses the newer as it is, also when both start together", async t => {
  const { need, running, ask } = home(t);
  const old = await need("0.9.0");
  await ten(need, "0.9.0", "0.10.0");
  const now = (await ask("/hello")).body;
  assert.equal(now.version, "0.10.0");
  assert.deepEqual(await need("0.9.0"), now);
  await until("the older one is gone", () => !running().includes(old.pid) && running().length === 1);
  const refused = await ask("/leave", { version: "0.10.0", built: 1 });
  assert.equal(refused.status, 400);
  assert.equal((await ask("/hello")).body.pid, now.pid);
});

test("of one version, the build that was made later takes the place", async t => {
  const { need, running } = home(t);
  const first = await need("0.9.0", 1000);
  const second = await need("0.9.0", 2000);
  assert.notEqual(second.pid, first.pid);
  assert.equal((await need("0.9.0", 1000)).pid, second.pid);
  await until("one is left", () => running().length === 1);
});

test("one that hangs is ended and replaced, since it would keep what it holds", async t => {
  const { need, running } = home(t);
  const { pid } = await need("0.9.0");
  process.kill(pid, "SIGSTOP");
  const next = new Set((await ten(need, "0.9.0")).map(h => h.pid));
  assert.equal(next.size, 1);
  assert.ok(!next.has(pid));
  await until("the one that hung is gone", () => running().length === 1);
});

test("one that was only slow stays, and a process that merely has its old number is never ended", async t => {
  const { dir, socket, need, running } = home(t);
  const { pid } = await need("0.9.0");
  process.kill(pid, "SIGSTOP");
  const asked = need("0.9.0");
  // After the start's own first look and before its second.
  await delay(5000);
  process.kill(pid, "SIGCONT");
  assert.equal((await asked).pid, pid);
  await until("the start that found it silent has decided", () => running().length === 1);
  assert.deepEqual(running(), [pid]);
  process.kill(pid, "SIGKILL");
  await until("it ended", () => !running().includes(pid));

  const silent = createServer(() => {});
  rmSync(socket);
  await once(silent.listen(socket), "listening");
  const stranger = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => { stranger.kill(); silent.close(); });
  writeFileSync(join(dir, "hub.json"), JSON.stringify({ pid: stranger.pid, started: "1" }));
  const next = await need("0.9.0");
  assert.deepEqual(running(), [next.pid]);
  assert.equal(stranger.exitCode ?? stranger.signalCode, null);
});

test("nobody takes the place without the folder's lock, and a start that dies in the middle does not stop the next", async t => {
  const { dir, socket, need, running } = home(t);
  const start = () => spawn(process.execPath, [fixture, "serve", dir, "0.9.0", "1"], { stdio: "ignore" });
  const lock = await lockDirectory(dir);
  const waiting = start();
  await delay(600);
  assert.ok(!existsSync(socket));
  await lock.close();
  await until("it listens once the lock is free", () => existsSync(socket));
  waiting.kill("SIGKILL");
  await once(waiting, "exit");

  for (let ms = 40; ms <= 200; ms += 20) {
    const dying = start();
    // oxlint-disable-next-line no-await-in-loop -- each dies at another moment of its start
    await delay(ms);
    dying.kill("SIGKILL");
  }
  const left = createServer();
  t.after(() => left.close());
  await once(left.listen(socket + ".1"), "listening");
  const { pid } = await need("0.9.0");
  assert.deepEqual(running(), [pid]);
  assert.deepEqual(readdirSync(dir).filter(f => f.startsWith("hub.sock")), ["hub.sock"]);
});

test("with nothing to do it leaves by itself and takes its socket along", async t => {
  const { dir, socket } = home(t);
  const child = spawn(process.execPath, [fixture, "serve", dir, "0.9.0", "1", "300"], { stdio: "ignore" });
  const ended = once(child, "exit");
  await until("it listens", () => existsSync(socket));
  assert.deepEqual(await ended, [0, null]);
  assert.ok(!existsSync(socket));
});

test("while it leaves it takes no new act and says so, and one under way still gets its answer", async t => {
  const { need, ask, running } = home(t);
  const { pid } = await need("0.9.0");
  const under = ask("/slow");
  await delay(100);
  const left = ask("/leave", { version: "0.10.0", built: 1 });
  assert.equal((await left).status, 200);
  const late = await ask("/version");
  assert.deepEqual([late.status, Object.keys(late.body)], [503, ["error"]]);
  assert.deepEqual(await under, { status: 200, body: { version: "0.9.0" } });
  await until("it left", () => !running().includes(pid));
});

test("one that cannot close what it holds leaves all the same", async t => {
  const { need, ask, running } = home(t);
  const { pid } = await need("0.9.0");
  await ask("/stick");
  assert.notEqual((await need("0.10.0")).pid, pid);
  await until("it left", () => !running().includes(pid));
});

test("it knows when it was last asked for something", async t => {
  const { need, ask } = home(t);
  await need("0.9.0");
  await delay(100);
  const since = Date.now();
  assert.ok(Number((await ask("/asked")).body.at) >= since);
});

test("an act it does not know does nothing and says so", async t => {
  const { need, ask } = home(t);
  await need("0.9.0");
  assert.deepEqual(await ask("/version"), { status: 200, body: { version: "0.9.0" } });
  const { status, body } = await ask("/later-act");
  assert.equal(status, 404);
  assert.match(String(body.error), /cannot do this\. Nothing was done/);
});
