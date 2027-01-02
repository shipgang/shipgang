import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { freshContacts, lanRelay, Machine, remote, Session, TOOL } from "./contacts-fixture.mjs";

const POLL = 4000;
const BEAT = 5000;
const joinLine = (lan, code, name = "") => "join " + lan.address + " " + code + " " + lan.pin + (name && " " + name);
async function joinedMachine(lan, name, code, ids) {
  const m = new Machine();
  const terms = [];
  for (const id of ids) terms.push(await new Session(m, { id, cwd: "/work/" + name + "/" + id, remote }).start());
  const text = await terms[0].slash(joinLine(lan, code, name));
  if (ids.length > 1) await m.advance(BEAT);
  return { m, terms, text };
}
async function people(s) {
  const r = (await s.use(TOOL)).result;
  return r.startsWith("[") ? JSON.parse(r) : [];
}
const ones = (list, machine) => list.filter(p => p.id.startsWith("relay:one:") && p.name.endsWith("@" + machine));
const count = (s, text) => s.model.filter(x => x.includes(text)).length;
const both = (...ms) => ms.reduce((p, m) => p.then(() => m.advance(POLL)), Promise.resolve());
// Machine.quiet() reads 15 ms without I/O as idle, which a loaded machine can spend in one hook: wait for the thing itself.
/** The env of a file helper whose disk fails as fs-faults.mjs says. */
const faulty = fault => ({ ...process.env, NODE_OPTIONS: "--import=" + pathToFileURL(join(import.meta.dirname, "fs-faults.mjs")), FS_FAULT: fault });
const ticking = async (m, ok) => { for (const end = Date.now() + 5000; !ok(); await m.advance(500)) if (Date.now() > end) return false; return true; };
/** Two joined machines, laptop with terminal a1 and desk with b, each listed at the other. */
async function pair(t) {
  const lan = await lanRelay(t);
  const a = await joinedMachine(lan, "laptop", lan.firstCode, ["a1"]);
  const b = await joinedMachine(lan, "desk", await lan.newCode(), ["b"]);
  await both(a.m, b.m);
  return { lan, a, b, a1: a.terms[0], tb: b.terms[0] };
}

test("a claim whose answer was lost is asked for again, and the message shows", async t => {
  const { a, a1, tb } = await pair(t);
  let lost = 0;
  a.m.lose = path => path === "/claim" && lost++ === 0;
  const id = /id ([\w-]+)/.exec((await tb.use(TOOL, { to: ones(await people(tb), "laptop")[0].id, text: "Lost once" })).result)[1];
  await a.m.advance(POLL * 2);
  assert.equal(lost, 2, "the claim, then the same claim again");
  assert.equal(count(a1, "Lost once"), 1);
  assert.match((await tb.use(TOOL, { status: id })).result, /"state":"shown"/);
});

test("a message claimed but still queued behind the person's prompt when the session closes was never shown", async t => {
  const { a, a1, tb } = await pair(t);
  a1.typesFirst = true;
  const id = /id ([\w-]+)/.exec((await tb.use(TOOL, { to: ones(await people(tb), "laptop")[0].id, text: "Behind your prompt" })).result)[1];
  assert.ok(await ticking(a.m, () => a1.queue.some(x => x.includes("Behind your prompt"))), "claimed, and waiting behind the person's turn");
  assert.equal(a1.queue.filter(x => x.includes("Behind your prompt")).length, 1);
  assert.equal(count(a1, "Behind your prompt"), 0);
  await a1.end();
  a1.kill();
  assert.match((await tb.use(TOOL, { status: id })).result, /"state":"ended".*closed before it was shown/);
});

test("the asking terminal is told once that its question ended unshown, and that it can ask again", async t => {
  const { a, b, a1, tb } = await pair(t);
  a1.typesFirst = true;
  await tb.use(TOOL, { to: ones(await people(tb), "laptop")[0].id, text: "Behind your prompt" });
  assert.ok(await ticking(a.m, () => a1.queue.some(x => x.includes("Behind your prompt"))));
  await a1.end();
  a1.kill();
  await tb.complete();
  assert.ok(await ticking(b.m, () => count(tb, "No answer from") > 0));
  await b.m.advance(POLL * 2);
  assert.deepEqual(tb.model.filter(x => x.includes("No answer from")).map(x => /No answer from [^:]+: ([^<]*?)(?= Show it)/.exec(x)?.[1]),
    ["its terminal closed before it was shown. You can ask again."]);
});

