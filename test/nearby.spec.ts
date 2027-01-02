// Machines find each other: loopback only, so nothing here is multicast or sent to this computer's networks.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { setFind } from "../src/live/find.ts";
import type { LiveMachines, LiveNearby } from "../src/live/format.ts";
import { announced, announcement, answerSign, answerText, publicOf } from "../sdk/src/invite.ts";
import { nearbyOf } from "../src/live/nearby.ts";
import { readLive } from "../src/live/reader.ts";
import { Fleet } from "../src/mcp/fleet.ts";
import { startLive } from "../src/mcp/live.ts";
import { Nearby, NOTES, Refusal, refusalNote } from "../src/mcp/nearby.ts";
import { Members } from "../src/relay/members.ts";
import { machineNodes, machineRequest } from "../src/board/machines.ts";

const LOOP = "127.0.0.1";
const MINUTE = 60_000;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const PIN = "A".repeat(43) + "=";
const EVIL = "E".repeat(43) + "=";
const seedOf = (n: string) => sha("seed " + n);
const pub = (n: string) => publicOf(seedOf(n));
/** A packet as a machine of that seed sends it. */
const signed = (seed: string, p: object) => announcement(seed, JSON.stringify(p));
const textOf = (b: Buffer) => JSON.parse(b.subarray(64).toString("utf8")) as Record<string, unknown>;

