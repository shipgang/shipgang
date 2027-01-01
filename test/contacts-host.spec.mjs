import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { connect } from "node:net";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { lanRelay, Machine, remote, Session, TOOL } from "./contacts-fixture.mjs";

const POLL = 4000;
const listens = port => new Promise(resolve => {
  const socket = connect(port, "127.0.0.1").once("connect", () => { socket.destroy(); resolve(true); }).once("error", () => resolve(false));
});
/** For what a real process does in its own time: the relay a session started, or its end. */
async function until(check, what) {
  for (let i = 0; i < 250; i++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail("never: " + what);
}
/** Stop hosting says so once the relay has ended, which the relay does in its own time. */
async function stop(session, m) {
  const stopping = session.stopHosting();
  await until(async () => !await listens(m.hostPort), "the relay ends once the choice is off");
  await m.advance(1000);
  return stopping;
}
const LINE = /^\/shipgang join 127\.0\.0\.1:\d+ [A-Z0-9]{5}-[A-Z0-9]{5} [\w+/]{43}=$/;
const pinOf = line => line.split(" ").at(-1);

test("Host here runs the relay and joins this machine; a second machine of its name gets its own; another session takes the relay over, and Stop ends it from any session", async t => {
  const m = await new Machine().hosts(t);
  const a = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  const b = await new Session(m, { id: "b", cwd: "/work/b", remote }).start();
  assert.deepEqual(await a.hosting(), { state: "off", stopped: false, previous: false });
  const said = await a.host();
  assert.match(said.line ?? said.say, LINE);
  assert.match(await a.slash(""), /^Joined as "machine"/);
  assert.deepEqual([await a.hosting(), await b.hosting()], [{ state: "on", line: said.line }, { state: "on", line: said.line }], "one line while its code is open");
  const other = new Machine();
  const c = await new Session(other, { id: "c", cwd: "/work/c", remote }).start();
  assert.match(await c.slash(said.line.replace("/shipgang ", "")), /^Joined the relay at 127\.0\.0\.1:\d+ as "machine-2"/);
  assert.match(await c.slash(said.line.replace("/shipgang ", "")), /^Joined the relay at 127\.0\.0\.1:\d+ as "machine-2"/, "the same machine again with its used line: its key is known");
  const late = await new Session(new Machine(), { id: "l", cwd: "/work/l", remote }).start();
  assert.match(await late.slash(said.line.replace("/shipgang ", "")), /No join code is open\. On the machine that hosts, open \/shipgang machines and choose Add a machine\./, "a used line");
  assert.match(await c.slash(""), /^Joined as "machine-2"/, "and the join stays");
  const next = await a.hosting();
  assert.match(next.line, LINE);
  assert.notEqual(next.line, said.line, "its code was used: the page has a new one by itself");
  assert.match(await c.slash(next.line.replace("/shipgang ", "")), /^Joined the relay at 127\.0\.0\.1:\d+ as "machine-2"/, "the same machine again keeps its name");
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(m.real, "relay.json"), "utf8")).machines), ["machine", "machine-2"]);

  await a.type("a long task");
  // Typing can cut a's ask short; a asks again within its second on its machine's clock, and until then the relay takes
  // a for a terminal that may be gone.
  await m.advance(1000);
  // b has not asked the relay yet, so the one terminal open there is a.
  const [toA, ...more] = JSON.parse((await c.use(TOOL)).result).filter(p => p.id.startsWith("relay:one:"));
  assert.equal(more.length, 0);
  const waits = /id ([\w-]+)/.exec((await c.use(TOOL, { to: toA.id, text: "For a only" })).result)[1];
  await m.advance(POLL);
  await a.end();
  await until(async () => !await listens(m.hostPort), "the relay ends with the session that ran it");
  // The port alone: the page's own look starts the relay, and here nobody looks.
  await until(async () => { await m.advance(POLL); return listens(m.hostPort); }, "another open session starts it");
  assert.equal(pinOf((await b.hosting()).line), pinOf(said.line), "the same relay");
  await other.advance(POLL * 2);
  assert.match(await c.slash(""), /^Joined as "machine-2"/);
  assert.match((await c.use(TOOL, { status: waits })).result, /"state":"ended".*closed before it was shown/, "what waited for the hosting terminal ended with it");

  const d = await new Session(m, { id: "d", cwd: "/work/d", remote }).start();
  assert.equal((await stop(d, m)).ok, true, "Stop ends a relay another session runs");
  assert.deepEqual(await b.hosting(), { state: "off", stopped: true, previous: true });
  await m.advance(POLL * 8);
  assert.equal(await listens(m.hostPort), false, "no session starts it again");
  const again = await b.host();
  assert.equal(pinOf(again.line ?? again.say), pinOf(said.line), "Host here brings the same relay back");
  assert.match(await b.slash(""), /^Joined as "machine"/, "and this machine did not join a second time");

  // Later run by hand or as a service, with the choice still "on": Stop hosting could not end it.
  await stop(b, m);
  writeFileSync(join(m.real, "host"), "on\n");
  const byHand = spawn(process.execPath, [fileURLToPath(new URL("../plugin/dist/relay.mjs", import.meta.url)), "--listen", "127.0.0.1", "--port", String(m.hostPort), "--state", join(m.real, "relay.json")], { stdio: "ignore" });
  t.after(() => byHand.kill("SIGKILL"));
  await until(() => listens(m.hostPort), "the relay run by hand");
  assert.deepEqual(await b.hosting(), { state: "off", stopped: false, previous: true }, "a joined relay, not one to stop");
  writeFileSync(join(m.real, "host"), "off\n");
  assert.deepEqual(await b.hosting(), { state: "off", stopped: false, previous: true }, "and after Stop hosting, still connected");
  assert.match(await b.slash(""), /^Joined as "machine"/);
});

