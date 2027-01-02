// The short code both screens show: loopback only, so nothing here is multicast or sent to this computer's networks.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createSocket } from "node:dgram";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setFind } from "../src/live/find.ts";
import type { LiveNearby } from "../src/live/format.ts";
import { announcement, answerSign, answerText, commitOf, publicOf, shortCodeOf } from "../sdk/src/invite.ts";
import { Nearby } from "../src/mcp/nearby.ts";
import { ShortCodes } from "../src/mcp/near-code.ts";
import { Members } from "../src/relay/members.ts";
import { machineNodes } from "../src/board/machines.ts";
import { nearbyText } from "../src/board/page/nearby.ts";

const LOOP = "127.0.0.1";
const MINUTE = 60_000;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const PIN = "A".repeat(43) + "=";
const EVIL = "E".repeat(43) + "=";
const seedOf = (n: string) => sha("seed " + n);
const pub = (n: string) => publicOf(seedOf(n));
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

function home(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "b1-code-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  setFind(dir, true);
  return dir;
}
type Box = { n: Nearby; seen: (LiveNearby | undefined)[] };
/** mini hosts a relay and invited studio; each hears only the other, on loopback; drop loses what comes to one of them. */
async function pair(t: TestContext, early = false) {
  const server = createServer();
  await new Promise<void>(r => server.listen(0, LOOP, () => r()));
  t.after(() => server.close());
  const dirs = { a: home(t), b: home(t) };
  writeFileSync(join(dirs.a, "nearby.key"), seedOf("mini"));
  writeFileSync(join(dirs.b, "nearby.key"), seedOf("studio"));
  let na = "";
  /** Invite pressed on mini, as its relay writes it: a new Na, dated now. */
  const invite = (tag = "na") => {
    na = sha(tag);
    const at = Date.now();
    writeFileSync(join(dirs.a, "relay.json"), JSON.stringify({ port: (server.address() as { port: number }).port, pin: PIN,
      near: [{ key: pub("studio"), machine: "studio", at, until: at + 10 * MINUTE, state: "open", na, by: pub("mini") }] }));
  };
  const end = (state: "joined" | "ended" | "gone") => {
    const path = join(dirs.a, "relay.json"), was = JSON.parse(readFileSync(path, "utf8")) as { near: object[] };
    writeFileSync(path, JSON.stringify({ ...was, near: state === "gone" ? [] : was.near.map(n => ({ ...n, state })) }));
  };
  const drop = { a: false, b: false };
  const box = {} as Record<"a" | "b", Box>;
  const open = (w: "a" | "b") => {
    const seen: (LiveNearby | undefined)[] = [];
    const other = w === "a" ? "b" : "a";
    const n = new Nearby({ home: dirs[w], relays: join(dirs[w], "relays"), relayState: join(dirs[w], "relay.json"), name: w === "a" ? "mini" : "studio", port: 0, bind: LOOP,
      interfaces: () => [], targets: async () => box[other]?.n.port ? [LOOP + ":" + box[other].n.port] : [], addresses: () => [LOOP],
      allow: ip => ip === LOOP && !drop[w], publish: v => seen.push(v) });
    t.after(() => n.stop());
    box[w] = { n, seen };
  };
  // Invite is pressed once mini's announcer holds the port, as it does while the board is open; early: just before it starts.
  if (early) { invite(); await wait(5); }
  open("a"); open("b");
  await box.a.n.look();
  if (!early) invite();
  /** Each announces, as at the end of a round, and sends its steps again. */
  const round = async (...who: ("a" | "b")[]) => {
    for (const w of who.length ? who : ["b", "a"] as const) { (box[w].n as unknown as { sentAt: number }).sentAt = -Infinity; await box[w].n.look(); }
    await wait(30);
  };
  const cards = () => ({ a: box.a.seen.at(-1)?.invited[0], b: box.b.seen.at(-1)?.invites[0] });
  const restart = async (w: "a" | "b") => { box[w].n.stop(); open(w); await box[w].n.look(); };
  return { box, drop, round, cards, restart, invite, end, na: () => na };
}
const codes = (p: Awaited<ReturnType<typeof pair>>) => [p.cards().a?.code, p.cards().b?.code];
/** Both show digits, the same ones. */
const same = (p: Awaited<ReturnType<typeof pair>>, why = "") => {
  const [a, b] = codes(p);
  assert.match(a ?? "", /^\d{3} \d{3}$/, why);
  assert.equal(b, a, why);
  return a;
};