function home(t: TestContext, on: boolean | "never" = true) {
  const dir = mkdtempSync(join(tmpdir(), "b1-near-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (on !== "never") setFind(dir, on);
  return dir;
}
/** One machine: its own home, hearing only loopback, sending only to the ports given. */
function machine(t: TestContext, name: string, o: { dir?: string; port?: number; to?: () => number[]; relayState?: string } = {}) {
  const seen: (LiveNearby | undefined)[] = [];
  const dir = o.dir ?? home(t);
  const n = new Nearby({ home: dir, relays: join(dir, "relays"), relayState: o.relayState ?? join(dir, "none.json"), name, port: o.port ?? 0, bind: LOOP, interfaces: () => [],
    targets: async () => (o.to?.() ?? []).map(p => LOOP + ":" + p), addresses: () => [LOOP], allow: ip => ip === LOOP, publish: v => seen.push(v) });
  t.after(() => n.stop());
  const seed = () => readFileSync(join(dir, "nearby.key"), "utf8").trim();
  return { n, dir, seen, last: () => seen.at(-1), seed, key: () => publicOf(seed()) };
}
type Hears = { hear(buf: Buffer, ip: string, now: number, port?: number): Promise<void>; heard: Map<string, { address: string }> };
/** Hears whatever it is handed, from any address, as the socket would pass it on. */
async function bare(t: TestContext) {
  const dir = home(t);
  const seen: (LiveNearby | undefined)[] = [];
  const n = new Nearby({ home: dir, relays: join(dir, "relays"), relayState: join(dir, "none.json"), name: "me", port: 0, bind: LOOP, interfaces: () => [],
    targets: async () => [], allow: () => true, publish: v => seen.push(v) });
  t.after(() => n.stop());
  await n.look();
  const me = publicOf(readFileSync(join(dir, "nearby.key"), "utf8").trim());
  const h = n as unknown as Hears;
  return { n, seen, me, h, view: () => nearbyOf(JSON.parse(JSON.stringify(seen.at(-1) ?? null)))!,
    hear: (seed: string, p: object, ip: string, at: number) => h.hear(signed(seed, { sg: 1, key: publicOf(seed), t: at, from: [ip], ...p }), ip, at) };
}
async function until<T>(get: () => T | undefined | false, what: string) {
  for (let i = 0; i < 200; i++) { const v = get(); if (v) return v; await new Promise(r => setTimeout(r, 10)); }
  assert.fail("never: " + what);
}
async function receiver(t: TestContext) {
  const s = createSocket("udp4");
  const got: Buffer[] = [];
  s.on("message", b => got.push(b));
  await new Promise<void>(r => s.bind(0, LOOP, () => r()));
  t.after(() => s.close());
  return { port: s.address().port, got, s };
}
const sendTo = (s: Socket, port: number, text: string | Buffer) => new Promise<void>(r => s.send(text, port, LOOP, () => r()));

test("two homes hear each other by name and public key; each packet is signed, and nothing else of either is sent", async t => {
  const a = machine(t, "mini", { to: () => [b.n.port!] });
  const b = machine(t, "studio", { to: () => [a.n.port!] });
  await Promise.all([a.n.look(), b.n.look()]);
  await a.n.look(); await b.n.look();
  const heardA = await until(() => a.last()?.machines[0], "mini hears studio");
  const heardB = await until(() => b.last()?.machines[0], "studio hears mini");
  assert.deepEqual([heardA.name, heardA.key, heardA.address, heardA.host], ["studio", b.key(), LOOP, undefined]);
  assert.deepEqual([heardB.name, heardB.key], ["mini", a.key()]);
  const r = await receiver(t);
  const c = machine(t, "third", { to: () => [r.port] });
  await c.n.look();
  const buf = await until(() => r.got[0], "an announcement");
  const packet = textOf(buf);
  assert.deepEqual(Object.keys(packet).sort(), ["from", "key", "name", "sg", "t"], "a machine alone says its format, name, public key, when and from where, and nothing more");
  assert.deepEqual(packet.from, [LOOP]);
  assert.equal(packet.key, c.key());
  assert.ok(announced(c.key(), buf.subarray(64).toString("utf8"), buf.subarray(0, 64)), "signed by that key");
  assert.ok(!buf.includes(c.seed()), "never the seed itself");
});

test("a machine that joined says it is gone, so the others drop it at once; only its own newer word does that, and an older program hears no announcement", async t => {
  const r = await receiver(t);
  const a = machine(t, "studio", { to: () => [r.port] });
  await a.n.look();
  await until(() => r.got[0], "an announcement");
  mkdirSync(join(a.dir, "relays"));
  writeFileSync(join(a.dir, "relays", "a".repeat(32) + ".json"), JSON.stringify({ host: LOOP, port: 1, pin: PIN, key: "b".repeat(64), member: "studio" }));
  await a.n.look();
  const last = textOf(await until(() => r.got[1], "its last word"));
  assert.deepEqual([last.gone, last.name], [true, undefined], "without a name it announces nothing, as an older program reads it");
  await a.n.look(Date.now() + 21_000);
  const sent = r.got.length;
  await a.n.look(Date.now() + 30_000);
  assert.equal(r.got.length, sent, "then it is quiet");

  const q = await receiver(t);
  const dir = home(t), own = join(dir, "relay.json");
  mkdirSync(join(dir, "relays"));
  writeFileSync(own, JSON.stringify({ port: 1, pin: PIN, machines: { mini: {} } }));
  writeFileSync(join(dir, "relays", "a".repeat(32) + ".json"), JSON.stringify({ host: LOOP, port: 1, pin: PIN, key: "b".repeat(64), member: "mini" }));
  const host = machine(t, "mini", { dir, relayState: own, to: () => [q.port] });
  await host.n.look();
  await new Promise(r => setTimeout(r, 50));
  assert.equal(q.got.length, 0, "a host whose own relay is away for a look has not gone");
  writeFileSync(join(dir, "relays", "b".repeat(32) + ".json"), JSON.stringify({ host: LOOP, port: 2, pin: EVIL, key: "c".repeat(64), member: "mini" }));
  rmSync(join(dir, "relays", "a".repeat(32) + ".json"));
  await host.n.look(Date.now() + 21_000);
  assert.equal(textOf(await until(() => q.got[0], "its goodbye")).gone, true, "in another relay it has");

  const b = await bare(t);
  const now = Date.now(), ip = "192.168.1.5";
  const names = () => b.view().machines.map(m => m.name);
  await b.hear(seedOf("s"), { name: "studio" }, ip, now);
  await b.h.hear(signed(seedOf("evil"), { sg: 1, key: pub("s"), t: now + 1, from: [ip], gone: true }), ip, now + 1);
  await b.hear(seedOf("s"), { gone: true }, ip, now - 1);
  assert.deepEqual(names(), ["studio"]);
  await b.hear(seedOf("s"), { gone: true }, ip, now + 2);
  assert.deepEqual(names(), []);
});

test("switched off, it says it is gone, so the others drop its card at once", async t => {
  const r = await receiver(t);
  const m = machine(t, "attic", { to: () => [r.port] });
  await m.n.look();
  await until(() => r.got[0], "an announcement");
  setFind(m.dir, false);
  await m.n.look();
  assert.equal(textOf(await until(() => r.got[1], "its last word")).gone, true);
  assert.equal(m.n.port, undefined, "and it holds no port");
});

test("switched off, or before any board was opened here, it holds no port and sends nothing; on again, it does", async t => {
  const r = await receiver(t);
  for (const on of [false, "never"] as const) {
    const m = machine(t, "quiet", { dir: home(t, on), to: () => [r.port] });
    await m.n.look();
    assert.equal(m.n.port, undefined, "no socket at all");
    assert.equal(m.last(), undefined);
    if (on === false) {
      setFind(m.dir, true);
      await m.n.look();
      assert.ok(m.n.port, "on again");
      await until(() => r.got.length, "it announces once on");
      setFind(m.dir, false);
      await m.n.look();
      assert.equal(m.n.port, undefined, "off closes the socket");
      const count = r.got.length;
      await m.n.look();
      assert.equal(r.got.length, count, "and sends nothing more");
    }
  }
  assert.ok(r.got.every(b => textOf(b).name === "quiet"));
});

test("one process per login holds the port and the next takes over when it ends; another login's holder leaves a note", async t => {
  const hold = createSocket({ type: "udp4", reuseAddr: false });
  await new Promise<void>(r => hold.bind(0, LOOP, () => r()));
  const port = hold.address().port;
  const dir = home(t);
  // A sibling server of this login: its pid is in the file and alive.
  const sibling = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
  t.after(() => sibling.kill("SIGKILL"));
  writeFileSync(join(dir, "nearby.pid"), JSON.stringify({ pid: sibling.pid }), { mode: 0o600 });
  const mine = machine(t, "mini", { dir, port });
  await mine.n.look();
  assert.equal(mine.n.port, undefined);
  assert.equal(mine.last(), undefined, "quiet: the sibling finds machines for this login");
  const other = machine(t, "mini", { port });
  await other.n.look();
  assert.equal(other.last()?.note, NOTES.busy, "another login's holder: said once beside the switch");
  hold.close();
  sibling.kill("SIGKILL");
  await new Promise(r => sibling.once("exit", r));
  await mine.n.look(Date.now() + MINUTE);
  assert.equal(mine.n.port, port, "the next one takes the port over");
  assert.equal(JSON.parse(readFileSync(join(dir, "nearby.pid"), "utf8")).pid, process.pid);
});

test("junk does nothing: wrong size, format, key, name, host, invite or signature, a flood, its own echo, or a sender it does not listen to", async t => {
  const a = machine(t, "mini");
  await a.n.look();
  const s = createSocket("udp4");
  t.after(() => s.close());
  const good = (n: string, more = {}) => ({ sg: 1, name: "studio", key: pub(n), t: Date.now(), from: [LOOP], ...more });
  const sig = (n: string, p: object) => signed(seedOf(n), p);
  const junk = [Buffer.alloc(2000, 32), Buffer.alloc(64), sig("0", {}), sig("0", [] as never), Buffer.concat([Buffer.alloc(64), Buffer.from("{")]),
    sig("1", { ...good("1"), sg: 2 }), sig("1", { ...good("1"), key: "ABC" }), signed(a.seed(), { ...good("1"), key: a.key() }),
    sig("2", { ...good("2"), name: "n".repeat(65) }), sig("3", good("3", { host: { port: 70_000, pin: PIN } })), sig("4", good("4", { host: { port: 1, pin: "short" } })),
    sig("5", good("5", { invite: Array(9).fill(pub("x")) })), sig("6", good("6", { invite: ["nothex"] })),
    sig("10", good("10", { t: undefined })), sig("11", good("11", { t: "1" })), sig("12", good("12", { from: ["192.168.1.5"] })), sig("13", good("13", { from: Array(9).fill(LOOP) })),
    Buffer.from(JSON.stringify(good("7"))), sig("other", good("8")), Buffer.concat([sig("9", good("9")).subarray(0, 64), Buffer.from(JSON.stringify(good("9", { name: "changed" })))])];
  for (const j of junk) await sendTo(s, a.n.port!, j);
  for (let i = 0; i < 100; i++) await sendTo(s, a.n.port!, sig("flood" + i, good("flood" + i, { name: "f" + i })));
  await until(() => a.last()?.machines.length, "the flood's first");
  await new Promise(r => setTimeout(r, 100));
  const names = a.last()!.machines.map(m => m.name);
  assert.ok(names.every(n => /^f\d+$/.test(n)), "none of the junk: " + names.join(" "));
  assert.ok(names.length <= 2, "one address holds two entries at most, not " + names.length);
  let heard = 0;
  const deaf = new Nearby({ home: home(t), relays: "/nonexistent", relayState: "/nonexistent", port: 0, bind: LOOP, interfaces: () => [], targets: async () => [], allow: () => false,
    publish: v => { heard += v?.machines.length ?? 0; } });
  t.after(() => deaf.stop());
  await deaf.look();
  await sendTo(s, deaf.port!, sig("7", good("7")));
  await new Promise(r => setTimeout(r, 50));
  assert.equal(heard, 0, "a sender outside this network is not heard");
});

test("macOS says where to allow the network; a Linux firewall stops what comes in, which a send never sees, so it says nothing", () => {
  assert.equal(refusalNote("darwin", "EHOSTUNREACH"), NOTES.darwin);
  assert.match(NOTES.darwin, /Privacy & Security > Local Network/);
  assert.equal(refusalNote("linux", "EPERM"), undefined);
  assert.equal(refusalNote("darwin", "EMSGSIZE"), undefined);
});

test("a look or two that fail, as after a Wi-Fi change or sleep, say nothing; three in a row do, and the first send that works unsays it", () => {
  const r = new Refusal("darwin");
  r.look(["EHOSTUNREACH"]); r.look(["ENETUNREACH"]);
  assert.equal(r.note, undefined);
  r.look([]);
  assert.equal(r.note, undefined, "a look that sent nothing changes nothing");
  r.look(["EHOSTUNREACH"]);
  assert.equal(r.note, NOTES.darwin);
  r.look(["EHOSTUNREACH", undefined]);
  assert.equal(r.note, undefined);
  r.look(["EHOSTUNREACH"]); r.look(["EHOSTUNREACH"]);
  assert.equal(r.note, undefined, "counting starts again after a send worked");
});

test("kept off the local network, it says Tailscale still works while it reaches or hears a machine there", async t => {
  const r = await receiver(t);
  const dir = home(t);
  let peers = [LOOP + ":" + r.port];
  const seen: (LiveNearby | undefined)[] = [];
  const n = new Nearby({ home: dir, relays: join(dir, "relays"), relayState: join(dir, "none.json"), name: "me", port: 0, bind: LOOP, platform: "darwin", interfaces: () => [],
    targets: async () => peers, addresses: () => [LOOP], allow: () => true, publish: v => seen.push(v) });
  t.after(() => n.stop());
  const inside = n as unknown as Hears & { refusal: Refusal };
  const T = Date.now();
  await n.look(T);
  for (let i = 0; i < 3; i++) inside.refusal.look(["EHOSTUNREACH"]);
  await n.look(T + 2000);
  assert.equal(seen.at(-1)?.note, NOTES.tailscale, "sent to one there");
  peers = [];
  await n.look(T + 8000);
  assert.equal(seen.at(-1)?.note, NOTES.darwin);
  const from = "100.100.1.5";
  await inside.hear(signed(seedOf("studio"), { sg: 1, name: "studio", key: pub("studio"), t: T, from: [from] }), from, T + 8000);
  assert.equal(seen.at(-1)?.note, NOTES.tailscale, "heard one there");
});

test("an invitation lets in what its public key signs for this relay, for ten minutes, until refused or taken back", t => {
  const dir = home(t);
  const m = new Members(join(dir, "relay.json"), join(dir, "join"), "");
  m.pin = PIN;
  const key = (n: string) => sha("key " + n);
  /** What Accept on that machine sends: its signature over join, this pin and the membership key's hash. */
  const accept = (n: string, k = key(n), pin = PIN, by = n) => ({ key: pub(by), sig: answerSign(seedOf(by), answerText("join", pin, sha(k))!) });
  const refuse = (n: string, pin = PIN, by = n) => ({ key: pub(by), sig: answerSign(seedOf(by), answerText("refuse", pin, pub("host"))!) });
  const now = Date.now();
  m.near.invite(pub("studio"), "studio", now, pub("host"));
  assert.ok("pending" in m.join({ key: key("copy"), knock: true, machine: "studio" }, now, "192.168.1.9"), "a copy of the name only asks");
  assert.ok("pending" in m.join({ key: key("copy"), knock: true, machine: "studio", near: accept("copy", key("copy"), PIN, "other") }, now, "192.168.1.9"), "as does another key's signature");
  assert.ok("pending" in m.join({ key: key("thief"), knock: true, near: accept("studio", key("studio")) }, now, "192.168.1.9"), "or the real one over another membership key");
  assert.ok("pending" in m.join({ key: key("studio"), knock: true, near: accept("studio", key("studio"), EVIL) }, now, "192.168.1.9"), "or one a false card collected for its own pin");
  assert.equal(m.nearRefuse(refuse("studio", PIN, "copy"), now), undefined, "nor can a copy say no for it");
  assert.equal(m.nearRefuse(refuse("studio", EVIL), now), undefined, "nor a refusal meant for another relay");
  assert.deepEqual(m.join({ key: key("studio"), knock: true, machine: "studio", near: accept("studio") }, now, "192.168.1.5"), { member: "studio" });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "relay.json"), "utf8")).near.map((n: { state: string; as?: string }) => [n.state, n.as]), [["joined", "studio"]]);

  m.near.invite(pub("late"), "late", now, pub("host"));
  assert.ok("pending" in m.join({ key: key("late"), knock: true, near: accept("late") }, now + 11 * MINUTE, "192.168.1.6"), "expired: it only asks");
  m.near.invite(pub("no"), "no", now, pub("host"));
  assert.equal(m.nearRefuse(refuse("no"), now), "no");
  assert.ok("pending" in m.join({ key: key("no"), knock: true, near: accept("no") }, now, "192.168.1.7"), "refused: no way in by it");
  m.near.invite(pub("back"), "back", now, pub("host"));
  assert.equal(m.near.end(pub("back"), now), true);
  assert.ok("pending" in m.join({ key: key("back"), knock: true, near: accept("back") }, now, "192.168.1.8"), "taken back");
  assert.deepEqual(m.state.near!.map(n => [n.machine, n.state]), [["back", "ended"], ["no", "refused"], ["late", "open"], ["studio", "joined"]]);
  m.near.invite(pub("no"), "no", now, pub("host"));
  assert.deepEqual(m.join({ key: key("no"), knock: true, machine: "no", near: accept("no") }, now, "192.168.1.12"), { member: "no" }, "invited again after a refusal, the same key joins");

  m.setAsk(true);
  m.near.invite(pub("asked"), "asked", now, pub("host"));
  const asked = m.join({ key: key("asked"), knock: true, machine: "asked", near: accept("asked") }, now, "192.168.1.10");
  assert.ok("pending" in asked, "Ask me first: it waits for Accept here too");
  assert.equal("pending" in asked && asked.code, undefined, "no digits of the relay's: the two announcers make them");
  const ask = m.asking(now).find(a => a.machine === "asked")!;
  assert.deepEqual([ask.invite, ask.code, ask.near], [true, undefined, pub("asked")], "its ask names the key, whose card has the digits");
  assert.equal(m.answer(ask.id, true, now), "asked");
  assert.equal(m.state.near!.find(n => n.machine === "asked")!.state, "joined");

  const inAs = () => JSON.parse(readFileSync(join(dir, "relay.json"), "utf8")).near.flatMap((n: { state: string; as?: string }) => n.state === "joined" ? [n.as] : []);
  m.rename("studio", "desk");
  assert.deepEqual(inAs(), ["asked", "no", "desk"], "what became of its invitation follows a new name");
  m.drop("desk", true);
  assert.deepEqual(inAs(), ["asked", "no"], "and goes with the machine, so another of its name does not read as it");
});

