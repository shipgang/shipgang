// An invite pasted into Claude Code: one word with every address of the relay, joined at whichever this machine's network reaches.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { inviteWord, parseInvite } from "../sdk/src/invite.ts";
import { machineNodes, machineRequest } from "../src/board/machines.ts";
import { gives } from "../src/board/page/nearby.ts";
import { readLive } from "../src/live/reader.ts";
import { LiveWriter } from "../src/live/writer.ts";
import { machinesSchema } from "../src/mcp/live.ts";
import { freshContacts, lanRelay, Machine, remote, Session } from "./contacts-fixture.mjs";

const LAN = "192.168.7.5", TAILNET = "100.101.7.5", DEAD = "100.101.7.9", OTHER = "100.101.7.6";
const KNOCK_MS = 5000;

// The relay's owner calls, with the key only its own machine holds.
const owner = async (lan, path, body = {}) => (await lan.call(path, body, JSON.parse(readFileSync(lan.state, "utf8")).admin)).body;
async function invited(lan, kind = "one") {
  return parseInvite((await owner(lan, "/admin/invite", { kind, host: "studio" })).join.replace("/shipgang join ", ""));
}
// A machine whose network reaches the make-believe addresses: LAN and Tailscale lead to the relay, DEAD to nothing, OTHER to another key.
// fresh: a module of its own, so no earlier paste has proved curl's pinning yet.
async function joiner(lan, other, id = "a", fresh = false) {
  const box = new Machine();
  const s = await new Session(box, { id, cwd: "/work/" + id, remote, ...fresh && { plugins: [(await freshContacts()).register] } }).start();
  s.box = box;
  const port = lan.address.split(":")[1];
  s.route = url => url.replace(LAN + ":" + port, lan.address).replace(TAILNET + ":" + port, lan.address).replace(DEAD + ":" + port, "127.0.0.1:9")
    .replace(OTHER + ":" + port, other?.address ?? "127.0.0.1:9");
  return s;
}
const paste = (s, i, addresses, name = "") => s.slash("join " + inviteWord({ ...i, addresses }) + (name ? " " + name : ""));

test("an invite joins at the LAN address alone, at the Tailscale one alone, and past one that is dead; used, it says which machine it let in", async t => {
  const lan = await lanRelay(t);
  const one = await invited(lan);
  assert.deepEqual([one.host, one.addresses], ["studio", ["127.0.0.1"]], "a relay that listens on this machine alone gives that address");
  assert.match(await paste(await joiner(lan, undefined, "a"), one, [LAN], "laptop"), /^Joined the relay at 192\.168\.7\.5:\d+ as "laptop"/);
  assert.match(await paste(await joiner(lan, undefined, "b"), await invited(lan), [TAILNET], "desk"), /^Joined the relay at 100\.101\.7\.5:\d+ as "desk"/);
  assert.match(await paste(await joiner(lan, undefined, "c", true), await invited(lan), [DEAD, LAN], "tablet"), /^Joined the relay at 192\.168\.7\.5:\d+ as "tablet"/);
  assert.match(await paste(await joiner(lan, undefined, "d"), one, [LAN]), /^Not joined: This invite already let laptop in\./);
  assert.match(await paste(await joiner(lan, undefined, "e"), await invited(lan), [DEAD]),
    /^Not joined: This machine is not on the same network as studio\. Put both on the same Wi-Fi, or turn on Tailscale on both, then paste the invite again\.$/);
});