test("both screens show the same six digits, made by the two announcers; until then both say checking", async t => {
  const p = await pair(t);
  p.drop.a = true;
  await p.round();
  assert.deepEqual([p.cards().a?.check, p.cards().b?.check], ["checking", "checking"]);
  p.drop.a = false;
  await p.round(); await p.round();
  same(p);
});

/** What each board shows of the invitation: its digits, a check, or nothing. */
function screens(p: Awaited<ReturnType<typeof pair>>) {
  const host = { at: 1, here: { name: "mini", relay: LOOP + ":1", state: "connected" as const }, hosts: true as const, list: [], found: [], asking: [] };
  const alone = { at: 1, list: [], found: [], asking: [] };
  const on = (w: "a" | "b") => machineNodes(w === "a" ? host : alone, { find: true, near: p.box[w].seen.at(-1), now: Date.now() });
  const mini = on("a").find(n => n.key === "n:" + pub("studio").slice(0, 16))?.invited, studio = on("b").find(n => n.key.startsWith("v:"));
  return [mini?.state === "open" ? mini.code ?? mini.check : undefined, studio && (studio.code ?? studio.check)];
}
const DIGITS = /^\d{3} \d{3}$/;

for (const [how, ends] of [["answered", "joined"], ["taken back", "ended"], ["pressed again while it is open", undefined], ["its relay gone for good", "gone"]] as const)
  test("a second Invite, the first one " + how + ": no board shows digits of the first one again, and never two different ones", async t => {
    const p = await pair(t);
    await p.round(); await p.round();
    const first = same(p)!;
    const steps: (string | undefined)[][] = [];
    const look = async () => { await p.round("a"); steps.push(screens(p)); await p.round("b"); steps.push(screens(p)); };
    if (ends) {
      p.end(ends);
      await look();
      assert.deepEqual(steps.at(-1), [undefined, undefined], "gone from both");
    }
    p.invite("second");
    if (!ends) {
      await look();
      assert.deepEqual(steps.at(-1), ["checking", undefined], "studio's board has a look's time to drop the first digits");
    }
    const before = p.box.b.seen.length;
    p.drop.a = true;
    await look();
    assert.deepEqual(steps.at(-1), ["checking", "checking"], "no Nb yet");
    p.drop.a = false;
    await look(); await look();
    const second = same(p)!;
    assert.notEqual(second, first);
    for (const s of steps) {
      const shown = s.filter(x => DIGITS.test(x ?? ""));
      assert.ok(!shown.includes(first) && new Set(shown).size < 2, JSON.stringify(steps));
    }
    assert.ok(p.box.b.seen.slice(before).every(v => v?.invites[0]?.code !== first), "nor for the moment between the announcement and its first step");
  });

test("the word that the first invitation ended is lost: the second one's first step takes its digits off", async t => {
  const p = await pair(t);
  await p.round(); await p.round();
  const first = same(p);
  p.drop.b = true;
  p.invite("second");
  await p.round("a");
  p.drop.b = false;
  p.drop.a = true;
  await p.round("a");
  assert.deepEqual(screens(p), ["checking", "checking"]);
  p.drop.a = false;
  await p.round(); await p.round();
  assert.notEqual(same(p), first);
});

test("a packet lost on either side costs a round, and over five seconds the card says it could not compare, until the digits come", async t => {
  const p = await pair(t);
  p.drop.b = true;
  await p.round(); await p.round();
  assert.equal(p.cards().b, undefined, "studio heard nothing");
  p.drop.b = false;
  p.drop.a = true;
  await p.round();
  await p.box.b.n.look(Date.now() + 6000);
  assert.deepEqual([p.cards().a?.check, p.cards().b?.check], ["checking", "failed"], "studio's Nb is lost: no digits");
  p.drop.a = false;
  await p.round(); await p.round();
  same(p);
});

