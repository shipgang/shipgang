import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Members } from "../src/relay/members.ts";
import { test } from "node:test";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { joinRelay, parseJoinFile, relayCall, type RelayTarget } from "../sdk/src/relay.ts";
import { call, oneAddress, raw, reason, receive as received, relay, spawnRelay, tempHome, type Contact } from "./machines-relay-fixture.ts";
import { answered, holdFolder } from "../src/relay/net.ts";

const DAY = 86_400_000;
const receive = (to: RelayTarget, instance: string, fields: Record<string, unknown> = {}) => received(to, instance, { holdMs: 100, ...fields });
const contacts = async (to: RelayTarget) => ((await call(to, "list")).contacts as Contact[]).map(c => c.name + " | " + c.note);

test("a code joins one machine once; the join file, a repeated key, remove and key new behave as the owner reads them", async t => {
  const r = await relay(t);
  const joinFile = join(r.home, ".shipgang-machines", "join");
  assert.ok(existsSync(joinFile), "the first start makes the join file, so nobody runs key before the first answer");
  const a = await joinRelay(r.line, "Laptop Máy");
  assert.equal(a.member, "laptop-may");
  await assert.rejects(joinRelay(r.line, "desk"), /This invite already let laptop-may in\. On the relay machine run: npm exec --package=@shipgang\/sdk -- shipgang-relay code$/);
  assert.equal((await joinRelay(r.line, "other", a.key)).member, "laptop-may", "an answer lost on the way is safe to ask again");
  assert.equal(r.printed().match(/laptop-may joined\./g)?.length, 1, "a machine that asks again is not logged as joined again");

  assert.match(await r.cli("key"), /Copy it to ~\/\.shipgang-machines\/join/);
  const file = parseJoinFile(readFileSync(joinFile, "utf8"));
  const b = await joinRelay(file, "laptop-may");
  assert.equal(b.member, "laptop-may-2");
  await receive({ ...file, key: b.key }, "t1");
  assert.match(await r.cli("list"), /^laptop-may +joined .+ not seen {2}0 open\nlaptop-may-2 +joined .+ seen \d+ s ago {2}1 open\n$/);

  assert.match(await r.cli("remove", "laptop-may-2"), /laptop-may-2 is removed: its key no longer works\. It stays out until someone joins it again there\. Whoever has the join file still can: node relay.mjs key new makes a new one\.\n$/);
  assert.equal(reason(await call({ ...file, key: b.key }, "list")), "denied");
  await assert.rejects(joinRelay(file, "again", b.key), /removed/);
  await r.cli("key", "new");
  await assert.rejects(joinRelay(file, "desk"), /cluster key/, "the old join file no longer joins");
  await r.cli("key", "off");
  await r.stop();
  await r.start(r.line.port);
  assert.equal(existsSync(joinFile), false, "off stays off over a restart");
  assert.equal((await joinRelay(oneAddress(await r.cli("code")), "desk")).member, "desk");
  assert.match(await r.cli("remove", "desk"), /^desk is removed: its key no longer works\. It stays out until someone joins it again there\.\n$/, "with no join file nothing joins again");
});

test("a relay started as shipgang-relay names that command in what it tells the owner", async t => {
  const r = await relay(t, "shipgang-relay");
  assert.match(await r.cli("--help"), /^ {2}shipgang-relay code \[--state FILE\]/m);
  await joinRelay(r.line, "laptop");
  await assert.rejects(joinRelay(r.line, "desk"), /On the relay machine run: npm exec --package=@shipgang\/sdk -- shipgang-relay code$/);
  assert.match(await r.cli("remove", "laptop"), /Whoever has the join file still can: shipgang-relay key new makes a new one.\n$/);
  await assert.rejects(r.cli("key", "bad"), (e: { stderr: string }) => /^Usage: shipgang-relay key \[new \| off\]$/m.test(e.stderr));
});