test("a wrong key at one address gets nothing: the machine joins at the other, and with only that one it says why", async t => {
  const [lan, other] = await Promise.all([lanRelay(t), lanRelay(t)]);
  const s = await joiner(lan, other);
  assert.match(await paste(s, await invited(lan), [OTHER, LAN], "laptop"), /^Joined the relay at 192\.168\.7\.5:\d+ as "laptop"/);
  assert.match(await paste(await joiner(lan, other, "b"), await invited(lan), [OTHER]), /^Not joined: Another machine answers where studio should be, with a key that is not its relay's\. Nothing was sent to it\./);
  assert.doesNotMatch(other.output(), /joined|asks to join/, "the other key never got a join");
});

test("for several machines one invite lets each in until End now, and asked first a machine waits with the code both screens show", async t => {
  const lan = await lanRelay(t);
  const several = await invited(lan, "several");
  for (const id of ["a", "b"]) assert.match(await paste(await joiner(lan, undefined, id), several, [LAN], id + "-box"), /^Joined the relay/);
  await owner(lan, "/admin/invite-end");
  assert.match(await paste(await joiner(lan, undefined, "c"), several, [LAN]), /^Not joined: This invite has ended\./);

  await owner(lan, "/admin/ask", { on: true });
  const s = await joiner(lan, undefined, "d");
  const said = await paste(s, await invited(lan), [LAN], "guest");
  const shown = /^Waiting for the person at studio to accept this machine\. Both screens show (\d{3} \d{3})\.$/.exec(said)?.[1];
  assert.ok(shown, said);
  const [asking] = (await owner(lan, "/admin/asking")).asking;
  assert.deepEqual([asking.machine, asking.code, asking.invite], ["guest", shown, true]);
  assert.doesNotMatch(await lan.cli("list").then(r => r.text), /^guest/m, "nothing is granted before Accept");
  await owner(lan, "/admin/answer", { id: asking.id, yes: true });
  for (let i = 0; i < 3 && !(await s.slash("")).startsWith("Joined as \"guest\""); i++) await s.box.advance(KNOCK_MS);
  assert.match(await s.slash(""), /^Joined as "guest"/);
  // The knock that got in first waits up to 5 s for the relay's first answer.
  for (let i = 0; i < 3 && !s.toasts.length; i++) await s.box.advance(KNOCK_MS);
  assert.deepEqual(s.toasts, ["Accepted: this machine is in · /shipgang"], "a session idle since the paste hears it is in");
});

test("a removed machine that pastes a new invite and waits for Accept hears it is in within seconds, not after its minute of backing off", async t => {
  const lan = await lanRelay(t);
  const s = await joiner(lan);
  assert.match(await paste(s, await invited(lan), [LAN], "laptop"), /^Joined the relay/);
  await owner(lan, "/admin/remove", { machine: "laptop" });
  for (let i = 0; i < 5 && !s.toasts.length; i++) await s.box.advance(KNOCK_MS);
  assert.deepEqual(s.toasts, ["This machine was removed from the relay · /shipgang"]);
  await owner(lan, "/admin/ask", { on: true });
  assert.match(await paste(s, await invited(lan), [LAN], "laptop"), /^Waiting for the person at studio/);
  // Its person takes a while to press Accept.
  for (let i = 0; i < 3; i++) await s.box.advance(KNOCK_MS);
  const [asking] = (await owner(lan, "/admin/asking")).asking;
  await owner(lan, "/admin/answer", { id: asking.id, yes: true });
  for (let i = 0; i < 3 && s.toasts.length < 2; i++) await s.box.advance(KNOCK_MS);
  assert.equal(s.toasts[1], "Accepted: this machine is in · /shipgang");
});

test("just after a join every session open here has its row, before the join has woken it, and keeps it", async t => {
  const lan = await lanRelay(t);
  const s = await joiner(lan);
  await new Session(s.box, { id: "b", cwd: "/work/b", remote }).start();
  const open = ["a", "b", "silent"].map(id => ({ id, name: id }));
  assert.match(await paste(s, await invited(lan), [LAN], "laptop"), /^Joined the relay/);
  const ids = async () => (await s.machines(open)).shares.rows.map(r => r.id).sort();
  assert.deepEqual(await ids(), ["a", "b", "silent"]);
  assert.equal((await s.act({ act: "machine-share", session: "b", share: false })).state, "done", "its switch works by then");
  await s.box.advance(60_000);
  assert.deepEqual(await ids(), ["a", "b", "silent"]);
  assert.equal((await s.machines(open)).shares.rows.find(r => r.id === "b").on, false);
});

test("alone and waiting for Accept, every session open here has its row and its switch works: what a person reads before the join", async t => {
  const lan = await lanRelay(t);
  const s = await joiner(lan);
  await new Session(s.box, { id: "b", cwd: "/work/b", remote }).start();
  const open = ["a", "b", "silent"].map(id => ({ id, name: id }));
  const rows = async () => (await s.machines(open)).shares.rows.map(r => r.id + (r.on ? "" : " off")).sort();
  await s.box.advance(60_000);
  assert.deepEqual(await rows(), ["a", "b", "silent"]);
  assert.equal((await s.act({ act: "machine-share", session: "b", share: false })).state, "done");
  assert.deepEqual(await rows(), ["a", "b off", "silent"]);
  await owner(lan, "/admin/ask", { on: true });
  assert.match(await paste(s, await invited(lan), [LAN], "laptop"), /^Waiting for the person at studio/);
  await s.box.advance(60_000);
  assert.equal((await s.machines(open)).here.state, "asking");
  assert.deepEqual(await rows(), ["a", "b off", "silent"]);
});

test("sixty sessions each have a row with its switch and every count says sixty; past two hundred the counts stay true", async t => {
  const lan = await lanRelay(t);
  const desk = await joiner(lan, undefined, "desk");
  await paste(desk, await invited(lan), [LAN], "desk");
  const { key } = await desk.box.joined();
  const s = await joiner(lan);
  await paste(s, await invited(lan), [LAN], "laptop");
  const dir = mkdtempSync(join(tmpdir(), "b1-many-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // As a board reads it: through the server's schema, the live file and the page's own words.
  const nodes = async open => {
    const machines = machinesSchema.parse(await s.machines(open));
    const w = new LiveWriter(join(dir, String(open.length)), () => ({ session: { id: "a", name: "a", cwd: "/work/a" }, talk: [], agents: [], machines }));
    w.flush();
    return machineNodes(readLive(w.path).machines);
  };
  const open = n => ["a", ...Array.from({ length: n - 1 }, (_, i) => "s" + i)].map(id => ({ id, name: id }));
  const words = here => gives({ key: "v:1", name: "mini", state: "invites", sessions: [], acts: [] }, here);
  const opened = (from, to) => Promise.all(Array.from({ length: to - from }, (_, i) => lan.v1("receive", { name: "t" + (from + i), instance: "i-" + (from + i), abilities: [], holdMs: 0 }, key)));
  await opened(0, 59);
  let all = await nodes(open(60));
  const ids = all[0].shares.rows.map(r => r.id);
  assert.deepEqual([...ids].sort(), open(60).map(o => o.id).sort());
  assert.match(words(all[0]), /can then message 60 sessions here, .*, 57 more; also each session you open later\.$/);
  for (const session of ids) {
    const input = { act: "machine-share", on: "m:here", session, share: false };
    assert.ok(machineRequest(all, input), session);
    assert.equal((await s.act({ act: input.act, session, share: false })).state, "done", session);
  }
  all = await nodes(open(60));
  assert.deepEqual([all[0].shares.rows.filter(r => r.on).length, all[1].sessions.length, all[1].more], [0, 60, undefined]);

  await opened(59, 229);
  all = await nodes(open(230));
  const { rows, more } = all[0].shares;
  assert.deepEqual([rows.length, rows.filter(r => r.on).length + more.on, more.on + more.off], [200, 170, 30]);
  assert.match(words(all[0]), /can then message 170 sessions here/);
  assert.deepEqual([all[1].sessions.length, all[1].more], [200, 30]);
});

test("a look begun before Leave that ends after it does not bring the left relay back", async t => {
  const lan = await lanRelay(t);
  const s = await joiner(lan);
  await paste(s, await invited(lan), [LAN], "laptop");
  assert.equal((await s.machines()).here.state, "connected");
  const held = Promise.withResolvers(), free = Promise.withResolvers();
  // The look's last question: by then it has heard that this machine is in.
  s.box.hold = path => path === "/list" ? (held.resolve(), free.promise) : undefined;
  const early = s.machines();
  await held.promise;
  await s.act({ act: "machine-leave" });
  assert.equal(s.board.here, undefined);
  free.resolve();
  await early;
  assert.equal(s.board.here, undefined);
});

test("a machine removed and let in again has all its sessions at the relay within seconds, not after their minute of backing off", async t => {
  const lan = await lanRelay(t);
  const s = await joiner(lan);
  for (const id of ["b", "c"]) await new Session(s.box, { id, cwd: "/work/" + id, remote, plugins: [(await freshContacts()).register] }).start();
  const join = async () => assert.match(await paste(s, await invited(lan), [LAN], "laptop"), /^Joined the relay/);
  await join();
  await s.box.advance(11_000);
  await owner(lan, "/admin/remove", { machine: "laptop" });
  await s.box.advance(11_000);
  await join();
  await s.box.advance(6000);
  assert.match((await lan.cli("list")).text, /^laptop.* 3 open/m);
});

test("a removed machine that pastes its used invite is alone as before, with the note, until its person's Leave", async t => {
  const lan = await lanRelay(t);
  const s = await joiner(lan);
  const used = await invited(lan);
  assert.match(await paste(s, used, [LAN], "laptop"), /^Joined the relay/);
  await owner(lan, "/admin/remove", { machine: "laptop" });
  for (let i = 0; i < 5 && !s.toasts.length; i++) await s.box.advance(KNOCK_MS);
  assert.match(await paste(s, used, [LAN]), /^Not joined: This invite already let laptop in\./);
  const { here, note } = await s.machines();
  assert.deepEqual([here, note?.what], [undefined, "removed"]);
  await s.act({ act: "machine-leave" });
  assert.equal((await s.machines()).note, undefined);
});

test("a removed machine that waits for Accept keeps waiting after it pastes its used invite, and Accept lets it in", async t => {
  const lan = await lanRelay(t);
  const s = await joiner(lan);
  const used = await invited(lan);
  await paste(s, used, [LAN], "laptop");
  await owner(lan, "/admin/remove", { machine: "laptop" });
  for (let i = 0; i < 5 && !s.toasts.length; i++) await s.box.advance(KNOCK_MS);
  await owner(lan, "/admin/ask", { on: true });
  assert.match(await paste(s, await invited(lan), [LAN], "laptop"), /^Waiting for the person at studio/);
  assert.match(await paste(s, used, [LAN]), /^Not joined: This invite already let laptop in\./);
  assert.equal((await s.machines()).here?.state, "asking");
  const [asking] = (await owner(lan, "/admin/asking")).asking;
  await owner(lan, "/admin/answer", { id: asking.id, yes: true });
  for (let i = 0; i < 4 && !(await s.box.joined())?.machine; i++) await s.box.advance(KNOCK_MS);
  assert.equal((await s.box.joined())?.machine, "laptop");
});

for (const byFile of [false, true]) test("a removed machine with a join file stays out after a refused paste, also with a terminal opened later; it had joined by " + (byFile ? "the file" : "an invite"), async t => {
  const lan = await lanRelay(t);
  await lan.cli("key");
  const s = await joiner(lan);
  const used = await invited(lan);
  const give = () => s.box.disk.set("/home/me/.shipgang-machines/join", { text: readFileSync(join(dirname(lan.state), "join"), "utf8"), mtime: 0, version: 1 });
  if (byFile) {
    await paste(await joiner(lan, undefined, "o"), used, [LAN], "other");
    give();
    assert.match(await s.slash("join"), /^Joining the relay/);
    await s.box.advance(KNOCK_MS * 2);
  } else {
    await paste(s, used, [LAN], "laptop");
    give();
  }
  const { machine } = await s.box.joined();
  const listed = async () => (await lan.cli("list")).text.includes(machine + " ");
  assert.ok(await listed());
  await owner(lan, "/admin/remove", { machine });
  for (let i = 0; i < 5 && !s.toasts.length; i++) await s.box.advance(KNOCK_MS);
  // A paste the relay never heard comes between: what it kept must not hide that this machine is out.
  await lan.stop();
  assert.match(await s.slash("join " + [LAN + ":" + lan.address.split(":")[1], used.code, used.pin].join(" ")), /^No relay answers/);
  await lan.start();
  assert.match(await paste(s, used, [LAN]), /^Not joined: Wrong code\./, "a relay started again knows no old invite");
  const { here, note } = await s.machines();
  assert.deepEqual([here, note?.what], [undefined, "removed"]);
  await new Session(s.box, { id: "late", cwd: "/work/late", remote }).start();
  for (let i = 0; i < 30; i++) await s.box.advance(KNOCK_MS);
  assert.equal(await listed(), false);
  assert.equal((await s.machines()).here, undefined);
});

test("Add a machine on the board starts hosting by itself and gives the line; another machine pastes it and the card says it joined", async t => {
  const m = await new Machine().hosts(t);
  const a = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  const made = await a.act({ act: "machine-invite", kind: "one" });
  assert.equal(made.state, "done", made.say);
  assert.match(made.line, /^\/shipgang join sg1\.\S+$/);
  assert.equal((await a.act({ act: "machine-line" })).line, made.line, "a card drawn again gets the same line");
  const b = await new Session(new Machine(), { id: "b", cwd: "/work/b", remote }).start();
  assert.match(await b.slash(made.line.replace("/shipgang ", "") + " laptop"), /^Joined the relay at 127\.0\.0\.1:\d+ as "laptop"/);
  const state = JSON.parse(readFileSync(join(m.real, "relay.json"), "utf8"));
  assert.ok(state.machines.laptop, "the relay holds the machine");
  const removed = await a.act({ act: "machine-remove", machine: "laptop" });
  assert.equal(removed.state, "done");
  assert.match(removed.say, /^laptop is removed: its key no longer works\./);
  assert.equal((await a.act({ act: "machine-remove", machine: "laptop" })).state, "refused", "a Remove that did nothing says so");
  assert.ok(dirname(m.real));
});

test("one way in at a time: making an invite ends the other kind, and End now ends every code that was open", async t => {
  const lan = await lanRelay(t);
  const several = await invited(lan, "several");
  const one = await invited(lan);
  assert.match(await paste(await joiner(lan, undefined, "a"), several, [LAN]), /^Not joined: This invite has ended\./, "the day-long line ended when the one-machine invite was made");
  const again = await invited(lan, "several");
  assert.match(await paste(await joiner(lan, undefined, "b"), one, [LAN]), /^Not joined: This invite has ended\./);
  await owner(lan, "/admin/invite-end");
  assert.match(await paste(await joiner(lan, undefined, "c"), again, [LAN]), /^Not joined: This invite has ended\./);
});

test("Remove ends the invite for several machines, so the removed machine cannot paste the same line and be back", async t => {
  const lan = await lanRelay(t);
  const several = await invited(lan, "several");
  const s = await joiner(lan);
  assert.match(await paste(s, several, [LAN], "laptop"), /^Joined the relay/);
  assert.match((await owner(lan, "/admin/remove", { machine: "laptop" })).say, /The invite for several machines ended too, so it cannot come back with it\./);
  assert.match(await paste(s, several, [LAN], "laptop"), /^Not joined: This invite has ended\./);
});

test("an ask keeps the invite it came with: Accept uses that one, not one made while it waited, and a refused machine may ask again with a new invite", async t => {
  const lan = await lanRelay(t);
  await owner(lan, "/admin/ask", { on: true });
  const s = await joiner(lan, undefined, "a");
  assert.match(await paste(s, await invited(lan), [LAN], "guest"), /^Waiting for the person at studio/);
  const newer = await invited(lan);
  const [asking] = (await owner(lan, "/admin/asking")).asking;
  await owner(lan, "/admin/answer", { id: asking.id, yes: true });
  const card = (await owner(lan, "/admin/asking")).invite;
  assert.deepEqual([card.state, card.joined], ["open", []], "the invite made while guest waited is still open");

  const c = await joiner(lan, undefined, "c");
  assert.match(await paste(c, newer, [LAN], "stranger"), /^Waiting/);
  await owner(lan, "/admin/answer", { id: (await owner(lan, "/admin/asking")).asking[0].id, yes: false });
  assert.match(await paste(c, await invited(lan), [LAN], "stranger"), /^Waiting for the person at studio/, "the person gave it a new invite after refusing");
});

test("an ask taken back is gone on both sides: a late Accept lets nobody in, it is not asked again, and its invite is free for another machine", async t => {
  const lan = await lanRelay(t);
  const asking = async () => (await owner(lan, "/admin/asking")).asking;
  const out = async s => {
    for (let i = 0; i < 4; i++) await s.box.advance(KNOCK_MS);
    assert.deepEqual(await asking(), []);
    assert.doesNotMatch((await lan.cli("list")).text, /guest/);
    assert.match(await s.slash(""), /^Not joined/);
    assert.deepEqual(s.toasts.filter(x => !x.startsWith("This machine was removed")), []);
  };
  // One that never joined, and one with what an earlier membership left.
  const fresh = await joiner(lan, undefined, "a"), older = await joiner(lan, undefined, "b");
  assert.match(await paste(older, await invited(lan), [LAN], "guest"), /^Joined the relay/);
  await owner(lan, "/admin/remove", { machine: "guest" });
  await older.box.advance(KNOCK_MS);
  await owner(lan, "/admin/ask", { on: true });
  for (const s of [fresh, older]) {
    const invite = await invited(lan);
    assert.match(await paste(s, invite, [LAN], "guest"), /^Waiting/);
    const [ask] = await asking();
    assert.match((await s.act({ act: "machine-leave" })).say, /^This machine no longer asks the relay at [\d.:]+\.$/);
    assert.deepEqual(await asking(), [], "its card is gone at once");
    assert.match((await owner(lan, "/admin/answer", { id: ask.id, yes: true })).say, /^No machine asks/);
    await out(s);
    const next = await joiner(lan, undefined, "n-" + ask.id);
    assert.match(await paste(next, invite, [LAN], "next"), /^Waiting/, "the invite it held lets another ask");
    await next.act({ act: "machine-leave" });
  }

  // Taken back while an ask is on its way, so the relay hears them in the other order.
  assert.match(await paste(fresh, await invited(lan), [LAN], "guest"), /^Waiting/);
  let left;
  fresh.box.hold = async path => { if (path === "/join" && !left) { left = true; await fresh.act({ act: "machine-leave" }); } };
  for (let i = 0; i < 3 && !left; i++) await fresh.box.advance(KNOCK_MS);
  assert.equal(left, true);
  await out(fresh);
});

test("an ask is the machine's: another session takes it back, goes on with it when the one that asked closes, and one alone says how it ended", async t => {
  const lan = await lanRelay(t);
  const asking = async () => (await owner(lan, "/admin/asking")).asking;
  await owner(lan, "/admin/ask", { on: true });
  const a = await joiner(lan, undefined, "a");
  const more = await Promise.all(["b", "c"].map(async id => Object.assign(await new Session(a.box, { id, cwd: "/work/" + id, remote }).start(), { route: a.route })));
  const all = [a, ...more];
  assert.match(await paste(a, await invited(lan), [LAN], "guest"), /^Waiting/);
  assert.match((await more[0].act({ act: "machine-leave" })).say, /^This machine no longer asks the relay at/);
  for (let i = 0; i < 4; i++) await a.box.advance(KNOCK_MS);
  assert.deepEqual(await asking(), []);

  assert.match(await paste(a, await invited(lan), [LAN], "guest"), /^Waiting/);
  let by = [];
  a.box.hold = (path, s) => { if (path === "/join") by.push(s.id); };
  for (let i = 0; i < 4; i++) await a.box.advance(KNOCK_MS);
  assert.ok(by.length > 1 && by.every(id => id === "a"), "only the one that asked goes on: " + by);
  await a.end();
  by = [];
  for (let i = 0; i < 6; i++) await a.box.advance(KNOCK_MS);
  assert.ok(by.length > 2 && new Set(by).size === 1 && by[0] !== "a", "then one other alone: " + by);
  const [ask] = await asking();
  assert.equal(ask.machine, "guest");
  await owner(lan, "/admin/answer", { id: ask.id, yes: true });
  for (let i = 0; i < 4; i++) await a.box.advance(KNOCK_MS);
  for (const s of more) assert.match(await s.slash(""), /^Joined as "guest"/);
  assert.deepEqual(all.flatMap(s => s.toasts), ["Accepted: this machine is in · /shipgang"]);
});

const asks = async lan => (await owner(lan, "/admin/asking")).asking.length;

test("a second paste ends the ask the first one left elsewhere, whether it waits too or joins at once", async t => {
  const [x, y] = await Promise.all([lanRelay(t), lanRelay(t)]);
  for (const lan of [x, y]) await owner(lan, "/admin/ask", { on: true });
  const s = await joiner(x), toX = s.route;
  const port = y.address.split(":")[1];
  s.route = url => toX(url).replace(LAN + ":" + port, y.address);
  assert.match(await paste(s, await invited(x), [LAN], "guest"), /^Waiting/);
  assert.match(await paste(s, await invited(y), [LAN], "guest"), /^Waiting/);
  for (let i = 0; i < 4; i++) await s.box.advance(KNOCK_MS);
  assert.deepEqual([await asks(x), await asks(y)], [0, 1]);

  await owner(x, "/admin/ask", { on: false });
  assert.match(await paste(s, await invited(x), [LAN], "guest"), /^Joined the relay/);
  for (let i = 0; i < 4; i++) await s.box.advance(KNOCK_MS);
  assert.equal(await asks(y), 0);
  assert.match(await s.slash(""), /^Joined as "guest"/);
  assert.deepEqual(s.toasts, []);
});

/** More sessions on that machine. */
const beside = (a, ids) => Promise.all(ids.map(async id => Object.assign(await new Session(a.box, { id, cwd: "/work/" + id, remote, plugins: [(await freshContacts()).register] }).start(), { route: a.route })));

test("an ask taken back right as another session asks again stays gone", async t => {
  const lan = await lanRelay(t);
  await owner(lan, "/admin/ask", { on: true });
  const a = await joiner(lan), [b] = await beside(a, ["b"]);
  assert.match(await paste(a, await invited(lan), [LAN], "guest"), /^Waiting/);
  const { set } = a.box.store;
  let left;
  a.box.store.set = async (key, value, opts) => {
    const r = await set(key, value, opts);
    if (key === "machine-ask" && opts?.ifVersion !== undefined && !left) { left = true; await b.act({ act: "machine-leave" }); }
    return r;
  };
  for (let i = 0; i < 4; i++) await a.box.advance(KNOCK_MS);
  assert.equal(left, true);
  assert.equal(await asks(lan), 0);
  assert.match(await a.slash(""), /^Not joined/);
});

test("of two sessions that take an ask over in the same instant, one asks", async t => {
  const lan = await lanRelay(t);
  await owner(lan, "/admin/ask", { on: true });
  const a = await joiner(lan);
  await beside(a, ["b", "c"]);
  assert.match(await paste(a, await invited(lan), [LAN], "guest"), /^Waiting/);
  a.kill();
  a.box.time += 4 * KNOCK_MS;
  const { get } = a.box.store, both = [];
  // Each has read the ask before either writes.
  a.box.store.get = async (key, opts) => {
    const r = await get(key, opts);
    if (key === "machine-ask" && opts?.isVersioned) await new Promise(go => { both.push(go); if (both.length === 2) for (const f of both) f(); setTimeout(go, 1500); });
    return r;
  };
  const by = [];
  a.box.hold = (path, s) => { if (path === "/join") by.push(s.id); };
  await a.box.advance(KNOCK_MS);
  assert.equal(both.length, 2);
  assert.equal(by.length, 1, "asked by: " + by);
});

test("checking hosting gives the pin and no code, and leaves the used card alone", async t => {
  const lan = await lanRelay(t);
  assert.match(await paste(await joiner(lan), await invited(lan), [LAN], "laptop"), /^Joined the relay/);
  assert.deepEqual(await owner(lan, "/admin/hosting"), { hosted: false, pin: lan.pin });
  const card = (await owner(lan, "/admin/asking")).invite;
  assert.deepEqual([card.state, card.joined.map(j => j.machine)], ["used", ["laptop"]]);
});

test("a machine that hosts one relay but joined another offers no Remove, since Remove would act on the one it hosts", async t => {
  const [m, lan] = await Promise.all([new Machine().hosts(t), lanRelay(t)]);
  const a = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  const route = lan.address;
  a.route = url => url.replace(LAN + ":" + route.split(":")[1], route);
  assert.match(await paste(a, await invited(lan), [LAN], "studio-two"), /^Joined the relay/);
  assert.match(await paste(await joiner(lan, undefined, "b"), await invited(lan), [LAN], "laptop"), /^Joined the relay/);
  const removed = await a.act({ act: "machine-remove", machine: "laptop" });
  assert.deepEqual([removed.state, removed.say], ["refused", "Not removed: this machine does not host the relay it joined."]);
});