test("a live file keeps what the announcer heard and drops what no announcer writes", () => {
  const h = pub("one");
  const good: LiveNearby = { at: 5, note: "a note", machines: [{ id: h.slice(0, 16), key: h, name: "studio", address: "192.168.1.5", at: 4, host: { port: 47621, pin: PIN, alone: true } }],
    invites: [{ id: h.slice(0, 16), key: h, name: "studio", address: "192.168.1.5", port: 47621, pin: PIN, code: "123 456", at: 4 }],
    invited: [{ id: h.slice(0, 16), key: h, machine: "studio", state: "joined", until: 9, code: "123 456", as: "studio-2" }], member: { pin: PIN, host: "mini" } };
  assert.deepEqual(nearbyOf(JSON.parse(JSON.stringify(good))), good);
  const checking = { ...good, invites: [{ ...good.invites[0]!, code: undefined, check: "checking" as const }], invited: [{ ...good.invited[0]!, code: undefined, check: "failed" as const }] };
  assert.deepEqual(nearbyOf(JSON.parse(JSON.stringify(checking))), JSON.parse(JSON.stringify(checking)), "or why there are no digits yet");
  const bad = nearbyOf({ at: 5, machines: [{ ...good.machines[0], name: "Bad Name" }, { ...good.machines[0], address: "a b" }], invites: [{ ...good.invites[0], code: "1" }, { ...good.invites[0], code: undefined, check: "maybe" }],
    invited: [{ ...good.invited[0], state: "maybe" }], member: { pin: "x" } });
  assert.deepEqual(bad, { at: 5, machines: [], invites: [], invited: [] });
});