test("a restart: the invited one before its Nb still ends in equal digits; mini's leaves no digits until Invite again; the invited one's after Na could not compare", async t => {
  const p = await pair(t);
  p.drop.a = true;
  await p.round();
  await p.restart("b");
  p.drop.a = false;
  await p.round(); await p.round();
  const first = same(p, "studio restarted before its Nb came: mini takes the new process's");
  await p.restart("a");
  await p.round(); await p.round();
  assert.deepEqual([p.cards().a?.code, p.cards().a?.check], [undefined, "failed"],
    "mini restarted: another process may have taken the first Nb, so the invitation made before has no digits");
  p.invite("na again");
  await p.round(); await p.round();
  const shown = same(p, "Invite again: new digits");
  assert.notEqual(shown, first);
  await p.restart("b");
  await p.round(); await p.round();
  assert.deepEqual([p.cards().a?.code, p.cards().b?.check], [shown, "failed"], "studio restarted after it showed them: Na for a c it never answered");
});

/** A machine that sends what it is told, from a socket of its own on loopback, with a new time for each packet unless given one. */
async function fake(t: TestContext, seed: string) {
  const s = createSocket("udp4");
  const got: Record<string, unknown>[] = [];
  s.on("message", b => got.push(JSON.parse(b.subarray(64).toString("utf8")) as Record<string, unknown>));
  await new Promise<void>(r => s.bind(0, LOOP, () => r()));
  t.after(() => s.close());
  let t0 = Date.now();
  const packet = (p: object) => announcement(seed, JSON.stringify({ sg: 1, key: publicOf(seed), t: ++t0, from: [LOOP], ...p }));
  return { got, packet, send: (port: number, b: Buffer) => new Promise<void>(r => s.send(b, port, LOOP, () => r())) };
}
async function invited(t: TestContext, blocked?: string) {
  const dir = home(t);
  writeFileSync(join(dir, "nearby.key"), seedOf("studio"));
  if (blocked) writeFileSync(join(dir, "blocked.json"), JSON.stringify([{ key: blocked, machine: "mini", at: 1 }]));
  const seen: (LiveNearby | undefined)[] = [];
  const n = new Nearby({ home: dir, relays: join(dir, "relays"), relayState: join(dir, "relay.json"), name: "studio", port: 0, bind: LOOP, interfaces: () => [],
    targets: async () => [], addresses: () => [LOOP], allow: ip => ip === LOOP, publish: v => seen.push(v) });
  t.after(() => n.stop());
  await n.look();
  return { n, card: () => seen.at(-1)?.invites[0] };
}

test("an old packet played again changes nothing: neither a taken back invitation nor a step comes back", async t => {
  const b = await invited(t);
  const mini = await fake(t, seedOf("mini"));
  const host = { name: "mini", host: { port: 1, pin: PIN } };
  const na = sha("na 2"), c = commitOf(pub("mini"), PIN, pub("studio"), na);
  const invite = mini.packet({ ...host, invite: [pub("studio")] });
  const step = mini.packet({ to: pub("studio"), c, pin: PIN });
  await mini.send(b.n.port!, invite); await mini.send(b.n.port!, step); await wait(30);
  assert.equal(mini.got.length, 1, "studio answered its Nb");
  await mini.send(b.n.port!, step); await wait(30);
  assert.equal(mini.got.length, 1, "the same step again: no answer");
  await mini.send(b.n.port!, mini.packet({ to: pub("studio"), c, pin: PIN, na })); await wait(30);
  const code = b.card()?.code;
  assert.equal(code, shortCodeOf(pub("mini"), PIN, pub("studio"), na, mini.got[0]!.nb as string));
  await mini.send(b.n.port!, mini.packet(host)); await wait(30);
  assert.equal(b.card(), undefined, "taken back");
  await mini.send(b.n.port!, invite); await wait(30);
  assert.equal(b.card(), undefined, "an old announcement played again does not bring it back");
});

test("a packet played from an address its signer did not name is dropped", async t => {
  const b = await invited(t);
  const mini = await fake(t, seedOf("mini"));
  await mini.send(b.n.port!, mini.packet({ name: "mini", from: ["192.168.1.5"] })); await wait(30);
  assert.equal(b.card(), undefined);
  assert.deepEqual((b.n as unknown as { heard: Map<string, unknown> }).heard.size, 0, "a copy sent on from the stranger's own address is not heard");
});

test("a machine refused here gets no answer to its steps", async t => {
  const b = await invited(t, pub("mini"));
  const mini = await fake(t, seedOf("mini"));
  await mini.send(b.n.port!, mini.packet({ name: "mini", host: { port: 1, pin: PIN }, invite: [pub("studio")] }));
  await mini.send(b.n.port!, mini.packet({ to: pub("studio"), c: sha("c"), pin: PIN })); await wait(30);
  assert.deepEqual([b.card(), mini.got.length], [undefined, 0]);
});

