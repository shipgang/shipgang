import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect, createServer } from "node:net";
import { syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { hosting } from "../src/hub/hosting.ts";

const RELAY = join(import.meta.dirname, "../plugin/dist/relay.mjs");
const listens = port => new Promise(resolve => {
  const socket = connect(port, "127.0.0.1").once("connect", () => { socket.destroy(); resolve(true); }).once("error", () => resolve(false));
});
async function until(check, what) {
  for (let i = 0; i < 400; i++) { if (await check()) return; await wait(20); }
  assert.fail("never: " + what);
}
const ended = child => child.exitCode !== null || child.signalCode !== null;

async function machine(t) {
  const home = mkdtempSync(join(tmpdir(), "sg-hosting-"));
  const folder = join(home, "machines"), own = join(home, "hub"), script = join(home, "plugin/1/dist/relay.mjs");
  mkdirSync(folder, { mode: 0o700 });
  mkdirSync(own, { mode: 0o700 });
  mkdirSync(dirname(script), { recursive: true });
  copyFileSync(RELAY, script);
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const children = [];
  const run = (args, cwd) => { const child = spawn(process.execPath, args, { cwd, stdio: "ignore" }); children.push(child); return child; };
  t.after(async () => {
    for (const child of children) if (!ended(child)) { child.kill("SIGKILL"); await once(child, "exit"); }
    await until(async () => !await listens(port), "the relay ends with what started it");
    rmSync(home, { recursive: true, force: true });
  });
  return {
    port, script,
    starts: () => existsSync(join(folder, "starts")) ? readFileSync(join(folder, "starts"), "utf8").length : 0,
    choose: on => writeFileSync(join(folder, "host"), on ? "on\n" : "off\n"),
    hub: (built = 1) => run([join(import.meta.dirname, "hosting-hub.mjs"), folder, script, String(port), String(built)], own),
    relay: (...more) => run([script, "--listen", "127.0.0.1", "--port", String(port), "--state", join(folder, "relay.json"), ...more]),
    pid: async () => Number(readFileSync(join(own, "hub.json"), "utf8") && JSON.parse(readFileSync(join(own, "hub.json"), "utf8")).pid),
    ask: (path, body = {}) => new Promise((resolve, reject) => {
      request({ socketPath: join(own, "hub.sock"), path, method: "POST", agent: false }, res => {
        let text = "";
        res.setEncoding("utf8").on("data", part => { text += part; }).on("end", () => resolve(JSON.parse(text)));
      }).on("error", reject).end(JSON.stringify(body));
    }),
  };
}
/** The relay as the system sees it: who listens on that port. */
const relayOf = async hub => {
  const ps = spawn("/bin/ps", ["-A", "-o", "pid=,ppid="], { stdio: ["ignore", "pipe", "ignore"] });
  let text = "";
  for await (const part of ps.stdout) text += part;
  const line = text.split("\n").map(l => l.trim().split(/\s+/).map(Number)).find(([, parent]) => parent === hub.pid);
  return line?.[0];
};

test("while this machine hosts, the background process stays with no session and no page and keeps one relay running; Stop ends both", async t => {
  const m = await machine(t);
  m.choose(true);
  const hub = m.hub();
  await until(() => listens(m.port), "it hosts with nobody asking");
  await wait(2500);
  assert.equal(ended(hub), false, "past its time with nothing to do");

  // 0 by SIGTERM, as the relay itself ends once this machine's addresses changed.
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    const relay = await relayOf(hub);
    process.kill(relay, signal);
    await until(async () => { const now = await relayOf(hub); return now && now !== relay && listens(m.port); }, "another after " + signal);
  }
  const both = await Promise.all([m.ask("/relay/host"), m.ask("/relay/host")]);
  assert.deepEqual(both, [{}, {}], "a press while it runs starts nothing");

  m.choose(false);
  await until(() => ended(hub), "it leaves once it hosts no more");
  assert.equal(await listens(m.port), false);
});

test("killed, its relay ends too, and the next one hosts again; asked to leave by a newer one, it takes its relay with it", async t => {
  const m = await machine(t);
  m.choose(true);
  const first = m.hub();
  await until(() => listens(m.port), "it hosts");
  first.kill("SIGKILL");
  await until(async () => !await listens(m.port), "its relay sees it go");
  const second = m.hub();
  await until(() => listens(m.port), "the next one hosts");

  const asked = Date.now();
  await m.ask("/leave", { version: "1", built: 2 });
  await until(() => ended(second), "it leaves for the newer one");
  assert.ok(Date.now() - asked < 2000, "its relay is told to end, not only killed for being late");
  assert.equal(await listens(m.port), false, "and leaves no relay behind");
  m.hub(2);
  await until(() => listens(m.port), "the newer one hosts");
});