test("a question shown and left unanswered when the terminal closes ends without asking again", async t => {
  const { a, b, a1, tb } = await pair(t);
  await tb.use(TOOL, { to: ones(await people(tb), "laptop")[0].id, text: "Seen, then closed" });
  assert.ok(await ticking(a.m, () => count(a1, "Seen, then closed") === 1));
  await a1.end();
  a1.kill();
  await tb.complete();
  assert.ok(await ticking(b.m, () => count(tb, "No answer from") > 0));
  await b.m.advance(POLL * 2);
  assert.deepEqual(tb.model.filter(x => x.includes("No answer from")).map(x => /No answer from [^:]+: ([^<]*?)(?= Show it)/.exec(x)?.[1]),
    ["its terminal closed before it answered."]);
});

test("a receive still on its way when the terminal ends reaches the relay before the close, so the terminal reads as closed", async t => {
  const { a, a1, tb } = await pair(t);
  const to = ones(await people(tb), "laptop")[0].id;
  let reached, release;
  const there = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  a.m.hold = path => path === "/receive" ? (reached(), gate) : undefined;
  const moving = a.m.advance(POLL);
  await there;
  const ending = a1.end();
  await new Promise(resolve => setTimeout(resolve, 300));
  release();
  await Promise.all([ending, moving]);
  a.m.hold = undefined;
  assert.match((await tb.use(TOOL, { to, text: "Still there?" })).result, /^Not sent: denied\. Terminal .* is closed or not shared/);
});

test("a receive still on its way when the terminal stops being shared reaches the relay before the close", async t => {
  const { a, a1, tb } = await pair(t);
  const to = ones(await people(tb), "laptop")[0].id;
  let reached, release;
  const there = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  a.m.hold = path => path === "/receive" ? (reached(), gate) : undefined;
  const moving = a.m.advance(POLL);
  await there;
  const ending = a1.share(false);
  await new Promise(resolve => setTimeout(resolve, 300));
  release();
  await Promise.all([ending, moving]);
  a.m.hold = undefined;
  assert.match((await tb.use(TOOL, { to, text: "Still there?" })).result, /^Not sent: denied\. Terminal .* is closed or not shared/);
});

test("a machine removed from the relay joins again with a new code, under a new key, and asks at once", async t => {
  const { lan, a, a1, tb } = await pair(t);
  const removed = (await a.m.joined()).key;
  await lan.cli("remove", "laptop");
  await a.m.advance(POLL * 2);
  let release;
  const first = new Promise(resolve => { release = resolve; });
  a.m.hold = path => path === "/receive" ? first : undefined;
  let said;
  const joining = a1.slash(joinLine(lan, await lan.newCode(), "laptop")).then(text => (said = text));
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(said, undefined, "Joined is said once the first receive of the new membership answered");
  a.m.hold = undefined;
  release();
  assert.match(await joining, /^Joined the relay/);
  const now = await a.m.joined();
  assert.notEqual(now.key, removed);
  assert.equal(a.m.membership(lan.pin).key, now.key, "the apps on this machine get the new key too");
  assert.match((await a1.use(TOOL, { to: ones(await people(a1), "desk")[0].id, text: "Back now?" })).result, /^Sent/);
  await both(tb.machine, tb.machine);
  const id = /<contact-message id="([^"]+)"/.exec(tb.model.find(x => x.includes("Back now?")))[1];
  assert.match((await tb.use(TOOL, { replyTo: id, text: "Welcome back" })).result, /^Sent/);
  await both(a.m, tb.machine, a.m);
  assert.equal(count(a1, "Welcome back"), 1);
});