/** One exchange between two in memory: what each card shows. */
function exchange(inviter: ShortCodes, invitedOne: ShortCodes, i: string, v: string, na: string, pin = PIN, now = 1) {
  const [c] = inviter.invitations(pub(i), pin, [{ key: pub(v), na, at: now }], now);
  const nb = c && invitedOne.hear(pub(i), c, pub(v), now);
  const reveal = nb && inviter.hear(pub(v), nb, pub(i), now);
  if (reveal) invitedOne.hear(pub(i), reveal, pub(v), now);
  return { a: inviter.inviterCard(pub(i), pin, { key: pub(v), na, at: now }, now, now), b: invitedOne.invitedCard(pub(i), pin, now, now) };
}

test("a stranger in the middle shows each side other digits", () => {
  // mini invites the card that says studio but is the stranger's; the stranger invites studio as mini, with mini's pin.
  const mini = exchange(new ShortCodes(), new ShortCodes(), "mini", "stranger", sha("na mini"));
  const studio = exchange(new ShortCodes(), new ShortCodes(), "stranger", "studio", sha("na stranger"));
  assert.ok("code" in mini.a && "code" in studio.b);
  assert.notEqual(mini.a.code, studio.b.code);
  const fair = exchange(new ShortCodes(), new ShortCodes(), "mini", "studio", sha("na mini"));
  assert.ok("code" in fair.a && "code" in fair.b && fair.a.code === fair.b.code);
});

test("the first Nb for a c counts: a second one, or another pin for a known c, changes nothing", () => {
  const a = new ShortCodes(), b = new ShortCodes();
  const na = sha("na");
  const shown = exchange(a, b, "mini", "studio", na);
  const c = commitOf(pub("mini"), PIN, pub("studio"), na);
  // Only studio's key signs studio's steps; were it to send another Nb, as a stranger would try many, none starts anything.
  for (let i = 0; i < 50; i++) assert.equal(a.hear(pub("studio"), { to: pub("mini"), c, nb: sha("nb " + i) }, pub("mini"), 1), undefined);
  assert.equal(a.hear(pub("stranger"), { to: pub("mini"), c, nb: sha("x") }, pub("mini"), 1), undefined, "nor another key's");
  assert.deepEqual(a.inviterCard(pub("mini"), PIN, { key: pub("studio"), na, at: 1 }, 1, 1), shown.a);
  assert.equal(b.hear(pub("mini"), { to: pub("studio"), c, pin: EVIL }, pub("studio"), 1), undefined, "another pin for that c is dropped");
  assert.deepEqual(b.invitedCard(pub("mini"), EVIL, 1, 1), { check: "checking" });
  assert.deepEqual(b.invitedCard(pub("mini"), PIN, 1, 1), shown.b);
});

test("twenty new c in ten minutes for the whole machine: the 21st gets no answer and its card could not compare", () => {
  const b = new ShortCodes();
  for (let i = 0; i < 20; i++) assert.ok(b.hear(pub("m" + i), { to: pub("studio"), c: sha("c" + i), pin: PIN }, pub("studio"), 1), "c " + i);
  assert.equal(b.hear(pub("late"), { to: pub("studio"), c: sha("c late"), pin: PIN }, pub("studio"), 2), undefined);
  assert.deepEqual(b.invitedCard(pub("late"), PIN, 2, 2), { check: "failed" });
  assert.ok(b.hear(pub("m0"), { to: pub("studio"), c: sha("c0"), pin: PIN }, pub("studio"), 3), "a known c is answered again");
  b.round(10 * MINUTE + 2);
  assert.ok(b.hear(pub("late"), { to: pub("studio"), c: sha("c late"), pin: PIN }, pub("studio"), 10 * MINUTE + 2), "ten minutes on, forgotten");
});