test("a join file with a field after the third still joins: later versions may add one", async t => {
  const r = await relay(t);
  const joinFile = join(r.home, ".shipgang-machines", "join");
  writeFileSync(joinFile, readFileSync(joinFile, "utf8").trim() + " x-later\n");
  assert.equal((await joinRelay(parseJoinFile(readFileSync(joinFile, "utf8")), "desk")).member, "desk");
});

test("a relay takes --port=N as --port N, and an option it does not know stops it with the usage", async t => {
  const home = tempHome(t);
  const free = createNetServer().listen(0, "127.0.0.1");
  await once(free, "listening");
  const port = (free.address() as AddressInfo).port;
  await new Promise(done => free.close(done));
  const started = spawnRelay(["--listen", "127.0.0.1", "--port=" + port], home);
  t.after(() => started.kill("SIGKILL"));
  let out = "";
  started.stdout.on("data", (c: Buffer) => { out += c; });
  while (!/Claude Code: \/shipgang join sg1\.\S+\n/.test(out)) await once(started.stdout, "data");
  assert.equal(oneAddress(out).port, port);
  const wrong = spawnRelay(["--prot", "5"], home);
  let said = "";
  wrong.stderr.on("data", (c: Buffer) => { said += c; });
  assert.deepEqual(await once(wrong, "exit"), [1, null], "not 2, which a hosting session reads as a folder another relay holds");
  assert.match(said, /^Unknown option '--prot'/);
  assert.match(said, /^Usage:$/m);
});

test("a second relay on the same folder refuses to start, also while the first is stopped; a killed one leaves no lock", async t => {
  const r = await relay(t);
  const second = async (state: string, ...more: string[]) => {
    const other = spawnRelay(["--listen", "127.0.0.1", "--port", "0", "--state", state, ...more], r.home);
    t.after(() => other.kill("SIGKILL"));
    let out = "";
    other.stderr.on("data", (c: Buffer) => { out += c; });
    const [code] = await once(other, "exit");
    return [code, out];
  };
  const refused = /^Another relay runs with .+\.shipgang-machines\. Stop it first, or start this one with --state in another folder\.\n$/;
  const [code, out] = await second(join(r.home, ".shipgang-machines", "other.json"));
  assert.equal(code, 2);
  assert.match(out as string, refused, "any state file of the folder");
  r.signal("SIGSTOP");
  const stopped = await second(join(r.home, ".shipgang-machines", "relay.json"));
  const hosted = second(join(r.home, ".shipgang-machines", "relay.json"), "--hosted").then(([code]) => [code, Date.now()]);
  await sleep(1000);
  const cont = Date.now();
  r.signal("SIGCONT");
  assert.equal(stopped[0], 2, "a stopped relay still holds its folder");
  const [hostedCode, ended] = await hosted;
  assert.equal(hostedCode, 2);
  assert.ok(ended! >= cont && ended! - cont < 1000, "one a session started waits for the relay that holds the folder to answer");
  await r.stop("SIGKILL");
  await r.start(0);
  const deep = join(r.home, "d".repeat(120), "relay.json");
  const [longCode, longOut] = await second(deep);
  assert.deepEqual([longCode, longOut], [1, "The relay could not listen: " + join(dirname(deep), "relay.sock") + " is " + Buffer.byteLength(join(dirname(deep), "relay.sock"))
    + " bytes, more than 103 for the socket that keeps a second relay off this folder. Start the relay with --state in a shorter folder.\n"]);
});

