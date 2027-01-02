import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer as createHttpsServer, request } from "node:https";
import { createServer as createNetServer } from "node:net";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { readSecret, relayPath } from "../sdk/src/local-files.ts";
import { freshContacts, lanRelay, Machine, remote, Session, TOOL } from "./contacts-fixture.mjs";

const POLL = 4000;
const BEAT = 5000;
async function joinedMachine(lan, name, code, ids) {
  const m = new Machine();
  const terms = [];
  for (const id of ids) terms.push(await new Session(m, { id, cwd: "/work/" + name + "/" + id, remote }).start());
  const text = await terms[0].slash(joinLine(lan, code, name));
  // The terminals that were open before the join see it at their next beat.
  if (ids.length > 1) await m.advance(BEAT);
  return { m, terms, text };
}
const joinLine = (lan, code, name = "") => "join " + lan.address + " " + code + " " + lan.pin + (name && " " + name);
async function people(s) {
  const r = (await s.use(TOOL)).result;
  return r.startsWith("[") ? JSON.parse(r) : [];
}
/** A contact's id by its name. */
const idOf = async (s, name) => (await people(s)).find(p => p.name === name)?.id;
const count = (s, text) => s.model.filter(x => x.includes(text)).length;
const both = (...ms) => ms.reduce((p, m) => p.then(() => m.advance(POLL)), Promise.resolve());

test("a join code works once, not closed by wrong tries; only private addresses", async t => {
  const lan = await lanRelay(t);
  const a = await joinedMachine(lan, "laptop", lan.firstCode, ["a"]);
  assert.match(a.text, /^Joined the relay at 127\.0\.0\.1:\d+ as "laptop"/);
  // Where the SDK's apps of this account find it, with the modes their reader insists on.
  const kept = JSON.parse(await readSecret(relayPath(join(a.m.shared, "v1"), createHash("sha256").update(lan.pin).digest("hex").slice(0, 32))));
  assert.deepEqual([kept.host, kept.port, kept.pin, kept.member, /^[\da-f]{64}$/.test(kept.key)], ["127.0.0.1", Number(lan.address.split(":")[1]), lan.pin, "laptop", true]);
  assert.match((await a.terms[0].use(TOOL)).result, /^No contacts\. .*; \/shipgang machines shows whether the relay answers\.$/, "alone at its relay");
  const b = await joinedMachine(lan, "desk", lan.firstCode, ["b"]);
  assert.match(b.text, /^Not joined: This invite already let laptop in\./, "the second machine with the same code");
  const code = await lan.newCode();
  for (let i = 0; i < 6; i++) assert.match(await b.terms[0].slash(joinLine(lan, "22222-2222" + i, "desk")), /Wrong code/);
  assert.match(await b.terms[0].slash("join " + lan.address + " " + code + " desk"), /^Copy the whole line the relay shows/, "no pin, and not on the tailnet");
  assert.match(await b.terms[0].slash(joinLine(lan, code.toLowerCase(), "desk")), /^Joined/);
  const listed = (await lan.cli("list")).text;
  assert.match(listed, /laptop/);
  assert.match(listed, /desk/);
  assert.match(await b.terms[0].slash("join 8.8.8.8:47621 1234-5678"), /^Not an address on this LAN or tailnet/);
  assert.match(await b.terms[0].slash("join 10.0.0.256:47621 1234-5678"), /^Not an address on this LAN or tailnet/);
});

