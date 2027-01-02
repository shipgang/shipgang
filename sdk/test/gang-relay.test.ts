// Between machines through a real relay process: a join line, the join file by default, name@machine and a kept question.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer, type Socket } from "node:net";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ShipGangError } from "../src/index.ts";
import { openGang, type Gang } from "../src/gang.ts";
import { main, dir, state, otherState, line, ready, freshLine, machine, joinFile, fullName, stderrLines, until, freePort, gang } from "./relay-fixture.ts";

test("a join line, the join file by default, and another machine only by name@machine", async () => {
  const service = await gang("service", machine(false), line);
  const seen: string[] = [];
  await service.receive(question => "over the relay: " + question.text, { machines: true, notice: n => void seen.push(n.text) });
  const asker = await gang("asker", machine());
  const contact = (await asker.list()).find(c => c.name.startsWith("service@"));
  assert.ok(contact, "the relay lists the service as name@machine");
  await assert.rejects(asker.ask("service", "hi"), (e: unknown) => e instanceof ShipGangError && e.reason === "unavailable"
    && e.message.includes(JSON.stringify(contact.name)));
  assert.deepEqual(await asker.ask(contact.name, "hi"), { state: "answered", text: "over the relay: hi", shown: "yes" });
  assert.deepEqual(await asker.ask(contact, "again"), { state: "answered", text: "over the relay: again", shown: "yes" });
  const notice = await asker.notify(contact.name, "fyi");
  assert.deepEqual(await notice.wait(), { state: "ended", reason: "delivered", shown: "yes" });
  // The handler runs once the notice is marked shown, which may be after the asker hears delivered.
  await until(() => seen.length > 0);
  assert.deepEqual(seen, ["fyi"]);
});

test("two of one name on two machines: a bare name is refused and lists each name@machine", async () => {
  for (const home of [machine(), machine()]) {
    // oxlint-disable-next-line no-await-in-loop -- the second joins after the first, so the relay numbers its machine
    await (await gang("lead", home)).receive(() => "here", { machines: true });
  }
  const asker = await gang("asker", machine());
  const leads = (await asker.list()).filter(c => c.name.startsWith("lead@"));
  assert.equal(leads.length, 2);
  await assert.rejects(asker.ask("lead", "who?"), (e: unknown) => e instanceof ShipGangError && e.reason === "unavailable"
    && leads.every(c => e.message.includes(c.name)));
  const [first] = leads;
  assert.ok(first);
  assert.equal((await asker.ask(first.name, "you?")).state, "answered");
});

test("a question kept over a restart finds the relay again, with the same membership", async () => {
  const service = await gang("keeper", machine());
  await service.receive(question => "kept: " + question.text, { machines: true });
  const home = machine();
  const first = await openGang({ name: "passing" }, home);
  const q = await first.question(await fullName(first, "keeper"), "still there?");
  const saved = JSON.stringify(q.save());
  await q.send();
  const relays = join(home, ".shipgang", "v1", "relays");
  assert.deepEqual(readdirSync(relays).filter(f => !f.endsWith(".json")), []);
  assert.equal(readdirSync(relays).length, 1);
  const later = await gang("passing", home);
  assert.deepEqual(await later.resume(JSON.parse(saved)).wait(), { state: "answered", text: "kept: still there?", shown: "yes" });
  await first.close();
  assert.equal(readdirSync(relays).length, 1, "close keeps the membership, so a second run of the app keeps working");
});

test("a kept question goes only to the relay it was sent through, never to the one its join file names now", async () => {
  const service = await gang("pinned", machine());
  await service.receive(question => "pinned: " + question.text, { machines: true });
  const home = machine();
  const first = await gang("mover", home);
  const q = await first.question(await fullName(first, "pinned"), "which relay?");
  await q.send();
  const saved: unknown = JSON.parse(JSON.stringify(q.save()));
  joinFile(home, join(dirname(otherState), "join"));
  const moved = await gang("mover", home);
  await assert.rejects(moved.resume(saved).cancel(), { reason: "unavailable", message: /another relay/ });
  const outcome = await moved.resume(saved).wait();
  assert.equal(outcome.state, "unknown");
  joinFile(home, join(dir, "join"));
  const back = await gang("mover", home);
  assert.deepEqual(await back.resume(saved).wait(), { state: "answered", text: "pinned: which relay?", shown: "yes" });
});