test("a relay that holds its folder lets one that waits on it go only once it can be read", async t => {
  const dir = mkdtempSync(join(tmpdir(), "sg-hold-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hold = await holdFolder(dir);
  let gone = false;
  const waits = answered(dir, 5000).then(() => { gone = true; });
  await sleep(300);
  assert.equal(gone, false, "while it starts");
  hold.ready();
  await waits;
});

test("what the relay confirmed outlives a relay killed without warning", async t => {
  const r = await relay(t);
  const a = await joinRelay(r.line, "laptop");
  const b = await joinRelay(await r.newCode(), "desk");
  const A = { ...r.line, key: a.key };
  const B = { ...r.line, key: b.key };
  await receive(B, "desk-term-1");
  const to = ((await call(A, "list")).contacts as Contact[])[0]!.address;
  const id = randomUUID();
  const receipt = "r".repeat(30);
  assert.equal((await call(A, "send", { id, receipt, to, kind: "question", text: "which port?" })).state, "open");
  await call(A, "x-note", { text: "api listens\u0007 on\u202E 8080\n\tports", who: "dev\u001b[2J", project: "api\u2066" });

  await r.stop("SIGKILL");
  const again = await r.start(r.line.port);
  assert.equal(again.pin, r.line.pin, "the same key after a restart, so joined machines keep their pin");
  const got = (await receive(B, "desk-term-1")).messages as { offer: string; text: string }[];
  assert.equal(got[0]?.text, "which port?");
  const claim = (await call(B, "claim", { name: "api", offer: got[0]!.offer })).claim;
  await call(B, "finish", { name: "api", claim, outcome: "answered", text: "8080" });
  assert.deepEqual(await call(A, "status", { id, receipt }).then(s => [s.state, s.text]), ["answered", "8080"]);
  const notes = (await call(A, "x-notes", { words: "8080" })).notes as { text: string; from: string; project: string }[][];
  assert.deepEqual(notes.map(g => g.map(n => n.from + " " + n.project + ": " + n.text)), [["dev[2J@laptop api: api listens on 8080\n\tports"]],
    "no control character or reordering reaches the sessions that read it");
});

test("hello names the relay's own calls and its pin; a stranger, a body too big, broken JSON and admin calls from a member are refused", async t => {
  const r = await relay(t);
  const hello = await relayCall(r.line, { v: 1, op: "hello" });
  assert.deepEqual([hello.pin, (hello.abilities as string[]).filter(x => x.startsWith("x-"))], [r.line.pin, ["x-note", "x-notes", "x-rename", "x-machines", "x-routes"]]);
  assert.equal(reason(await call(r.line, "list")), "denied");
  assert.equal(reason(await call(r.line, "x-machines")), "denied");
  const a = await joinRelay(r.line, "laptop");

  const big = await raw(r.line, "POST", "/v1", JSON.stringify({ v: 1, op: "list", name: "x".repeat(70_000) }), a.key);
  assert.deepEqual([big.status, JSON.parse(big.body).error.reason, big.close], [200, "invalid", true]);
  const broken = await raw(r.line, "POST", "/v1", "{", a.key);
  assert.deepEqual([broken.status, JSON.parse(broken.body).error.reason, broken.close], [200, "invalid", true]);
  assert.equal((await raw(r.line, "GET", "/v1", "", a.key)).status, 405);
  assert.equal((await raw(r.line, "POST", "/admin/list", "{}", a.key)).status, 403);
  assert.equal((await call({ ...r.line, key: a.key }, "list")).error, undefined, "the relay still answers");
  assert.equal(reason(await call({ ...r.line, key: a.key }, "toString")), "unsupported", "only its own ops, not what every object has");});

test("list names open terminals by machine, rename keeps names apart, and leave takes a machine's terminals away", async t => {
  const r = await relay(t);
  const a = await joinRelay(r.line, "laptop");
  const b = await joinRelay(await r.newCode(), "desk");
  const A = { ...r.line, key: a.key };
  const B = { ...r.line, key: b.key };
  await Promise.all([receive(B, "desk-1", { group: "f00d", "x-project": "api", "x-typed": Date.now() - 120_000 }), receive(B, "desk-2", { group: "f00d", "x-project": "api" }),
    receive(B, "desk-3", { name: "docs" })]);
  const listed = await contacts(A);
  assert.equal(listed.length, 4);
  assert.equal(listed.filter(c => c.startsWith("api~")).length, 2, "two terminals of one name on one machine each get a name");
  assert.deepEqual(listed.filter(c => !c.startsWith("api~")), [
    "desk · api | 2 terminals open; the machine picks one",
    "docs@desk | on desk",
  ]);
  assert.match(listed.find(c => c.includes("typed"))!, /^api~[\da-f]{4}@desk \| on desk · api · typed 2m ago$/);
  assert.deepEqual(await contacts(B), [], "a machine never lists its own terminals or groups, so none gets its own question back");
  const restarted = receive(B, "desk-4", { holdMs: 1500 });
  await sleep(300);
  assert.deepEqual((await contacts(A)).filter(c => c.startsWith("api")).map(c => c.replace(/~[\da-f]{4}/, "~x")).sort(),
    ["api@desk | on desk", "api~x@desk | on desk · api", "api~x@desk | on desk · api · typed 2m ago"], "the one that waits keeps the plain name");
  await restarted;
  // Cut off for 5 s while it works: out of the list 2 s after its wait broke, and its answer still arrives, once.
  await receive(B, "desk-5", { name: "crash" });
  const crash = ((await call(A, "list")).contacts as Contact[]).find(c => c.name === "crash@desk")!.address;
  const working = { id: randomUUID(), receipt: "k".repeat(30) };
  await call(A, "send", { ...working, to: crash, kind: "question", text: "build?" });
  const offer = ((await receive(B, "desk-5", { name: "crash" })).messages as { offer: string }[])[0]!.offer;
  const claim = (await call(B, "claim", { name: "crash", offer })).claim;
  await call(B, "shown", { name: "crash", claim });
  const cut = new AbortController();
  const waits = relayCall(B, { v: 1, op: "receive", name: "crash", instance: "desk-5", abilities: [], holdMs: 20_000 }, { signal: cut.signal }).catch(() => undefined);
  await sleep(300);
  cut.abort();
  await waits;
  await sleep(2500);
  assert.ok(!(await contacts(A)).some(c => c.startsWith("crash@")));
  await sleep(2500);
  const finish = { name: "crash", claim, outcome: "answered", text: "green" };
  // Sent twice, as a receiver does when the first answer was lost.
  await call(B, "finish", finish);
  await call(B, "finish", finish);
  assert.deepEqual(await call(A, "status", working).then(s => [s.state, s.text]), ["answered", "green"]);
  await receive(B, "desk-5", { name: "crash" });
  assert.ok((await contacts(A)).some(c => c.startsWith("crash@")), "listed again with its next receive");

  assert.equal(reason(await call(A, "x-rename", { machine: "desk" })), "conflict");
  assert.deepEqual(await call(A, "x-rename", { machine: "Work Laptop" }), { machine: "work-laptop" });
  const machines = await call(A, "x-machines");
  assert.deepEqual([machines.me, (machines.machines as { machine: string; terminals: number }[]).map(m => m.machine + " " + m.terminals).sort()],
    ["work-laptop", ["desk 5", "work-laptop 0"]]);

  const docs = ((await call(A, "list")).contacts as Contact[]).find(c => c.name === "docs@desk")!.address;
  const group = ((await call(A, "list")).contacts as Contact[]).find(c => c.scope === "group")!.address;
  const asked = { id: randomUUID(), receipt: "q".repeat(30) };
  const toGroup = { id: randomUUID(), receipt: "g".repeat(30) };
  await call(A, "send", { ...asked, to: docs, kind: "question", text: "still there?" });
  await call(A, "send", { ...toGroup, to: group, kind: "question", text: "anyone?" });
  assert.deepEqual(await relayCall(B, { v: 1, op: "leave", name: "api" }), {});
  assert.deepEqual(await contacts(A), []);
  assert.deepEqual(await call(A, "status", asked).then(s => [s.state, s.reason]), ["ended", "gone"], "what waited for its terminal ends at once");
  assert.deepEqual(await call(A, "status", toGroup).then(s => [s.state, s.reason]), ["ended", "gone"], "and what waited for its group");
  assert.equal(reason(await call(B, "list")), "denied");
  assert.deepEqual(await call(A, "x-machines").then(m => (m.machines as { machine: string }[]).map(x => x.machine)), ["work-laptop"]);
});

test("a relay started for a session of a machine that does not host ends at once", async t => {
  const home = tempHome(t);
  const child = spawnRelay(["--hosted", "--listen", "127.0.0.1", "--port", "0", "--state", join(home, "relay.json")], home);
  let out = "";
  child.stdout.on("data", (c: Buffer) => { out += c; });
  const [code] = await once(child, "exit");
  assert.deepEqual([code, out], [0, ""], "no join line for a relay that is not meant to run");
});

test("a name Object has is a machine's own: constructor joins and is renamed to as any, and names nobody joined are not removed", async t => {
  const r = await relay(t);
  const a = await joinRelay(r.line, "constructor");
  assert.equal(a.member, "constructor");
  const b = await joinRelay(await r.newCode(), "desk");
  assert.equal(reason(await call({ ...r.line, key: b.key }, "x-rename", { machine: "constructor" })), "conflict");
  assert.deepEqual(await call({ ...r.line, key: a.key }, "x-rename", { machine: "toString" }), { machine: "tostring" });
  assert.deepEqual(await call({ ...r.line, key: b.key }, "x-rename", { machine: "constructor" }), { machine: "constructor" });
  for (const name of ["__proto__", "hasOwnProperty", "valueOf"]) await assert.rejects(r.cli("remove", name), new RegExp("No machine called " + name + " has joined"));
  const state = join(r.home, ".shipgang-machines", "relay.json");
  assert.deepEqual(JSON.parse(readFileSync(state, "utf8")).removed, []);
  assert.match(await r.cli("remove", "constructor"), /^constructor is removed/);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(state, "utf8")).machines), ["tostring"]);
});