test("Na is new for each press; with Ask me on, the host's ask shows the digits of its own announcer", t => {
  const dir = home(t);
  const m = new Members(join(dir, "relay.json"), join(dir, "join"), "");
  m.pin = PIN;
  const now = Date.now();
  const first = m.near.invite(pub("studio"), "studio", now, pub("mini")).na;
  assert.notEqual(m.near.invite(pub("studio"), "studio", now, pub("mini")).na, first);
  assert.notEqual(m.near.invite(pub("desk"), "desk", now, pub("mini")).na, first);
  const near: LiveNearby = { at: 1, machines: [], invites: [], invited: [{ id: pub("studio").slice(0, 16), key: pub("studio"), machine: "studio", state: "open", until: now + MINUTE, code: "123 456" }] };
  const host = { at: 1, here: { name: "mini", relay: "127.0.0.1:47621", state: "connected" as const }, hosts: true as const, list: [], found: [],
    asking: [{ id: "q1", machine: "studio", from: "192.168.1.5", at: 1, invite: true as const, near: pub("studio") }] };
  const ask = (n: LiveNearby) => machineNodes(host, { find: true, near: n, now }).find(x => x.key === "q:q1")!;
  assert.deepEqual([ask(near).code, ask(near).check], ["123 456", undefined]);
  assert.deepEqual([ask({ ...near, invited: [{ ...near.invited[0]!, code: undefined, check: "checking" }] }).check], ["checking"]);
});

test("Nb is random and lives only in the process that answered: a finished exchange played to another one shows could not compare", () => {
  const na = sha("na"), c = commitOf(pub("mini"), PIN, pub("studio"), na);
  const step = { to: pub("studio"), c, pin: PIN };
  const one = new ShortCodes().hear(pub("mini"), step, pub("studio"), 1), two = new ShortCodes().hear(pub("mini"), step, pub("studio"), 1);
  assert.ok(one?.nb && two?.nb && one.nb !== two.nb, "the same c, two processes, two Nb");
  // A stranger kept c, the pin and Na of an exchange it watched, and plays them to a new process.
  const fresh = new ShortCodes();
  assert.equal(fresh.hear(pub("mini"), { ...step, na }, pub("studio"), 2), undefined, "nothing to answer");
  assert.deepEqual(fresh.invitedCard(pub("mini"), PIN, 2, 2), { check: "failed" });
  assert.deepEqual(fresh.hear(pub("mini"), step, pub("studio"), 3), undefined, "nor later for that c");
});

test("a relay away for one look keeps the exchange: a second Nb still changes nothing", async t => {
  const dir = home(t);
  writeFileSync(join(dir, "nearby.key"), seedOf("mini"));
  const listen = (port: number) => new Promise<ReturnType<typeof createServer>>(r => { const s = createServer(c => c.on("error", () => {})).listen(port, LOOP, () => r(s)); });
  let server = await listen(0);
  const port = (server.address() as { port: number }).port;
  t.after(() => server.close());
  const seen: (LiveNearby | undefined)[] = [];
  const n = new Nearby({ home: dir, relays: join(dir, "relays"), relayState: join(dir, "relay.json"), name: "mini", port: 0, bind: LOOP, interfaces: () => [],
    targets: async () => [], addresses: () => [LOOP], allow: ip => ip === LOOP, publish: v => seen.push(v) });
  t.after(() => n.stop());
  await n.look();
  const at = Date.now();
  writeFileSync(join(dir, "relay.json"), JSON.stringify({ port, pin: PIN, near: [{ key: pub("studio"), machine: "studio", at, until: at + 10 * MINUTE, state: "open", na: sha("na"), by: pub("mini") }] }));
  const studio = await fake(t, seedOf("studio"));
  await studio.send(n.port!, studio.packet({ name: "studio" })); await wait(30);
  (n as unknown as { sentAt: number }).sentAt = -Infinity;
  await n.look(); await wait(30);
  const c = studio.got.find(g => g.c)?.c;
  assert.ok(c, "mini sent its c");
  await studio.send(n.port!, studio.packet({ to: pub("mini"), c, nb: sha("nb 1") })); await wait(30);
  const first = seen.at(-1)?.invited[0]?.code;
  assert.match(first ?? "", /^\d{3} \d{3}$/);
  await new Promise(r => server.close(r));
  await n.look();
  server = await listen(port);
  await n.look();
  await studio.send(n.port!, studio.packet({ to: pub("mini"), c, nb: sha("nb 2") })); await wait(30);
  await n.look();
  assert.equal(seen.at(-1)?.invited[0]?.code, first, "a stranger's Nb sent after the relay was away for a look is still ignored");
});