// A relay that accepts the connection and then says nothing, as one behind a stuck proxy.
async function quietRelay(home: string) {
  const held: Socket[] = [];
  const server = createServer(socket => void held.push(socket));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  mkdirSync(join(home, ".shipgang-machines"), { mode: 0o700, recursive: true });
  writeFileSync(join(home, ".shipgang-machines", "join"), "127.0.0.1:" + port + " " + "c".repeat(32) + " " + "A".repeat(43) + "=\n");
  return () => {
    for (const socket of held) socket.destroy();
    server.close();
  };
}

test("a quiet relay holds up neither an ask on this machine nor a receiver this machine should find", async () => {
  const home = machine(false);
  const stop = await quietRelay(home);
  try {
    const service = await gang("near", home);
    let began = Date.now();
    await service.receive(question => "near: " + question.text, { machines: true });
    assert.ok(Date.now() - began < 4_000, "receive does not wait for the relay's first answer");
    const asker = await gang("asker", home);
    began = Date.now();
    assert.deepEqual(await asker.ask("near", "hi"), { state: "answered", text: "near: hi", shown: "yes" });
    assert.ok(Date.now() - began < 1_000, "a bare name is found on this machine without the relay");
    began = Date.now();
    assert.ok((await asker.list()).some(c => c.name === "near"));
    assert.ok(Date.now() - began < 4_000, "list gives the relay a limit of its own");
  } finally {
    stop();
  }
});

test("close stays within its limit while a quiet relay holds the join", async () => {
  const home = machine(false);
  const stop = await quietRelay(home);
  try {
    const service = await openGang({ name: "closing", onPair: () => {} }, home);
    await service.receive(() => "x", { machines: true });
    const began = Date.now();
    await service.close();
    assert.ok(Date.now() - began < 5_600, "close took " + (Date.now() - began) + " ms");
  } finally {
    stop();
  }
});

test("an empty or cut kept membership is named, not a raw JSON error", async () => {
  const home = machine(false);
  const relays = join(home, ".shipgang", "v1", "relays");
  mkdirSync(relays, { mode: 0o700, recursive: true });
  const path = join(relays, "a".repeat(32) + ".json");
  writeFileSync(path, "{\"host\":", { mode: 0o600 });
  const g = await gang("cut", home);
  await assert.rejects(g.receive(() => "x", { machines: true }), (e: unknown) => e instanceof ShipGangError && e.message.startsWith(path + " is empty or cut short"));
});

test("one membership per account: apps share it, name@this machine is found here, and it is used again without a line", async () => {
  const home = machine();
  const relays = join(home, ".shipgang", "v1", "relays");
  writeFileSync(join(home, ".shipgang-machines", "name"), "192\n");
  const [svc, asker] = await Promise.all([gang("svc", home), gang("asker", home)]);
  await Promise.all([svc.list(), asker.list()]);
  await svc.receive(question => "svc: " + question.text, { machines: true });
  assert.equal(readdirSync(relays).length, 1, "two apps that started at once keep one membership");
  const elsewhere = await gang("asker", machine());
  const far = await fullName(elsewhere, "svc");
  assert.equal(far, "svc@192", "the machine name the person chose wins over the system name");
  assert.equal((await elsewhere.list()).find(c => c.name === far)?.id, undefined, "a contact through the relay has no id");
  assert.deepEqual(await asker.ask(far, "here?"), { state: "answered", text: "svc: here?", shown: "yes" }, "name@this machine is this machine");
  const lineOnly = machine(false);
  await (await gang("first", lineOnly, freshLine())).list();
  const later = await gang("later", lineOnly);
  assert.ok((await later.list()).some(c => c.name.startsWith("svc@")), "the kept membership is used without the line");
  await later.receive(question => "later: " + question.text, { machines: true });
  assert.deepEqual(await elsewhere.ask(await fullName(elsewhere, "later"), "kept?"), { state: "answered", text: "later: kept?", shown: "yes" }, "and receive uses it too");
});