test("the board: Invite on a machine alone, Accept and Refuse on an invitation; a member sees who can invite", () => {
  const h1 = pub("one"), h2 = pub("two"), h3 = pub("host");
  const near: LiveNearby = { at: 1, machines: [
    { id: h1.slice(0, 16), key: h1, name: "studio", address: "192.168.1.5", at: 1 },
    { id: h3.slice(0, 16), key: h3, name: "mini", address: "100.100.1.1", at: 1, host: { port: 47621, pin: PIN } }],
  invites: [{ id: h3.slice(0, 16), key: h3, name: "mini", address: "100.100.1.1", port: 47621, pin: PIN, code: "123 456", at: 1 }],
  invited: [{ id: h2.slice(0, 16), key: h2, machine: "gone", state: "refused", until: 10, code: "654 321" }] };
  const alone = machineNodes({ at: 1, list: [], found: [{ name: "mini", address: "100.100.1.1:47621", mine: true, pin: PIN }], asking: [] }, { find: true, near, now: 5 });
  assert.deepEqual(alone.map(n => [n.key.slice(0, 2), n.name, n.state, n.acts.join(","), n.route, n.from?.address]), [
    ["m:", "This machine", "alone", "machine-paste,machine-invite,machine-find,machine-rename", undefined, undefined],
    ["n:", "studio", "nearby", "machine-invite", "lan", "192.168.1.5"],
    ["v:", "mini", "invites", "machine-accept,machine-refuse", "tailscale", "100.100.1.1"],
    ["f:", "mini", "found", "machine-join", "tailscale", "100.100.1.1:47621"]], "the found relay of the same pin is shown once, as found");
  const member = machineNodes({ at: 1, here: { name: "desk", relay: "100.100.1.1:47621", state: "connected" }, list: [], found: [], asking: [] },
    { find: true, near: { ...near, member: { pin: PIN, host: "mini" } }, now: 5 });
  assert.deepEqual(member.filter(n => n.key.startsWith("n:")).map(n => [n.name, n.acts.length, n.inviter]), [["studio", 0, "mini"]]);
  const host = machineNodes({ at: 1, here: { name: "mini", relay: "127.0.0.1:47621", state: "connected" }, hosts: true, list: [], found: [], asking: [] }, { find: true, near, now: 5 });
  assert.deepEqual(host.find(n => n.name === "gone")?.invited, { state: "refused", until: 10 }, "the inviter sees how it ended, with no digits left to compare");
  const lone = { ...near, machines: [{ ...near.machines[1]!, host: { port: 47621, pin: PIN, alone: true as const } }], invites: [], invited: [] };
  const mini = (here?: LiveMachines["here"]) => machineNodes({ at: 1, ...here && { here }, list: [], found: [], asking: [] }, { find: true, near: lone, now: 5 }).find(n => n.name === "mini")!.acts;
  assert.deepEqual([mini(), mini({ name: "desk", relay: "100.100.1.1:47621", state: "asking" })], [["machine-invite"], []], "a host with nobody in can be invited, but not by one that asks to join it");
  const off = machineNodes({ at: 1, list: [], found: [], asking: [] }, { find: false, near, now: 5 });
  assert.deepEqual([off.length, off[0]!.find], [1, { on: false }], "off: the switch alone");
});