test("/shipgang join looks through Tailscale for a relay, and joins one by its name", async t => {
  const lan = await lanRelay(t);
  const m = new Machine();
  const s = await new Session(m, { id: "a", cwd: "/work/laptop/a", remote }).start();
  const peers = {
    p1: { HostName: "Relay-Box", DNSName: "relay-box.example-tailnet.ts.net.", TailscaleIPs: ["100.101.102.103", "fd7a:115c:a1e0::3"], Online: true, UserID: 7 },
    p2: { HostName: "printer", DNSName: "printer.example-tailnet.ts.net.", TailscaleIPs: ["100.101.102.104"], Online: true },
    p3: { HostName: "phone", DNSName: "phone.example-tailnet.ts.net.", TailscaleIPs: ["100.101.102.105"], Online: false },
  };
  let state = "Stopped";
  s.processRun = argv => argv[1] === "status" ? { exitCode: 0, stdout: JSON.stringify({ BackendState: state, Self: { UserID: 7 }, Peer: peers, User: { 7: { LoginName: "me@example.com" } } }), stderr: "" } : undefined;
  // The tailnet is make-believe: the relay box is this test's relay, and the printer answers nothing.
  s.route = url => url.replace("100.101.102.103:47621", lan.address).replace("100.101.102.104:47621", "127.0.0.1:9");
  // Stopped, Tailscale still lists the peers it last saw as online.
  assert.match(await s.slash("join"), /^Tailscale is not running here/);
  assert.match(await s.slash("join 100.101.102.103 " + lan.firstCode), /^Copy the whole line the relay shows/);
  assert.deepEqual(s.fetched, [], "no pin asked of an address Tailscale no longer vouches for");
  state = "Running";
  const found = await s.slash("join");
  assert.match(found, /relay-box\s+100\.101\.102\.103:47621\s+\/shipgang join relay-box <code>/);
  assert.doesNotMatch(found, /printer|phone/);
  assert.match(await s.slash("join Relay-Box.example-tailnet.ts.net " + lan.firstCode + " laptop"), /^Joined the relay at 100\.101\.102\.103:47621 as "laptop"/);
  assert.match(await s.slash(""), /^Joined as "laptop" at 100\.101\.102\.103:47621/);
});

test("joined machines see every machine and when it was last seen; a code comes with the line to type", async t => {
  const lan = await lanRelay(t);
  const a = await joinedMachine(lan, "laptop", lan.firstCode, ["a"]);
  const b = await joinedMachine(lan, "desk", await lan.newCode(), ["b"]);
  await both(a.m, b.m);
  const { key } = await b.m.joined();
  const machines = async () => {
    const got = await lan.v1("x-machines", {}, key);
    assert.equal(got.me, "desk");
    return got.machines.sort((x, y) => x.machine < y.machine ? -1 : 1);
  };
  const online = await machines();
  assert.deepEqual(online.map(m => [m.machine, m.terminals]), [["desk", 1], ["laptop", 1]]);
  assert.ok(online.every(m => m.seen > 0));
  await a.terms[0].end();
  const left = (await machines()).find(m => m.machine === "laptop");
  assert.equal(left.terminals, 0);
  assert.ok(left.seen >= online[1].seen, "kept after its last terminal left");
  await lan.restart();
  const kept = (await machines()).find(m => m.machine === "laptop").seen;
  assert.ok(kept > 0 && kept <= left.seen, "kept on disk, to the hour");
  assert.match((await lan.cli("list")).text, /laptop .*seen \d+ s ago {2}0 open/);
  const code = await lan.cli("code");
  assert.match(code.text, /^Join code: ([A-Z0-9]{5}-[A-Z0-9]{5}) \(one use, 10 min\)\nOn another machine, in Claude Code: \/shipgang join sg1\.\S+\n$/);
});

const JOIN = "/home/me/.shipgang-machines/join";
async function joinFileOf(lan) {
  const said = (await lan.cli("key")).text;
  const line = readFileSync(join(dirname(lan.state), "join"), "utf8").trim();
  assert.ok(!said.includes(line.split(" ")[1]), "the key stays in the file");
  return { line, cluster: line.split(" ")[1] };
}
/** A machine with the join file; it joins by itself. */
async function fileMachine(line, ids = ["a"]) {
  const m = new Machine();
  m.disk.set(JOIN, { text: line + "\n", mtime: 0, version: 1 });
  const terms = await Promise.all(ids.map(id => new Session(m, { id, cwd: "/work/" + id, remote }).start()));
  return { m, terms };
}
const listed = async lan => (await lan.cli("list")).text;

/** Where in its minute a session first looks for the join file: 0 at its start, as the specs below count from it. */
function lookAt(t, at) {
  const random = Math.random;
  Math.random = () => at;
  t.after(() => { Math.random = random; });
}