test("a join the app gives itself is checked at connect: a used code, a wrong pin and no line at all throw", async () => {
  const used = freshLine();
  await gang("once", machine(false), used);
  await assert.rejects(openGang({ name: "twice", join: used }, machine(false)), { reason: "denied" });
  const [address, code] = used.split(" ");
  await assert.rejects(openGang({ name: "pin", join: address + " " + code + " " + "B".repeat(43) + "=" }, machine(false)), { reason: "unavailable" });
  await assert.rejects(openGang({ name: "typo", join: "hello there" }, machine(false)), { reason: "invalid" });
  await assert.rejects(openGang({ name: "path", join: join(dir, "no-such-file") }, machine(false)), { reason: "invalid" });
  await assert.rejects(openGang({ name: "bob@home", join: false }, machine(false)), { reason: "invalid" });
  await assert.rejects(openGang({ name: "a\u200bb", join: false }, machine(false)), { reason: "invalid" });
});

test("a machine removed from the relay stays removed for joins the app makes by itself; one the person gives gets a new key", async t => {
  const home = machine();
  const relays = join(home, ".shipgang", "v1", "relays");
  await (await gang("removed", home)).list();
  const [file] = readdirSync(relays);
  assert.ok(file);
  const kept = JSON.parse(readFileSync(join(relays, file), "utf8"));
  execFileSync(process.execPath, [main, "remove", kept.member, "--state", state], { stdio: "ignore" });
  const lines = stderrLines(t);
  await (await gang("again", home)).list();
  assert.ok(lines.some(l => l.includes("This machine was removed from the relay. To join again, make a code there")), lines.join("\n"));
  await gang("back", home, join(home, ".shipgang-machines", "join"));
  assert.notEqual(JSON.parse(readFileSync(join(relays, file), "utf8")).key, kept.key);
});

const seen = async (g: Gang) => (await g.list()).some(c => c.name.startsWith("stays@"));
test("a machine that left stays out for the joins the app makes by itself; a join given to connect brings it back", async () => {
  await (await gang("stays", machine())).receive(() => "here", { machines: true });
  const home = machine();
  const relays = join(home, ".shipgang", "v1", "relays");
  await (await gang("leaver", home)).list();
  const [file] = readdirSync(relays);
  assert.ok(file);
  const path = join(relays, file);
  const was = JSON.parse(readFileSync(path, "utf8"));
  // What the plugin's leave keeps.
  const left = JSON.stringify({ host: was.host, port: was.port, pin: was.pin, left: true });
  writeFileSync(path, left, { mode: 0o600 });
  const away = await gang("away", home);
  assert.equal(await seen(away), false);
  await assert.rejects(away.receive(() => "x", { machines: true }), { reason: "unavailable", message: /left its relay/ });
  const saved = join(home, "join");
  copyFileSync(join(home, ".shipgang-machines", "join"), saved);
  rmSync(join(home, ".shipgang-machines", "join"));
  // A relay left is not counted among the kept ones: the other one is used without a line.
  await (await gang("elsewhere", home, freshLine(otherState))).list();
  const alone = await gang("alone", home);
  await alone.receive(() => "x", { machines: true });
  assert.equal(await seen(alone), false);
  assert.equal(readFileSync(path, "utf8"), left);
  assert.equal(await seen(await gang("back", home, saved)), true);
  const now = JSON.parse(readFileSync(path, "utf8"));
  assert.ok(typeof now.key === "string" && now.left === undefined && now.key !== was.key);
});