test("a copied public key takes neither the name nor the card of the machine it names", async t => {
  const a = await bare(t);
  const T = Date.now();
  a.hear(seedOf("real"), { name: "studio" }, "192.168.1.5", T);
  a.h.hear(signed(seedOf("evil"), { sg: 1, name: "printer", key: pub("real") }), "192.168.1.66", T + 10);
  a.h.hear(Buffer.concat([Buffer.alloc(64), Buffer.from(JSON.stringify({ sg: 1, name: "printer", key: pub("real") }))]), "192.168.1.66", T + 20);
  assert.deepEqual(a.view().machines.map(m => [m.name, m.key, m.address]), [["studio", pub("real"), "192.168.1.5"]]);
});

test("one address can neither fill the list nor use up the packets the others send", async t => {
  const a = await bare(t);
  const T = Date.now();
  // Two a second, the most one sender is heard at, each with a new key.
  for (let i = 0; i < 40; i++) a.hear(seedOf("f" + i), { name: "x" + i }, "192.168.1.66", T + i * 500);
  a.hear(seedOf("real"), { name: "studio" }, "192.168.1.5", T + 20_000);
  assert.ok(a.h.heard.has(pub("real")), "a list kept full from one address");
  assert.equal([...a.h.heard.values()].filter(h => h.address === "192.168.1.66").length, 2);
  const b = await bare(t);
  const flood = signed(seedOf("one"), { sg: 1, name: "x", key: pub("one") });
  for (let i = 0; i < 1000; i++) {
    b.h.hear(flood, "192.168.1.66", T + i);
    if (i === 700) b.hear(seedOf("real"), { name: "studio" }, "192.168.1.5", T + i);
  }
  assert.ok(b.h.heard.has(pub("real")), "1000 packets a second from one address");
});