test("a relay that another program runs here is left alone, and its place taken once it ends", async t => {
  const m = await machine(t);
  m.choose(true);
  const theirs = m.relay("--hosted", "--instance", "a-session-of-0.8");
  await until(() => listens(m.port), "theirs runs");
  const hub = m.hub();
  await until(() => m.ask("/hello").then(() => true, () => false), "it runs");
  assert.deepEqual(await m.ask("/relay/host"), {});
  await wait(2500);
  assert.equal(m.starts(), 0, "it starts none beside it");
  theirs.kill("SIGKILL");
  await until(async () => await relayOf(hub) && listens(m.port), "then it hosts");
});

test("with its own files gone, as after an uninstall, it leaves and its relay ends", async t => {
  const m = await machine(t);
  m.choose(true);
  const hub = m.hub();
  await until(() => listens(m.port), "it hosts");
  rmSync(m.script);
  await until(() => ended(hub), "it leaves");
  assert.equal(await listens(m.port), false);
});

test("an uninstalled plugin whose folder Claude Code keeps hosts no more; an updated one goes on", async t => {
  const m = await machine(t);
  const old = dirname(dirname(m.script)), now = join(dirname(old), "2");
  mkdirSync(now);
  m.choose(true);
  const hub = m.hub();
  await until(() => listens(m.port), "it hosts");
  writeFileSync(join(old, ".orphaned_at"), "1");
  await wait(1500);
  assert.equal(ended(hub), false, "an update: the next version is there");
  assert.ok(await listens(m.port));
  writeFileSync(join(now, ".orphaned_at"), "1");
  await until(() => ended(hub), "it leaves");
  assert.equal(await listens(m.port), false);
});

const passing = t => async seconds => { for (let i = 0; i < seconds; i++) { t.mock.timers.tick(1000); await new Promise(resolve => setImmediate(() => setImmediate(() => setImmediate(resolve)))); } };
const relay = ends => () => {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => setImmediate(() => child.emit("close", 0)) });
  setImmediate(() => ends(child));
  return child;
};

test("hosting for nobody does not keep the background process once no session was there for ten minutes", async t => {
  const folder = mkdtempSync(join(tmpdir(), "sg-hosting-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
  writeFileSync(join(folder, "host"), "on\n");
  const group = state => writeFileSync(join(folder, "relay.json"), JSON.stringify(state));
  let held = 0, asked = Date.now();
  const h = hosting(folder, RELAY, () => { held++; return () => { held--; }; }, () => {}, () => asked, relay(child => child.stdout.emit("data", "listening")));
  const pass = passing(t), here = { here: {} };
  group({ machines: here });
  await pass(590);
  assert.equal(held, 1, "an invite for one machine may still be open");
  await pass(20);
  assert.equal(held, 0);
  asked = Date.now();
  await pass(1);
  assert.equal(held, 1, "a session is there again");
  asked = 0;
  await pass(1);
  assert.equal(held, 0);
  group({ machines: here, several: { until: Date.now() + 60_000, joined: [] } });
  await pass(1);
  assert.equal(held, 1, "an invite for several machines is open");
  await pass(61);
  assert.equal(held, 0);
  group({ machines: { ...here, laptop: {} } });
  await pass(1);
  assert.equal(held, 1, "another machine is in the group");
  await h.close();
});

for (const [why, code, said] of [["as with no address", 3, { say: "No address." }], ["as on a port another program holds", 2, { taken: true }]]) test("a relay that cannot start, " + why + ", is tried less and less often, and at once on a press or a new address; the reason is its last word", async t => {
  const folder = mkdtempSync(join(tmpdir(), "sg-hosting-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  writeFileSync(join(folder, "host"), "on\n");
  let starts = 0, works = false;
  const h = hosting(folder, RELAY, () => () => {}, () => {}, Date.now, relay(child => {
    starts++;
    if (works) return child.stdout.emit("data", "listening");
    child.stderr.emit("data", "a warning\nNo address.\n");
    child.emit("close", code);
  }));
  const pass = passing(t);
  await pass(180);
  assert.ok(starts >= 4 && starts <= 7, "a few starts in three minutes: " + starts);
  const before = starts;
  assert.deepEqual(await h.routes["/relay/host"]({}), said);
  assert.equal(starts, before + 1);
  works = true;
  t.mock.method(os, "networkInterfaces", () => ({ en0: [{ address: "192.168.7.7" }] }));
  syncBuiltinESMExports();
  await pass(1);
  assert.equal(starts, before + 2);
  await pass(120);
  assert.equal(starts, before + 2, "no second one starts beside it");
  assert.equal(await h.routes["/relay/host"]({}), undefined);
  await h.close();
  t.mock.restoreAll();
  syncBuiltinESMExports();
});