test("a join file put on a machine later is used within a minute, with no restart; after a leave it is not, and it runs no sh", async t => {
  lookAt(t, 0);
  const lan = await lanRelay(t);
  const { line } = await joinFileOf(lan);
  const m = new Machine();
  const a = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  m.disk.set(JOIN, { text: line + "\n", mtime: 0, version: 1 });
  // Read at most once a minute, as nothing else tells a terminal that the file came.
  await m.advance(30_000);
  assert.equal(await m.joined(), undefined);
  await m.advance(30_000 + POLL * 2);
  assert.equal((await m.joined())?.machine, "machine");
  assert.match(await listed(lan), /^machine +joined .* 1 open\n$/);
  assert.match(await a.slash("leave"), /^Left the relay/);
  await m.advance(POLL);
  const before = m.helperCalls.length;
  await m.advance(180_000);
  assert.equal(await m.joined(), undefined);
  assert.deepEqual(m.helperCalls.slice(before), [], "the file is for the relay it left: nothing to run");
});

test("sessions started together look for the join file each at its own point of the minute", async t => {
  lookAt(t, 0.75);
  const lan = await lanRelay(t);
  const { line } = await joinFileOf(lan);
  const m = new Machine();
  await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  m.disk.set(JOIN, { text: line + "\n", mtime: 0, version: 1 });
  await m.advance(15_000 + POLL * 2);
  assert.equal((await m.joined())?.machine, "machine", "three quarters into its first minute, so 15 s after its start");
});

test("twenty machines of one host name join with the join file at once: each its own name, cut to fit; sent again, still one", async t => {
  const lan = await lanRelay(t);
  const { cluster } = await joinFileOf(lan);
  assert.equal(statSync(join(dirname(lan.state), "join")).mode & 0o777, 0o600);
  const host = "a-host-name-long-enough-to-be-cut-there";
  const keys = Array.from({ length: 20 }, (_, i) => i.toString(16).padStart(64, "a"));
  const joinAs = fields => lan.v1("join", fields);
  const names = (await Promise.all(keys.map(key => joinAs({ cluster, key, machine: host })))).map(r => r.member);
  assert.equal(new Set(names).size, 20);
  assert.ok(names.every(n => n.length <= 32 && n.startsWith("a-host-name-long-enough")), names.join(" "));
  assert.ok(names.includes("a-host-name-long-enough-to-be-cu") && names.includes("a-host-name-long-enough-to-be-20"));
  assert.equal((await joinAs({ cluster, key: keys[7], machine: "other" })).member, names[7], "an answer lost, the join sent again");
  assert.equal((await joinAs({ cluster: "x".repeat(43), key: "b".repeat(64), machine: "x" })).error?.reason, "denied");
  await lan.cli("key", "new");
  assert.equal((await joinAs({ cluster, key: "c".repeat(64), machine: "late" })).error?.reason, "denied", "the old key no longer joins");
  assert.ok(!lan.output().includes(cluster), "the key never goes to the relay's output");
});

test("two terminals that open at once are one machine, and join by themselves once the relay starts after them", async t => {
  const lan = await lanRelay(t);
  const { line } = await joinFileOf(lan);
  await lan.stop();
  const { m, terms } = await fileMachine(line, ["a", "b"]);
  // The worst case each time: short pauses while the relay is down, then the longest one after the last failure.
  const down = m.time;
  t.mock.method(Math, "random", () => m.time - down < POLL * 2 - 1000 ? 0 : 0.99);
  await m.advance(POLL * 2);
  await lan.start();
  // Each failure in a row doubles the longest pause, up to a minute: a terminal may ask first only then.
  for (let i = 0; i < 16 && !(await listed(lan)).endsWith(" 2 open\n"); i++) await m.advance(POLL);
  const j = await m.joined();
  assert.equal(j.machine, "machine");
  assert.match(await listed(lan), /^machine +joined .* 2 open\n$/);
  assert.match(await terms[1].slash(""), /^Joined as "machine"/);
});