test("a week of silence drops a machine that joined by the join file, which joins again by itself, and never one joined with a code", async t => {
  const r = await relay(t);
  const file = parseJoinFile(readFileSync(join(r.home, ".shipgang-machines", "join"), "utf8"));
  const coded = await joinRelay(r.line, "laptop");
  const filed = await joinRelay(file, "nas");
  await r.stop();
  // As a relay machine that was off for eight days: every member was last seen then.
  const state = join(r.home, ".shipgang-machines", "relay.json");
  const s = JSON.parse(readFileSync(state, "utf8")) as { machines: Record<string, { joined: number; seen?: number }> };
  for (const m of Object.values(s.machines)) Object.assign(m, { joined: m.joined - 8 * DAY, seen: (m.seen ?? m.joined) - 8 * DAY });
  writeFileSync(state, JSON.stringify(s));
  await r.start(r.line.port);
  await sleep(1500);
  assert.match(await r.cli("list"), /^laptop +joined [^\n]+\n$/);
  assert.equal(reason(await call({ ...r.line, key: coded.key }, "list")), undefined);
  assert.equal(reason(await call({ ...r.line, key: filed.key }, "list")), "denied");
  assert.equal((await joinRelay(file, "nas", filed.key)).member, "nas", "not removed: its file joins it again");
});