test("an invitation is shown beside eight others of copied names", async t => {
  const a = await bare(t);
  const T = Date.now();
  a.hear(seedOf("mini"), { name: "mini", host: { port: 47621, pin: PIN }, invite: [a.me] }, "192.168.1.5", T);
  for (let i = 0; i < 8; i++) a.hear(seedOf("z" + i), { name: "a" + i, host: { port: 1, pin: EVIL }, invite: [a.me] }, "192.168.1." + (70 + i), T + i);
  assert.deepEqual(a.view().invites.map(i => i.name).sort(), ["a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "mini"]);
  assert.ok(a.view().invites.every(i => i.check === "checking"), "none has digits the two announcers did not make");
});

test("a relay found on the tailnet and one nearby are the same only by their pin, never by name", async t => {
  const a = await bare(t);
  const T = Date.now();
  a.hear(seedOf("evil"), { name: "mini", host: { port: 4444, pin: EVIL } }, "192.168.1.66", T);
  a.hear(seedOf("bob"), { name: "theirs", host: { port: 47621, pin: PIN } }, "100.100.1.9", T);
  const m = { at: 1, list: [], asking: [], found: [{ name: "mini", address: "100.100.1.1:47621", mine: true as const, pin: "M".repeat(43) + "=" },
    { name: "theirs", address: "100.100.1.9:47621", owner: "owner@example.com", pin: PIN }] };
  const nodes = machineNodes(m, { find: true, near: a.view(), now: T });
  assert.deepEqual(nodes.slice(1).map(n => [n.key.slice(0, 2), n.name, n.acts.join(","), n.from?.address, n.from?.owner]), [
    ["n:", "mini", "", "192.168.1.66", undefined],
    ["f:", "mini", "machine-join", "100.100.1.1:47621", undefined],
    ["f:", "theirs", "", "100.100.1.9:47621", "owner@example.com"]], "two of one name, told apart by their address, and the one only heard has no Join; another owner's relay keeps its owner and its line");
});

test("a machine heard on the LAN and the tailnet keeps its first address while that one speaks, and costs no write", async t => {
  const a = await bare(t);
  const T = Date.now();
  const routes: string[] = [];
  for (let s = 0; s < 60; s += 5) for (const [ip, late] of [["192.168.1.5", 0], ["100.100.1.5", 300]] as const) {
    a.hear(seedOf("real"), { name: "studio" }, ip, T + s * 1000 + late);
    routes.push(a.view().machines[0]!.address);
  }
  assert.deepEqual([...new Set(routes)], ["192.168.1.5"]);
  assert.equal(a.seen.filter(v => v?.machines.length).length, 1, "one write, when it was first heard");
  a.hear(seedOf("real"), { name: "studio" }, "100.100.1.5", T + 70_000);
  assert.equal(a.view().machines[0]!.address, "100.100.1.5", "the LAN quiet for 12 s: the tailnet's");
});

test("a server whose session never reports leaves the port to one whose session does", async t => {
  const dir = home(t);
  const probe = createSocket("udp4");
  const port = await new Promise<number>(resolve => probe.bind(0, LOOP, () => resolve(probe.address().port)));
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const started: Nearby[] = [], looks: Promise<void>[] = [];
  t.mock.method(Nearby.prototype, "start", function (this: Nearby) {
    started.push(this);
    Object.assign((this as unknown as { o: object }).o, { port, bind: LOOP, interfaces: () => [], targets: async () => [], addresses: () => [LOOP], allow: (ip: string) => ip === LOOP,
      relays: join(dir, "relays"), relayState: join(dir, "none.json") });
    looks.push(this.look());
    return looks.at(-1);
  });
  t.after(async () => { await Promise.all(looks); for (const n of started) n.stop(); });
  type Report = (input: object) => Promise<unknown>;
  const server = () => {
    let report!: Report;
    const live = startLive({ registerTool(name: string, _: object, run: Report) { if (name === "live_report") report = run; } } as unknown as McpServer, new Fleet({}), join(dir, "live"));
    t.after(() => live.writer.close());
    return { live, report };
  };
  const old = server(), now = server();
  await old.report({ takes: true });
  assert.equal(started.length, 0);
  const session = { id: "s1", name: "shop", cwd: "/work/shop" };
  await now.report({ session });
  await now.report({ session, takes: true });
  assert.equal(started.length, 1, "once, however often it reports");
  await Promise.all(looks);
  assert.equal(started[0]!.port, port);
  now.live.writer.flush();
  assert.ok(readLive(now.live.writer.path)?.nearby, "the board hears what it finds");
});

test("a home it cannot write stops finding machines, never the process that runs it", t => {
  const dir = mkdtempSync(join(tmpdir(), "b1-near-"));
  t.after(() => { chmodSync(dir, 0o700); rmSync(dir, { recursive: true, force: true }); });
  setFind(dir, true);
  chmodSync(dir, 0o500);
  const code = "const { Nearby } = await import(" + JSON.stringify(join(import.meta.dirname, "../src/mcp/nearby.ts")) + ");"
    + "const n = new Nearby({ home: " + JSON.stringify(dir) + ", relays: '/nonexistent', relayState: '/nonexistent', port: 0, bind: '127.0.0.1', interfaces: () => [], targets: async () => [], publish() {} });"
    + "await n.start(); await n.look(Date.now() + 60000); n.stop(); console.log('alive');";
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
  assert.deepEqual([r.status, r.stdout.trim()], [0, "alive"], r.stderr);
});

test("with SHIPGANG_HOME set it still reads the memberships where the SDK and the plugin keep them", t => {
  const dir = home(t);
  const v1 = join(dir, "moved", "v1");
  setFind(v1, true);
  const relays = join(dir, "home", ".shipgang", "v1", "relays");
  mkdirSync(relays, { recursive: true, mode: 0o700 });
  writeFileSync(join(relays, "0".repeat(32) + ".json"), JSON.stringify({ host: "192.168.1.5", port: 47621, pin: PIN, key: sha("k"), member: "me" }), { mode: 0o600 });
  const code = "const { Nearby } = await import(" + JSON.stringify(join(import.meta.dirname, "../src/mcp/nearby.ts")) + ");"
    + "let v; const n = new Nearby({ home: " + JSON.stringify(v1) + ", relayState: '/nonexistent', port: 0, bind: '127.0.0.1', interfaces: () => [], targets: async () => [], publish(x) { v = x; } });"
    + "await n.look(); console.log(JSON.stringify(v?.member)); n.stop();";
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", env: { ...process.env, HOME: join(dir, "home"), SHIPGANG_HOME: join(dir, "moved") } });
  assert.equal(r.stdout.trim(), JSON.stringify({ pin: PIN }), r.stderr);
});

test("a new machine heard is answered at the next look, once a round", async t => {
  const r = await receiver(t);
  const a = machine(t, "mini", { to: () => [r.port] });
  const T = Date.now();
  await a.n.look(T);
  await until(() => r.got.length === 1, "its first announcement");
  const h = a.n as unknown as Hears;
  void h.hear(signed(seedOf("s1"), { sg: 1, name: "studio", key: pub("s1"), t: 1, from: [LOOP] }), LOOP, T + 100);
  await a.n.look(T + 2000);
  await until(() => r.got.length === 2, "said again at once for a new machine");
  void h.hear(signed(seedOf("s2"), { sg: 1, name: "desk", key: pub("s2"), t: 1, from: [LOOP] }), LOOP, T + 2100);
  await a.n.look(T + 4000);
  await new Promise(res => setTimeout(res, 50));
  assert.equal(r.got.length, 2, "not twice in one round");
});

test("a machine refused by key stays refused after a restart and from any address; one that gave no key is held to its address; Unrefuse takes back a refused invitation", t => {
  const dir = home(t);
  const open = () => { const m = new Members(join(dir, "relay.json"), join(dir, "join"), ""); m.pin = PIN; return m; };
  let m = open();
  const key = (n: string) => sha("key " + n);
  const ask = (n: string, k = key(n)) => ({ key: k, knock: true, machine: n, near: { key: pub(n), sig: answerSign(seedOf(n), answerText("join", PIN, sha(k))!) } });
  const now = Date.now();
  const first = m.join(ask("lamp"), now, "192.168.1.20");
  assert.ok("pending" in first);
  assert.equal(m.answer(m.asking(now)[0]!.id, false, now), "lamp");
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "blocked.json"), "utf8")).map((b: { key: string; machine: string }) => [b.key, b.machine]), [[pub("lamp"), "lamp"]]);
  m = open();
  assert.throws(() => m.join(ask("lamp", key("new")), now, "192.168.1.21"), /refused this machine/, "a new membership key and address change nothing");
  assert.ok("pending" in m.join(ask("desk"), now, "192.168.1.20"), "another machine at that address still asks");
  m.answer(m.asking(now).find(a => a.machine === "desk")!.id, false, now);
  m.join({ key: key("plain"), knock: true }, now, "192.168.1.30");
  m.answer(m.asking(now).find(a => a.machine === "machine")!.id, false, now);
  assert.throws(() => m.join({ key: key("plain2"), knock: true }, now, "192.168.1.30"), /at this address/, "without a key, its address waits ten minutes as before");

  m.near.invite(pub("studio"), "studio", now, pub("host"));
  assert.equal(m.nearRefuse({ key: pub("studio"), sig: answerSign(seedOf("studio"), answerText("refuse", PIN, pub("host"))!) }, now), "studio");
  const unrefuse = (by: string, pin = PIN) => ({ key: pub("studio"), sig: answerSign(seedOf(by), answerText("unrefuse", pin, pub("host"))!) });
  assert.equal(m.near.unrefuse(unrefuse("other")), undefined, "only the refused machine takes it back");
  assert.equal(m.near.unrefuse(unrefuse("studio", EVIL)), undefined, "and only for this relay");
  assert.equal(m.near.unrefuse(unrefuse("studio")), "studio");
  assert.deepEqual(m.state.near, [], "a machine nearby again, with Invite");
});