test("a c is answered only from a machine whose announcement invites this one", async t => {
  const b = await invited(t);
  const mini = await fake(t, seedOf("mini"));
  const host = { name: "mini", host: { port: 1, pin: PIN } };
  await mini.send(b.n.port!, mini.packet(host));
  await mini.send(b.n.port!, mini.packet({ to: pub("studio"), c: sha("c 1"), pin: PIN })); await wait(30);
  assert.equal(mini.got.length, 0, "no invitation announced: no answer, and nothing of the 20 used");
  await mini.send(b.n.port!, mini.packet({ ...host, invite: [pub("studio")] }));
  await mini.send(b.n.port!, mini.packet({ to: pub("studio"), c: sha("c 2"), pin: PIN })); await wait(30);
  assert.equal(mini.got.length, 1);
});

test("after a Refuse its address is quiet for ten minutes: only an invitation, or the key it was refused with, asks from there", t => {
  const dir = home(t);
  const m = new Members(join(dir, "relay.json"), join(dir, "join"), "");
  m.pin = PIN;
  const from = "192.168.1.66";
  const ask = (who: string, k = sha("key " + who + Math.random())) =>
    ({ key: k, knock: true, machine: "mini", near: { key: pub(who), sig: answerSign(seedOf(who), answerText("join", PIN, sha(k))!) } });
  const now = Date.now();
  assert.ok("pending" in m.join(ask("s0"), now, from));
  m.answer(m.asking(now)[0]!.id, false, now);
  assert.throws(() => m.join(ask("s1"), now, from), /refused a machine at this address/, "a new key each time brings no new card");
  assert.throws(() => m.join({ key: sha("plain"), knock: true }, now, from), /refused a machine at this address/, "nor no key");
  m.near.invite(pub("s2"), "s2", now, pub("mini"));
  assert.ok("member" in m.join(ask("s2"), now, from), "an invitation this relay's person gave");
  writeFileSync(join(dir, "blocked.json"), "[]");
  assert.ok("pending" in m.join(ask("s0"), now, from), "the key it was refused with, once unblocked");
  m.answer(m.asking(now)[0]!.id, false, now);
  assert.ok("pending" in m.join(ask("s3"), now, "192.168.1.67"), "another address");
  assert.ok("pending" in m.join(ask("s4"), now + 10 * MINUTE + 1, from), "ten minutes on");
});

test("a refusal names the inviter's key: one collected by a false card in front of this relay does not refuse the real invitation", t => {
  const dir = home(t);
  const m = new Members(join(dir, "relay.json"), join(dir, "join"), "");
  m.pin = PIN;
  const now = Date.now();
  m.near.invite(pub("studio"), "studio", now, pub("mini"));
  const no = (inviter: string, what = "refuse") => ({ key: pub("studio"), sig: answerSign(seedOf("studio"), answerText(what, PIN, pub(inviter))!) });
  assert.equal(m.nearRefuse(no("thief"), now), undefined, "studio refused the stranger's card, which named this relay's pin");
  assert.equal(m.state.near![0]!.state, "open");
  assert.equal(m.nearRefuse(no("mini"), now), "studio");
  assert.equal(m.near.unrefuse(no("thief", "unrefuse")), undefined);
  assert.equal(m.near.unrefuse(no("mini", "unrefuse")), "studio");
  assert.throws(() => m.near.invite(pub("desk"), "desk", now, undefined), /by must be/, "an invitation names its inviter");
});

test("Invite pressed just before the announcer starts: no digits, the card says to press Invite again, and that gives them", async t => {
  const p = await pair(t, true);
  await p.round(); await p.round();
  assert.deepEqual([p.cards().a?.code, p.cards().a?.check], [undefined, "failed"]);
  const host = { at: 1, here: { name: "mini", relay: "127.0.0.1:47621", state: "connected" as const }, hosts: true as const, list: [], found: [], asking: [] };
  const node = machineNodes(host, { find: true, near: p.box.a.seen.at(-1), now: Date.now() }).find(x => x.name === "studio")!;
  assert.deepEqual(node.acts, ["machine-invite", "machine-invite-end"]);
  assert.match(nearbyText(node, Date.now()).note, /could not compare\. Press Invite again for new digits\.$/);
  p.invite("again");
  await p.round(); await p.round();
  same(p, "the new invitation is dated after the announcer began");
});