test("Host here pressed in two sessions at once makes one relay with one key; a relay that outlived its session is found by its key, and one whose session was killed ends by itself; claude -p never starts it", async t => {
  const m = await new Machine().hosts(t);
  const a = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  const b = await new Session(m, { id: "b", cwd: "/work/b", remote }).start();
  const [x, y] = await Promise.all([a.host(), b.host()]);
  assert.match(x.line ?? x.say, LINE);
  assert.match(y.line ?? y.say, LINE);
  assert.equal(pinOf(x.line), pinOf(y.line));
  await until(() => m.relays.filter(r => r.exitCode === null && r.signalCode === null).length === 1, "all but one start end");

  // No session.end. A relay that does not see its session go, behind a wrapper of node for one, stays.
  a.kill();
  b.kill();
  const e = await new Session(m, { id: "e", cwd: "/work/e", remote }).start();
  const found = await e.hosting();
  assert.deepEqual([found.state, pinOf(found.line)], ["on", pinOf(x.line)]);
  for (const r of m.relays) r.kill("SIGKILL");
  await until(async () => !await listens(m.hostPort), "the relay is gone");
  e.kill();
  const p = await new Session(m, { id: "p", cwd: "/work/p", remote, headless: true }).start();
  await m.advance(POLL * 4);
  assert.equal(await listens(m.hostPort), false, "claude -p does not host");
  await p.end();
  await new Session(m, { id: "f", cwd: "/work/f", remote }).start();
  await until(() => listens(m.hostPort), "the next interactive session brings it back");

  // A press that fails once the relay answers leaves hosting on: another press may have reported it running.
  const up = await new Machine().hosts(t);
  const g = await new Session(up, { id: "g", cwd: "/work/g", remote }).start();
  const h = await new Session(new Machine(), { id: "h", cwd: "/work/h", remote }).start();
  up.hold = async path => {
    if (path !== "/join") return;
    up.hold = undefined;
    // Another machine takes the code this press is about to join with.
    assert.match(await h.slash((await g.hosting()).line.replace("/shipgang ", "")), /^Joined the relay/);
  };
  assert.equal((await g.host()).ok, false);
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.equal(readFileSync(join(up.real, "host"), "utf8"), "on\n");
  assert.equal(await listens(up.hostPort), true, "the relay runs on for the machine that joined it");

  // A session killed outright tells nobody: the relay sees its parent go.
  const lone = await new Machine().hosts(t);
  writeFileSync(join(lone.real, "host"), "on\n");
  const argv = [fileURLToPath(new URL("../plugin/dist/relay.mjs", import.meta.url)), "--hosted", "--listen", "127.0.0.1", "--port", String(lone.hostPort), "--state", join(lone.real, "relay.json")];
  const session = spawn(process.execPath, ["-e", `console.log(require("node:child_process").spawn(process.execPath, ${JSON.stringify(argv)}, { stdio: "ignore" }).pid); setInterval(() => {}, 1000);`],
    { stdio: ["ignore", "pipe", "ignore"] });
  const pid = Number(await new Promise(resolve => session.stdout.once("data", resolve)));
  t.after(() => { try { process.kill(pid, "SIGKILL"); } catch { /* ended, as it should */ } });
  await until(() => listens(lone.hostPort), "its relay runs");
  session.kill("SIGKILL");
  await until(async () => !await listens(lone.hostPort), "the relay of a killed session ends by itself");
});