test("a terminal of a removed machine is told once, without opening the Machines page", async t => {
  const { lan, a, a1 } = await pair(t);
  await lan.cli("remove", "laptop");
  // Refused at each ask, a minute apart.
  await a.m.advance(150_000);
  assert.ok(a1.fetched.filter(p => p === "/receive").length >= 3);
  assert.deepEqual(a1.toasts, ["This machine was removed from the relay · /shipgang"]);
  assert.match(await a1.slash(""), /^\S+ removed this machine\. Not joined to a relay\./);
});

test("a key an app of this machine joined with again is used at once, with nothing kept from the old one", async t => {
  const { lan, a, a1 } = await pair(t);
  await lan.cli("remove", "laptop");
  await a.m.advance(POLL * 2);
  // As the SDK does for a join the person gives an app: a new key in the shared file.
  const key = "e".repeat(64);
  assert.equal((await lan.v1("join", { code: await lan.newCode(), key, machine: "laptop" })).member, "laptop");
  const name = createHash("sha256").update(lan.pin).digest("hex").slice(0, 32) + ".json";
  const path = join(a.m.shared, "v1", "relays", name);
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), key }));
  assert.match((await a1.use(TOOL, { to: ones(await people(a1), "desk")[0].id, text: "Through the app's key?" })).result, /^Sent/);
});

test("a question asked before the terminal's first receive waits for it; with none in a few seconds it is not sent, and a busy relay says so at once", async t => {
  const { lan, a, b, a1, tb } = await pair(t);
  const to = ones(await people(a1), "desk")[0].id;
  await lan.stop();
  const a2 = await new Session(a.m, { id: "a2", cwd: "/work/laptop/a2", remote }).start();
  // Minutes without a relay: its next ask is the longest pause away, unless the question wakes it.
  t.mock.method(Math, "random", () => 0.99);
  await a.m.advance(70_000);
  await lan.start();
  await b.m.advance(POLL * 2);
  assert.match((await a2.use(TOOL, { to, text: "What time is it?" })).result, /^Sent/);
  await both(b.m, b.m);
  const id = /<contact-message id="([^"]+)"/.exec(tb.model.find(x => x.includes("What time is it?")))[1];
  assert.match((await tb.use(TOOL, { replyTo: id, text: "Noon here" })).result, /^Sent/);
  await both(a.m, b.m, a.m);
  assert.equal(count(a2, "Noon here"), 1);
  a.m.answer = path => path === "/receive" && { error: { reason: "busy", message: "too many receivers" } };
  const a3 = await new Session(a.m, { id: "a3", cwd: "/work/laptop/a3", remote }).start();
  // At once, with the clock still: asking again would not help.
  const asked = await Promise.race([a3.use(TOOL, { to, text: "Anyone?" }), new Promise(resolve => setTimeout(() => resolve({ result: "still waiting" }), 1000))]);
  assert.match(asked.result, /^Not sent: denied\. Nothing was sent: this terminal gets no messages, so no answer could come back\. The relay is busy: too many receivers$/);
});

test("a terminal that just joined can ask at once: its first receive is not held", async t => {
  const lan = await lanRelay(t);
  await joinedMachine(lan, "desk", lan.firstCode, ["b"]);
  const m = new Machine({ waits: true });
  const s = await new Session(m, { id: "a", cwd: "/work/laptop/a", remote }).start();
  let release;
  const first = new Promise(resolve => { release = resolve; });
  m.hold = path => path === "/receive" ? first : undefined;
  let said;
  const joining = s.slash(joinLine(lan, await lan.newCode(), "laptop")).then(text => (said = text));
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(said, undefined, "Joined is said once the first receive answered");
  m.hold = undefined;
  release();
  assert.match(await joining, /^Joined the relay/);
  assert.match((await s.use(TOOL, { to: ones(await people(s), "desk")[0].id, text: "Free now?" })).result, /^Sent/);
});