test("a relay started on another port writes that into the join file, with the same key", async t => {
  const r = await relay(t);
  const joinFile = join(r.home, ".shipgang-machines", "join");
  const before = parseJoinFile(readFileSync(joinFile, "utf8"));
  await r.stop();
  const moved = await r.start();
  assert.notEqual(moved.port, before.port);
  assert.deepEqual(parseJoinFile(readFileSync(joinFile, "utf8")), { ...before, port: moved.port });
});

test("a start rewrites only its own join file, never through a link and never to this machine's address over another", async t => {
  const r = await relay(t);
  const joinFile = join(r.home, ".shipgang-machines", "join");
  const own = parseJoinFile(readFileSync(joinFile, "utf8"));
  const restart = async (text?: string) => {
    if (text !== undefined) writeFileSync(joinFile, text);
    await r.stop();
    return r.start();
  };
  const other = "100.64.0.9:47621 " + "o".repeat(43) + " " + "P".repeat(43) + "=\n";
  const at = await restart(other);
  assert.equal(readFileSync(joinFile, "utf8"), other);
  assert.match(r.printed(), /join is for another relay, so the relay leaves it as it is: key writes this relay's there\./);
  await assert.rejects(joinRelay({ host: at.host, port: at.port, pin: at.pin, cluster: "o".repeat(43) }, "desk"), /cluster key/, "another relay's key lets nobody in here");
  assert.equal(await restart("hello\n").then(() => readFileSync(joinFile, "utf8")), "hello\n");
  assert.match(r.printed(), /join is not a join line, so the relay leaves it as it is\./);

  const target = join(r.home, "elsewhere");
  writeFileSync(target, "127.0.0.1:1 " + own.cluster + " " + own.pin + "\n");
  rmSync(joinFile);
  symlinkSync(target, joinFile);
  await restart();
  assert.equal(lstatSync(joinFile).isSymbolicLink(), true);
  assert.equal(readFileSync(target, "utf8"), "127.0.0.1:1 " + own.cluster + " " + own.pin + "\n");
  assert.match(r.printed(), /join is a link, so the relay leaves it as it is\./);
  assert.match(await r.cli("key"), /join is a link, so the relay leaves it as it is\. Put a file of its own there to change it\./);

  // Its tailnet address stays when it starts by hand with only this machine's, closed to others as a write leaves it.
  rmSync(joinFile);
  const tailnet = "100.64.0.7:" + own.port + " " + own.cluster + " " + own.pin + "\n";
  writeFileSync(joinFile, tailnet, { mode: 0o644 });
  chmodSync(joinFile, 0o644);
  await restart();
  assert.equal(readFileSync(joinFile, "utf8"), tailnet);
  assert.equal(statSync(joinFile).mode & 0o777, 0o600);
  rmSync(joinFile);
  const moved = await restart();
  assert.deepEqual(parseJoinFile(readFileSync(joinFile, "utf8")).port, moved.port, "a missing one is made");
});

test("a machine that asks without a code waits for the relay's owner: accepted it joins once, refused it stays out, an id nobody gave is refused", async t => {
  const r = await relay(t);
  const admin = JSON.parse(readFileSync(join(r.home, ".shipgang-machines", "relay.json"), "utf8")).admin as string;
  const owner = async (path: string, body: object = {}) => { const a = await raw(r.line, "POST", path, JSON.stringify(body), admin); return { status: a.status, ...JSON.parse(a.body) }; };
  const knock = (key: string, machine: string) => relayCall(r.line, { v: 1, op: "join", knock: true, key, machine });
  const [k1, k2] = [randomUUID().replaceAll("-", "").repeat(2), randomUUID().replaceAll("-", "").repeat(2)];

  const asked = await knock(k1, "Desk");
  assert.equal(typeof asked.pending, "string");
  assert.equal((await knock(k1, "Desk")).pending, asked.pending, "asking again is the same ask");
  assert.equal(reason(await call({ ...r.line, key: k1 }, "list")), "denied", "asking is not joining");
  const [ask] = (await owner("/admin/asking")).asking as { machine: string; from: string }[];
  assert.equal(ask!.machine, "desk");
  assert.match(ask!.from, /^(?:127\.0\.0\.1|::1)$/, "where the relay saw it come from, not a name it chose");
  assert.equal((await owner("/admin/answer", { id: randomUUID(), yes: true })).status, 404);
  assert.equal((await raw(r.line, "POST", "/admin/answer", JSON.stringify({ id: asked.pending, yes: true }))).status, 403, "only the relay machine answers");

  assert.deepEqual(await owner("/admin/answer", { id: asked.pending, yes: true }), { status: 200, machine: "desk", joined: true });
  assert.equal((await knock(k1, "Desk")).member, "desk");
  assert.equal((await call({ ...r.line, key: k1 }, "list")).error, undefined);

  const no = await knock(k2, "stranger");
  assert.deepEqual(await owner("/admin/answer", { id: no.pending, yes: false }), { status: 200, machine: "stranger", joined: false });
  assert.equal(reason(await knock(k2, "stranger")), "denied");
  assert.deepEqual((await owner("/admin/asking")).asking, []);
  assert.match(await r.cli("list"), /^desk +joined/);
});

test("a key removed while its ask waits is not let back in by accepting that ask", t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "b1-members-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const m = new Members(join(dir, "relay.json"), join(dir, "join"), "");
  const key = "a".repeat(64), now = Date.now();
  const asked = m.join({ key, knock: true, machine: "desk" }, now, "100.64.0.9") as { pending: string };
  m.newCode();
  m.join({ key, code: m.invites.one!.letters, machine: "desk" }, now);
  m.drop("desk", true);
  assert.equal(m.answer(asked.pending, true, now), undefined);
  assert.equal(m.byKey(key), undefined);
  assert.throws(() => m.join({ key, knock: true, machine: "desk" }, now, "100.64.0.9"), /removed/);
});