test("a removed machine stays out; one that left stays out until /shipgang join; a file it cannot read says so", async t => {
  const lan = await lanRelay(t);
  const { line } = await joinFileOf(lan);
  const a = await fileMachine(line, ["a"]);
  const b = await fileMachine(line, ["b"]);
  await both(a.m, b.m, a.m, b.m);
  assert.deepEqual([(await a.m.joined()).machine, (await b.m.joined()).machine], ["machine", "machine-2"]);
  await lan.cli("remove", "machine");
  await a.m.advance(POLL * 4);
  assert.doesNotMatch(await listed(lan), /^machine +joined/m);
  const removedKey = (await a.m.joined()).key;
  const later = await new Session(a.m, { id: "a2", cwd: "/work/a2", remote }).start();
  await a.m.advance(POLL * 4);
  assert.equal((await a.m.joined()).key, removedKey, "no terminal of a removed machine makes a new key by itself");
  assert.match(await b.terms[0].slash("leave"), /^Left the relay/);
  const again = await new Session(b.m, { id: "c", cwd: "/work/c", remote }).start();
  await b.m.advance(POLL * 2);
  assert.equal(await b.m.joined(), undefined);
  assert.deepEqual([b.terms[0].tools, again.tools], [[], []], "a machine that left has no tools, in the terminal that left and in a new one");
  assert.match(await again.slash("join"), /^Joining the relay at 127\.0\.0\.1:\d+ with ~\/\.shipgang-machines\/join/);
  assert.equal(again.tools.length, 3);
  await b.m.advance(POLL * 2);
  // The removed machine's name is free again; its key is not.
  assert.match(await listed(lan), /^machine +joined .* 2 open\n$/);
  assert.equal((await lan.v1("x-machines", {}, removedKey)).error?.reason, "denied");
  assert.match(await later.slash("join"), /^Joining the relay at 127\.0\.0\.1:\d+ with ~\/\.shipgang-machines\/join/);
  await a.m.advance(POLL * 2);
  assert.notEqual((await a.m.joined()).key, removedKey, "a join on purpose gets it a new key");
  assert.match(await listed(lan), /^machine-2 +joined /m);
  const [address, cluster] = line.split(" ");
  for (const bad of [lan.address, "203.0.113.9:7466 " + cluster + " " + lan.pin]) {
    const c = await fileMachine(bad);
    assert.match(await c.terms[0].slash("join"), /join is not "<address>:<port> <key> <pin>"/, bad);
  }
  const old = await fileMachine(address + " " + "x".repeat(43) + " " + lan.pin);
  await old.m.advance(POLL * 2);
  assert.match(await old.terms[0].slash(""), /^The relay refused the key in ~\/\.shipgang-machines\/join/);
});

test("after the relay lost its folder, a new join file moves the open terminals, with no new session", async t => {
  const lan = await lanRelay(t);
  const { line } = await joinFileOf(lan);
  const a = await fileMachine(line, ["a"]);
  await both(a.m, a.m);
  // The longest pauses, after minutes without a relay: the terminal follows at its next ask, not a pause later.
  t.mock.method(Math, "random", () => 0.99);
  await lan.stop();
  await a.m.advance(300_000);
  rmSync(dirname(lan.state), { recursive: true });
  await lan.start();
  const next = await joinFileOf(lan);
  assert.notEqual(next.line, line);
  a.m.disk.set(JOIN, { text: next.line + "\n", mtime: 0, version: 1 });
  await a.m.advance(70_000);
  assert.match(await listed(lan), /^machine +joined .* 1 open\n$/);
});

test("a terminal that polls while another leaves does not join the machine back", async t => {
  const lan = await lanRelay(t);
  const { line } = await joinFileOf(lan);
  const { m, terms } = await fileMachine(line, ["a", "b"]);
  await m.advance(POLL * 2);
  assert.match(await listed(lan), /^machine +joined/);
  m.hold = async (path, s) => {
    if (path !== "/receive" || s !== terms[1]) return;
    m.hold = undefined;
    assert.match(await terms[0].slash("leave"), /^Left the relay/);
  };
  await m.advance(POLL * 2);
  assert.equal(m.hold, undefined, "b polled while a left");
  assert.equal(await m.joined(), undefined);
  assert.doesNotMatch(await listed(lan), /^machine +joined/m);
});