const JOIN = "/home/me/.shipgang-machines/join";
test("a leave is kept with the membership: the join file does not bring the machine back, even to a new plugin store; a join given does", async t => {
  const lan = await lanRelay(t);
  await lan.cli("key");
  const line = readFileSync(join(dirname(lan.state), "join"), "utf8").trim();
  const m = new Machine();
  m.disk.set(JOIN, { text: line + "\n", mtime: 0, version: 1 });
  const s = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  await m.advance(POLL * 2);
  const { pin } = await m.joined();
  assert.match(await s.slash("leave"), /^Left the relay/);
  const kept = m.membership(pin);
  assert.deepEqual([kept.left, kept.key, kept.pin, typeof kept.host, typeof kept.port], [true, undefined, pin, "string", "number"]);
  // Another Claude Code configuration on this account has a store of its own.
  m.entries.clear();
  const again = await new Session(m, { id: "c", cwd: "/work/c", remote }).start();
  await m.advance(POLL * 2);
  assert.equal(await m.joined(), undefined);
  assert.match(await again.slash("join"), /^Joining the relay at 127\.0\.0\.1:\d+ with ~\/\.shipgang-machines\/join/);
  await m.advance(POLL * 2);
  assert.equal(typeof (await m.joined())?.key, "string");
  assert.equal(m.membership(pin).left, undefined);
});

test("a membership file ShipGang cannot use is named with its fix; the rest of /shipgang works and leave still leaves", async t => {
  const lan = await lanRelay(t);
  const a = await joinedMachine(lan, "laptop", lan.firstCode, ["a1"]);
  const a1 = a.terms[0];
  const name = createHash("sha256").update(lan.pin).digest("hex").slice(0, 32) + ".json";
  const path = join(a.m.shared, "v1", "relays", name);
  const says = new RegExp("ShipGang cannot use /home/me/\\.shipgang/v1/relays/" + name.replace(".", "\\.") + ": .*\\(chmod 600 ");
  const good = readFileSync(path, "utf8");
  writeFileSync(path, "{ not json");
  assert.match(await a1.slash(""), says);
  assert.match((await a1.use(TOOL)).result, says);
  assert.match((await a1.use(TOOL, { to: "relay:one:x@desk", text: "Hi" })).result, says);
  // Read by another process, which checks the file's mode first.
  writeFileSync(path, good);
  chmodSync(path, 0o644);
  const fresh = async id => new Session(a.m, { id, cwd: "/work/" + id, remote, plugins: [(await freshContacts()).register] }).start();
  const later = await fresh("a2");
  assert.match(await later.slash(""), /ShipGang cannot use its membership of this relay: .*\.json is not a file of this user with mode 0600\./);
  // As the SDK's apps refuse it: a folder others can open is not made private behind the person's back.
  chmodSync(path, 0o600);
  chmodSync(dirname(path), 0o755);
  assert.match(await (await fresh("a3")).slash(""), /ShipGang cannot use its membership of this relay: .*\/relays must have mode 0700\./);
  assert.equal(statSync(dirname(path)).mode & 0o777, 0o755);
  chmodSync(dirname(path), 0o700);
  chmodSync(path, 0o644);
  assert.match(await later.slash("leave"), /^Left the relay here\. ShipGang cannot use .* the relay was not told/);
  assert.equal(a.m.membership(lan.pin).left, true);
  assert.equal(await a.m.joined(), undefined);
});