test("a refused ask stays refused: a new key from the same address is kept out, not shown as a new card", async t => {
  const r = await relay(t);
  const admin = JSON.parse(readFileSync(join(r.home, ".shipgang-machines", "relay.json"), "utf8")).admin as string;
  const owner = async (path: string, body: object = {}) => JSON.parse((await raw(r.line, "POST", path, JSON.stringify(body), admin)).body);
  const knock = (machine: string) => relayCall(r.line, { v: 1, op: "join", knock: true, key: randomUUID().replaceAll("-", "").repeat(2), machine });
  const asked = await knock("stranger");
  await owner("/admin/answer", { id: asked.pending, yes: false });
  assert.equal(reason(await knock("stranger")), "denied");
  assert.deepEqual((await owner("/admin/asking")).asking, []);
});

test("an ask that went quiet has no card and no Accept until its machine asks again; an app that asks with its code alone is not held to that", t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "b1-members-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const m = new Members(join(dir, "relay.json"), join(dir, "join"), "");
  const now = Date.now();
  const ask = (at: number) => (m.join({ key: "a".repeat(64), knock: true, machine: "desk" }, at, "100.64.0.9") as { pending: string }).pending;
  const id = ask(now);
  ask(now + 6000);
  assert.equal(m.asking(now + 26_000).length, 1);
  assert.deepEqual(m.asking(now + 26_001), []);
  assert.equal(m.answer(id, true, now + 26_001), undefined);
  assert.equal(ask(now + 60_000), id, "the same ask, with the same digits");
  assert.equal(m.answer(id, true, now + 60_000), "desk");
  m.setAsk(true);
  const app = m.join({ key: "b".repeat(64), code: m.newOne().letters, machine: "app" }, now, "100.64.0.10") as { pending: string };
  assert.equal(m.answer(app.pending, true, now + 300_000), "app");
});

test("one address holds one ask: a newer one replaces it, so it cannot fill the places others ask in", t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "b1-members-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const m = new Members(join(dir, "relay.json"), join(dir, "join"), "");
  const now = Date.now();
  const keyOf = (n: number) => n.toString(16).padStart(64, "0");
  let last = "";
  for (let n = 1; n <= 30; n++) last = (m.join({ key: keyOf(n), knock: true, machine: "m" + n }, now, "100.64.0.9") as { pending: string }).pending;
  assert.deepEqual(m.asking(now).map(a => a.id), [last]);
  assert.equal(typeof (m.join({ key: keyOf(99), knock: true, machine: "honest" }, now, "100.64.0.10") as { pending?: string }).pending, "string");
});