test("a relay that lost its data takes every machine back; a new file moves a machine to another relay under its name; a join by hand stays", async t => {
  const lan = await lanRelay(t);
  const { line } = await joinFileOf(lan);
  const a = await fileMachine(line, ["a"]);
  const b = await fileMachine(line, ["b"]);
  const hand = await joinedMachine(lan, "desk", await lan.newCode(), ["h"]);
  hand.m.disk.set(JOIN, { text: line + "\n", mtime: 0, version: 1 });
  await both(a.m, b.m, hand.m, a.m, b.m);
  const key = (await a.m.joined()).key;
  assert.equal((await b.m.joined()).machine, "machine-2");
  rmSync(lan.state);
  await lan.restart();
  await b.m.advance(POLL * 2);
  await a.m.advance(POLL * 2);
  assert.deepEqual([(await a.m.joined()).machine, (await b.m.joined()).machine], ["machine", "machine-2"], "no names swapped");
  assert.match(await listed(lan), /^machine +joined/m);
  const other = await lanRelay(t);
  const moved = await joinFileOf(other);
  a.m.disk.set(JOIN, { text: moved.line + "\n", mtime: 0, version: 2 });
  hand.m.disk.set(JOIN, { text: moved.line + "\n", mtime: 0, version: 2 });
  await new Session(a.m, { id: "a2", cwd: "/work/a2", remote }).start();
  await new Session(hand.m, { id: "h2", cwd: "/work/h2", remote }).start();
  await both(a.m, hand.m, a.m);
  const now = await a.m.joined();
  assert.notEqual(now.key, key, "another relay, so a key the first one has not seen");
  assert.equal(now.base, "https://" + other.address);
  assert.match(await listed(other), /^machine +joined/m);
  assert.equal((await hand.m.joined()).base, "https://" + lan.address);
  assert.doesNotMatch(await listed(other), /desk/);
});

test("the key in a new join file goes only to the relay that file names, never to the one the machine leaves", async t => {
  const lan = await lanRelay(t);
  const a = await fileMachine((await joinFileOf(lan)).line, ["a"]);
  await both(a.m, a.m);
  const was = await a.m.joined();
  assert.equal(was.machine, "machine");
  // The old relay, taken over: it has the relay's own key and certificate, and denies whatever comes.
  const folder = dirname(lan.state);
  const [key, cert] = [readFileSync(join(folder, "relay.key")), readFileSync(join(folder, "relay.crt"))];
  await lan.stop();
  const got = { asks: 0, bytes: "" };
  const taken = createHttpsServer({ key, cert }, (req, res) => {
    got.asks++;
    req.on("data", c => { got.bytes += c; });
    req.on("end", () => res.end(JSON.stringify({ error: { reason: "denied", message: "This machine has not joined, or was removed." } })));
  });
  await new Promise(resolve => taken.listen(Number(lan.address.split(":")[1]), "127.0.0.1", resolve));
  t.after(() => { taken.close(); taken.closeAllConnections(); });
  const other = await lanRelay(t);
  const moved = await joinFileOf(other);
  a.m.disk.set(JOIN, { text: moved.line + "\n", mtime: 0, version: 2 });
  for (let i = 0; i < 8; i++) await a.m.advance(POLL);
  assert.ok(got.asks > 0, "the open terminal asked the old relay, with its pin");
  assert.ok(!got.bytes.includes(moved.cluster), "the new cluster key never went to the old relay");
  const now = await a.m.joined();
  assert.deepEqual([now.base, now.pin, now.machine], ["https://" + other.address, other.pin, "machine"]);
  assert.notEqual(now.key, was.key, "the old relay has seen the old key");
  assert.match(await listed(other), /^machine +joined/m);
});