test("a program with another key on the relay's port is an error on the page, and gets nothing", async t => {
  const lan = await lanRelay(t);
  const port = Number(lan.address.split(":")[1]);
  const fresh = await new Machine().hosts(t);
  fresh.hostPort = port;
  const a = await new Session(fresh, { id: "a", cwd: "/work/a", remote }).start();
  const no = await a.host();
  assert.equal(no.ok, false);
  assert.match(no.say, /^Another program has port \d+ of this machine, so the relay cannot start\./);
  assert.deepEqual(await a.hosting(), { state: "off", stopped: false, previous: false }, "the choice does not stay on");
  assert.match(await a.slash(""), /^Not joined/);
  const tried = fresh.relays.length;
  assert.ok(tried <= 5, "a few starts for one press");
  await fresh.advance(POLL * 4);
  assert.equal(fresh.relays.length, tried, "and no session goes on starting one");

  // A machine that hosted before, with that program now where its relay was.
  const m = await new Machine().hosts(t);
  const b = await new Session(m, { id: "b", cwd: "/work/b", remote }).start();
  assert.equal((await b.host()).ok, true);
  await stop(b, m);
  const state = join(m.real, "relay.json");
  writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, "utf8")), port }));
  writeFileSync(join(m.real, "host"), "on\n");
  const seen = await b.hosting();
  assert.equal(seen.state, "error");
  assert.match(seen.say, /^Another program answers at 127\.0\.0\.1:\d+, with a key that is not this relay's\. Nothing was sent to it\./);
  assert.equal(JSON.parse(readFileSync(lan.state, "utf8")).machines.machine, undefined, "nothing joined it");
  assert.equal((await b.stopHosting()).ok, true, "Stop does not wait for that program to end");

  // A machine that hosts, with neither a Tailscale nor a LAN address for a while: its terminals start the relay less and
  // less often, and once the address is back it hosts within a minute.
  const away = await new Machine().hosts(t);
  away.offline = true;
  writeFileSync(join(away.real, "host"), "on\n");
  for (const id of ["o1", "o2", "o3"]) await new Session(away, { id, cwd: "/work/" + id, remote }).start();
  await away.advance(3 * 60_000);
  const starts = away.relays.length;
  assert.ok(starts >= 3 && starts <= 3 * 8, "a few starts in three minutes, not one each 4 s: " + starts);
  away.offline = false;
  await until(async () => { await away.advance(POLL); return listens(away.hostPort); }, "hosts again once it has an address");
  assert.ok(away.relays.length - starts <= 3 * 2, "within a minute");
});