test("blocked here: its node says so and offers Unblock, its invitations are not shown; the inviter's refused card has no act for an hour", async t => {
  const dir = home(t);
  writeFileSync(join(dir, "blocked.json"), JSON.stringify([{ key: pub("mini"), machine: "mini", at: 1 }, { key: pub("gone"), machine: "gone", at: 1 }]));
  const seen: (LiveNearby | undefined)[] = [];
  const open = async () => {
    const n = new Nearby({ home: dir, relays: join(dir, "relays"), relayState: join(dir, "relay.json"), name: "me", port: 0, bind: LOOP, interfaces: () => [],
      targets: async () => [], allow: () => true, publish: v => seen.push(v) });
    t.after(() => n.stop());
    await n.look();
    return n;
  };
  const me = publicOf(seedOf("me"));
  writeFileSync(join(dir, "nearby.key"), seedOf("me"));
  const T = Date.now();
  const view = () => nearbyOf(JSON.parse(JSON.stringify(seen.at(-1))))!;
  // Announced again and again, each time newly signed, and heard again by a new process after a restart.
  for (const round of [0, 1]) {
    const n = await open();
    for (let i = 0; i < 6; i++) {
      await (n as unknown as Hears).hear(signed(seedOf("mini"), { sg: 1, name: "mini", key: pub("mini"), host: { port: 47621, pin: PIN }, invite: [me], t: T + round * 60_000 + i, from: ["192.168.1.5"] }), "192.168.1.5", T + i * 5000);
      assert.deepEqual([view().machines.length, view().invites], [1, []], "no card from a machine refused here, round " + round + " look " + i);
    }
    if (!round) n.stop();
  }
  const near = view();
  const nodes = machineNodes({ at: 1, list: [], found: [], asking: [] }, { find: true, near, now: T });
  assert.deepEqual(nodes.slice(1).map(x => [x.name, x.state, x.acts.join(), x.from?.address]), [["mini", "blocked", "machine-unblock", "192.168.1.5"], ["gone", "blocked", "machine-unblock", undefined]]);
  assert.deepEqual(machineRequest(nodes, { act: "machine-unblock", on: nodes[1]!.key }, near), { act: "machine-near-unblock", near: pub("mini").slice(0, 16), key: pub("mini") });

  const inviter: LiveNearby = { at: 1, machines: [{ id: pub("desk").slice(0, 16), key: pub("desk"), name: "desk", address: "192.168.1.6", at: 1 }], invites: [],
    invited: [{ id: pub("desk").slice(0, 16), key: pub("desk"), machine: "desk", state: "refused", until: T, code: "123 456" }] };
  const host = { at: 1, here: { name: "mini", relay: "127.0.0.1:47621", state: "connected" as const }, hosts: true as const, list: [], found: [], asking: [] };
  const desk = (now: number) => machineNodes(host, { find: true, near: inviter, now }).find(x => x.name === "desk")!;
  assert.deepEqual([desk(T + 1000).acts, desk(T + 1000).invited?.state], [[], "refused"]);
  assert.deepEqual([desk(T + 3_600_001).acts, desk(T + 3_600_001).invited], [["machine-invite"], undefined], "an hour on, a machine nearby again");
});