test("with no home folder a join says so, and writes no key anywhere", async t => {
  const lan = await lanRelay(t);
  const m = new Machine();
  const s = await new Session(m, { id: "h", cwd: "/work/h", remote, env: { HOME: undefined } }).start();
  assert.match(await s.slash(joinLine(lan, lan.firstCode, "nohome")), /no home folder to keep the relay's key in, so it cannot join/);
  assert.equal(m.shared, undefined, "no membership file was made");
  assert.deepEqual([...m.disk.keys()].filter(p => p.includes(".shipgang/")), []);
  assert.doesNotMatch((await lan.cli("list")).text, /nohome/);
});

test("a join file others can read is closed to them before it is used, also through a link", async t => {
  const lan = await lanRelay(t);
  await lan.cli("key");
  const line = readFileSync(join(dirname(lan.state), "join"), "utf8").trim();
  const open = await new Machine().hosts(t);
  writeFileSync(join(open.real, "join"), line + "\n", { mode: 0o644 });
  chmodSync(join(open.real, "join"), 0o644);
  await new Session(open, { id: "a", cwd: "/work/a", remote }).start();
  await open.advance(POLL * 2);
  assert.equal(statSync(join(open.real, "join")).mode & 0o777, 0o600);
  assert.equal(typeof (await open.joined())?.key, "string");
  const linked = await new Machine().hosts(t);
  writeFileSync(join(linked.real, "elsewhere"), line + "\n", { mode: 0o644 });
  chmodSync(join(linked.real, "elsewhere"), 0o644);
  symlinkSync(join(linked.real, "elsewhere"), join(linked.real, "join"));
  await new Session(linked, { id: "b", cwd: "/work/b", remote }).start();
  await linked.advance(POLL * 2);
  assert.equal(statSync(join(linked.real, "elsewhere")).mode & 0o777, 0o600, "as with dotfiles kept elsewhere and linked");
  assert.equal(typeof (await linked.joined())?.key, "string");
});

test("a leave whose write fails keeps this machine joined, so apps and terminals agree, and says why", async t => {
  const { lan, a, a1 } = await pair(t);
  // As on a full disk: the membership file cannot be replaced.
  a.m.helperEnv = faulty("rename");
  // Thrown: /shipgang says it failed, and the Machines page shows the error.
  await assert.rejects(a1.slash("leave"), /ENOSPC/);
  assert.deepEqual(readdirSync(join(a.m.shared, "v1", "relays")).filter(f => !f.endsWith(".json")), [], "the key written for it went with it");
  assert.equal(typeof (await a.m.joined())?.key, "string", "the plugin still points at it");
  assert.equal(a.m.membership(lan.pin).left, undefined, "and the key an app of the SDK uses is still there");
  a.m.helperEnv = undefined;
  assert.match(await a1.slash("leave"), /^Left the relay/);
});

test("a write of the membership that fails partway leaves no part of the key behind", async t => {
  const { a, a1 } = await pair(t);
  // As on a full disk: the copy stops after some of the key.
  a.m.helperEnv = faulty("partial");
  await assert.rejects(a1.slash("leave"), /ENOSPC/);
  assert.deepEqual(readdirSync(join(a.m.shared, "v1", "relays")).filter(f => !f.endsWith(".json")), []);
});

test("a join file others can open, whose mode cannot be changed, is not used and says how to fix it; one of 0600 still is", async t => {
  const lan = await lanRelay(t);
  await lan.cli("key");
  const line = readFileSync(join(dirname(lan.state), "join"), "utf8").trim();
  const m = await new Machine().hosts(t);
  writeFileSync(join(m.real, "join"), line + "\n");
  chmodSync(join(m.real, "join"), 0o644);
  // As on a read-only mount: chmod of the join file fails.
  m.helperEnv = faulty("chmod-join");
  const s = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  await m.advance(POLL * 2);
  assert.equal(await m.joined(), undefined);
  assert.match(await s.slash("join"), /^\/home\/me\/\.shipgang-machines\/join is open to other users and could not be set to 0600 \(EROFS[^)]*\); set it with chmod 600/);
  chmodSync(join(m.real, "join"), 0o600);
  await new Session(m, { id: "b", cwd: "/work/b", remote }).start();
  await m.advance(POLL * 2);
  assert.equal(typeof (await m.joined())?.key, "string");
});

test("a join path that is a folder keeps its mode, and nothing joins with it", async t => {
  const m = await new Machine().hosts(t);
  mkdirSync(join(m.real, "join"));
  chmodSync(join(m.real, "join"), 0o755);
  await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  await m.advance(POLL * 2);
  assert.equal(statSync(join(m.real, "join")).mode & 0o777, 0o755);
  assert.equal(await m.joined(), undefined);
});