test("a join file copied with a wider mode is set to 0600 and used", async () => {
  const home = machine();
  const path = join(home, ".shipgang-machines", "join");
  chmodSync(path, 0o644);
  await (await gang("copied", home)).list();
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("a join file that is a link is followed, and the file it names is set to 0600", async () => {
  const home = machine();
  const path = join(home, ".shipgang-machines", "join");
  const real = join(home, "dotfiles-join");
  copyFileSync(path, real);
  chmodSync(real, 0o644);
  rmSync(path);
  symlinkSync(real, path);
  await (await gang("linked", home)).list();
  assert.equal(statSync(real).mode & 0o777, 0o600);
});

test("two of one name on one machine: name@machine names both and is refused", async () => {
  const home = machine();
  for (const answer of ["one", "two"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as two sessions start
    await (await gang("dup", home)).receive(() => answer, { machines: true });
  }
  const asker = await gang("asker", machine());
  const dups = (await asker.list()).filter(c => c.name.startsWith("dup~"));
  assert.equal(dups.length, 2);
  await assert.rejects(asker.ask(dups[0]?.name.replace(/~[^@]*/, ""), "which?"), { reason: "invalid", message: /More than one contact/ });
});

test("two kept memberships and no join file: list and receive say which choice is missing", async t => {
  const home = machine(false);
  await (await gang("a", home, freshLine())).list();
  await (await gang("b", home, freshLine(otherState))).list();
  const lines = stderrLines(t);
  const later = await gang("c", home);
  await later.list();
  assert.ok(lines.some(l => l.includes("2 relays are kept")), lines.join("\n"));
  await assert.rejects(later.receive(() => "x", { machines: true }), { reason: "unavailable", message: /2 relays are kept/ });
});

test("a receiver says once that the relay stopped answering, and once that it is back", async t => {
  const port = String(await freePort());
  const stateFile = join(mkdtempSync(join(dir, "flaky-")), "relay.json");
  const start = () => spawn(process.execPath, [main, "--listen", "127.0.0.1", "--port", port, "--state", stateFile], { stdio: ["ignore", "pipe", "inherit"] });
  let proc = start();
  t.after(() => proc.kill());
  const service = await gang("steady", machine(false), await ready(proc, stateFile));
  await service.receive(() => "steady", { machines: true });
  const lines = stderrLines(t);
  proc.kill();
  await until(() => lines.some(l => l.includes("does not answer")));
  proc = start();
  await until(() => lines.some(l => l.includes("is back")));
  assert.equal(lines.filter(l => l.includes("does not answer")).length, 1, lines.join("\n"));
  await service.close();
});

test("a receiver whose machine was removed says so once, and takes the membership the machine joins with again", async t => {
  const home = machine();
  const relays = join(home, ".shipgang", "v1", "relays");
  const service = await gang("rejoined", home);
  await service.receive(() => "back", { machines: true });
  const [file] = readdirSync(relays);
  assert.ok(file);
  const kept = JSON.parse(readFileSync(join(relays, file), "utf8"));
  const lines = stderrLines(t);
  execFileSync(process.execPath, [main, "remove", kept.member, "--state", state], { stdio: "ignore" });
  await until(() => lines.some(l => l.includes("was removed")));
  await new Promise(resolve => setTimeout(resolve, 2_500));
  assert.equal(lines.filter(l => l.includes("was removed")).length, 1, lines.join("\n"));
  // The person joins again on purpose, from another app of this machine; the receiver must not join by itself.
  await gang("joiner", home, join(home, ".shipgang-machines", "join"));
  const asker = await gang("asker", machine());
  const end = Date.now() + 15_000;
  let found: string | undefined;
  while (found === undefined) {
    assert.ok(Date.now() < end, "the receiver was not listed again: " + lines.join("\n"));
    // oxlint-disable-next-line no-await-in-loop -- polling the relay's list is the point
    found = (await asker.list()).find(c => c.name.startsWith("rejoined@"))?.name;
    // oxlint-disable-next-line no-await-in-loop -- polling the relay's list is the point
    if (found === undefined) await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.equal((await asker.ask(found, "there?")).state, "answered");
  await service.close();
});