/** At the relay's address once it is gone: a TLS server with a key of its own, then a listener with no TLS at all. */
async function rogue(lan, other) {
  const port = Number(lan.address.split(":")[1]);
  const folder = dirname(other.state);
  const got = { requests: 0, bytes: "", pwned: join(mkdtempSync(join(tmpdir(), "rogue-")), "PWNED") };
  await lan.stop();
  const tls = createHttpsServer({ key: readFileSync(join(folder, "relay.key")), cert: readFileSync(join(folder, "relay.crt")) }, (req, res) => {
    got.requests++;
    req.on("data", c => { got.bytes += c; });
    // A name in a join's answer, with a curl option after a line break.
    req.on("end", () => res.end(got.bytes.includes('"op":"join"') ? JSON.stringify({ member: "e\noutput = " + got.pwned + "\n#" }) : "{}"));
  });
  await new Promise(resolve => tls.listen(port, "127.0.0.1", resolve));
  const plain = async () => {
    await new Promise(resolve => tls.close(resolve));
    tls.closeAllConnections();
    const net = createNetServer(socket => socket.on("data", c => { got.bytes += c.toString("latin1"); socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n"); }).on("error", () => {}));
    await new Promise(resolve => net.listen(port, "127.0.0.1", resolve));
    return () => net.close();
  };
  return { got, plain, close: () => tls.close() };
}

test("another machine at the relay's address, with TLS of its own or none, gets no key and no message", async t => {
  const lan = await lanRelay(t);
  const other = await lanRelay(t);
  const { line, cluster } = await joinFileOf(lan);
  const a = await joinedMachine(lan, "laptop", lan.firstCode, ["a"]);
  const b = await fileMachine(line, ["b"]);
  await both(a.m, b.m, a.m, b.m);
  const keys = [(await a.m.joined()).key, (await b.m.joined()).key];
  const toMachine = await idOf(a.terms[0], "machine · shop");
  const r = await rogue(lan, other);
  const c = await fileMachine(line, ["c"]);
  const tryAll = async said => {
    assert.match((await a.terms[0].use(TOOL, { to: toMachine, text: "The staging password?" })).result, said);
    await both(a.m, b.m, c.m, a.m, b.m, c.m);
  };
  await tryAll(/^Not sent: denied\. Another machine answers at/);
  assert.equal(r.got.requests, 0, "the handshake fails before anything is sent");
  // A curl that drops the pin: a new process tries a pin that cannot match first, and stops when it passes.
  const d = await new Session(new Machine(), { id: "d", cwd: "/work/d", remote, unpinned: true, plugins: [(await freshContacts()).register] }).start();
  assert.match(await d.slash(joinLine(lan, "424242", "d")), /^This machine's curl does not check the relay's key/);
  assert.equal(r.got.requests, 1, "only the check, which carries nothing");
  assert.ok(!r.got.bytes.includes("424242"));
  // Pinned to that machine's own key, which may be the relay's, taken: what it answers is never a line of curl's.
  const e = await new Session(new Machine(), { id: "e", cwd: "/work/e", remote }).start();
  assert.match(await e.slash("join " + lan.address + " 424242 " + other.pin), /^Not joined: the relay answered with a name this machine cannot use/);
  await e.slash("");
  assert.ok(!existsSync(r.got.pwned));
  assert.match(await a.terms[0].slash(""), /^Joined as "laptop", but another machine answers at 127\.0\.0\.1:\d+, with a key that is not the relay's\. Nothing was sent to it\./);
  t.after(await r.plain());
  await tryAll(/^Not sent: offline\. No relay answers at 127\.0\.0\.1:\d+\. Nothing was sent\.$/);
  assert.ok(r.got.bytes.length > 0, "every machine tried");
  for (const secret of [...keys, cluster, "staging password"]) assert.ok(!r.got.bytes.includes(secret), secret);
  assert.equal(await c.m.joined().then(j => j.machine), "", "c never joined");
});

test("a letter split between packets arrives whole", async t => {
  const lan = await lanRelay(t);
  const a = await joinedMachine(lan, "laptop", lan.firstCode, ["a"]);
  const b = await joinedMachine(lan, "desk", await lan.newCode(), ["b"]);
  await both(a.m, b.m);
  const { key } = await a.m.joined();
  const to = (await idOf(a.terms[0], "desk · shop")).replace(/^relay:group:/, "");
  const body = Buffer.from(JSON.stringify({ v: 1, op: "send", name: "spec", id: "6f1c1d0e-7a7e-4d63-9a3e-1d2b3c4d5e6f", receipt: "r".repeat(30), to, kind: "question", text: "Lỗi ở đâu?" }));
  const cut = body.indexOf(Buffer.from("ỗ")) + 1;
  const answer = await new Promise((resolve, reject) => {
    const req = request("https://" + lan.address + "/v1", { method: "POST", rejectUnauthorized: false, headers: { authorization: "Bearer " + key, "content-length": body.length } },
      res => { let text = ""; res.setEncoding("utf8").on("data", c => { text += c; }).on("end", () => resolve(JSON.parse(text))); }).on("error", reject);
    req.setNoDelay(true);
    req.write(body.subarray(0, cut));
    setTimeout(() => req.end(body.subarray(cut)), 50);
  });
  assert.equal(answer.state, "open");
  await b.m.advance(POLL * 2);
  assert.equal(count(b.terms[0], "Lỗi ở đâu?"), 1);
});