test("a question asked as a place at a busy relay came free is sent", async t => {
  const { a, a1 } = await pair(t);
  const to = ones(await people(a1), "desk")[0].id;
  a.m.answer = path => path === "/receive" && { error: { reason: "busy", message: "too many receivers" } };
  const a3 = await new Session(a.m, { id: "a3", cwd: "/work/laptop/a3", remote }).start();
  await a.m.advance(POLL);
  assert.match(await a3.slash(""), /the relay is busy: too many receivers$/);
  a.m.answer = undefined;
  // With the clock still: the busy answer of the last ask does not decide; a fresh one does.
  const asked = await Promise.race([a3.use(TOOL, { to, text: "Free now?" }), new Promise(resolve => setTimeout(() => resolve({ result: "still waiting" }), 2000))]);
  assert.match(asked.result, /^Sent/);
});

test("a terminal told busy whose relay then stops says it is not at the relay, not that the relay is busy", async t => {
  const { lan, a, a1 } = await pair(t);
  const to = ones(await people(a1), "desk")[0].id;
  a.m.answer = path => path === "/receive" && { error: { reason: "busy", message: "too many receivers" } };
  const a3 = await new Session(a.m, { id: "a3", cwd: "/work/laptop/a3", remote }).start();
  await a.m.advance(POLL);
  assert.match(await a3.slash(""), /the relay is busy: too many receivers$/);
  a.m.answer = undefined;
  await lan.stop();
  await a.m.advance(POLL * 2);
  const asked = a3.use(TOOL, { to, text: "Anyone?" });
  await a.m.advance(4000);
  assert.match((await asked).result, /not at the relay yet, so no answer could come back. Nothing was sent; send it again in a moment.$/);
});

test("a relay that is busy says so: a send reads its words, and /shipgang tells a terminal it gets nothing meanwhile", async t => {
  const { a, a1, tb } = await pair(t);
  const busy = text => ({ error: { reason: "busy", message: text } });
  tb.machine.answer = path => path === "/send" && busy("this sender has 1000 messages kept here; send again once some have ended and been forgotten");
  assert.match((await tb.use(TOOL, { to: ones(await people(tb), "laptop")[0].id, text: "Hi" })).result,
    /^Not sent: denied\. The relay is busy: this sender has 1000 messages kept here; send again once some/);
  a.m.answer = path => path === "/receive" && busy("this member already has 256 receivers open here; close one first");
  await a.m.advance(POLL);
  assert.match(await a1.slash(""), /\. This terminal gets no messages: the relay is busy: this member already has 256 receivers open here; close one first$/);
  a.m.answer = undefined;
  await a.m.advance(POLL * 4);
  assert.match(await a1.slash(""), /^Joined as "laptop" at 127\.0\.0\.1:\d+\.\n/);
});

test("a relay that lost its data takes the machine back by its join file, and an ask right then is still answered", async t => {
  const lan = await lanRelay(t);
  await lan.cli("key");
  const line = readFileSync(join(dirname(lan.state), "join"), "utf8").trim();
  const withFile = async id => {
    const m = new Machine();
    m.disk.set(JOIN, { text: line + "\n", mtime: 0, version: 1 });
    return { m, s: await new Session(m, { id, cwd: "/work/" + id + "/" + id, remote }).start() };
  };
  const a = await withFile("a");
  const b = await withFile("b");
  await both(a.m, b.m, a.m, b.m);
  const to = ones(await people(a.s), (await b.m.joined()).machine)[0].id;
  rmSync(lan.state);
  await lan.restart();
  await b.m.advance(POLL * 2);
  // Its ask is refused, so the join file takes it back as a new member, whose group is not the old one; asked right then.
  const joins = () => a.s.fetched.filter(p => p === "/join").length;
  const before = joins();
  for (let i = 0; i < 40 && joins() === before; i++) await a.m.advance(250);
  assert.equal(joins(), before + 1);
  assert.match((await a.s.use(TOOL, { to: ones(await people(a.s), (await b.m.joined()).machine)[0]?.id ?? to, text: "Still there?" })).result, /^Sent/);
  await both(b.m, b.m);
  const id = /<contact-message id="([^"]+)"/.exec(b.s.model.find(x => x.includes("Still there?")))[1];
  assert.match((await b.s.use(TOOL, { replyTo: id, text: "Yes" })).result, /^Sent/);
  await both(a.m, b.m, a.m);
  assert.equal(count(a.s, "Yes"), 1);
});
