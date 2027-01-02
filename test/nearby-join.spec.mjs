// Two presses: Invite on one machine, Accept on the other, through the real relay and hooks, all on loopback.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createSocket } from "node:dgram";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, request } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { machineNodes, machineRequest } from "../src/board/machines.ts";
import { nearbyText } from "../src/board/page/nearby.ts";
import { announcement, parseInvite, publicOf } from "../sdk/src/invite.ts";
import { setFind } from "../src/live/find.ts";
import { certificate } from "../src/relay/net.ts";
import { idOf } from "../src/live/nearby.ts";
import { MIN_CLAUDE_CODE } from "../src/mcp/host-gate.ts";
import { Nearby } from "../src/mcp/nearby.ts";
import { Machine, remote, Session } from "./contacts-fixture.mjs";

const LOOP = "127.0.0.1";
const sha = s => createHash("sha256").update(s).digest("hex");
const ALONE = { at: 1, list: [], found: [], asking: [] };

/** A machine with its own real ~/.shipgang and the one server that finds machines for it. */
async function box(t, name, id, hosts = false) {
  // Its own real ~/.shipgang-machines, where the relay and the plugin keep who is blocked, for the announcer to read.
  const m = hosts ? await new Machine().hosts(t) : new Machine().ownFolder(t);
  m.shared = mkdtempSync(join(tmpdir(), "b1-near-sg-"));
  t.after(() => rmSync(m.shared, { recursive: true, force: true }));
  const v1 = join(m.shared, "v1");
  setFind(v1, true);
  const s = await new Session(m, { id, cwd: "/work/" + id, remote }).start();
  const seen = [];
  s.near = new Nearby({ home: v1, relays: join(v1, "relays"), relayState: join(m.real ?? v1, "relay.json"), name, port: 0, bind: LOOP, interfaces: () => [],
    targets: async () => (s.to ?? []).map(o => LOOP + ":" + o.near.port), addresses: () => [LOOP], allow: ip => ip === LOOP, publish: v => seen.push(v) });
  t.after(() => s.near.stop());
  await s.near.look();
  s.heard = () => seen.at(-1);
  s.seed = () => readFileSync(join(v1, "nearby.key"), "utf8").trim();
  s.key = () => publicOf(s.seed());
  s.m = m;
  return s;
}
/** Each looks and announces again, as at the end of a round, until what is wanted is heard. */
async function until(check, what, ...all) {
  for (let i = 0; i < 100; i++) {
    for (const s of all) { s.near.sentAt = -Infinity; await s.near.look(); }
    const v = check();
    if (v) return v;
    await new Promise(r => setTimeout(r, 20));
  }
  assert.fail("never: " + what);
}
/** What the door would place for a press on this node, built from this machine's own view. */
function press(s, machines, key, act) {
  const near = s.heard();
  const nodes = machineNodes(machines, { find: true, near, now: Date.now() });
  const fields = machineRequest(nodes, { act, on: key }, near);
  assert.ok(fields, act + " on " + key + " is offered: " + JSON.stringify(nodes.map(n => [n.key, n.acts])));
  return s.act({ act, ...fields });
}
const relayState = s => JSON.parse(readFileSync(join(s.m.real, "relay.json"), "utf8"));
const hostView = s => ({ ...ALONE, here: { name: "machine", relay: LOOP + ":" + s.m.hostPort, state: "connected" }, hosts: true });

/** Both boards, from what the real hooks and announcers say once each has looked. */
async function boards(a, b) {
  a.to = [b];
  b.to = [a];
  for (const s of [a, b]) await s.near.look();
  await until(() => [a, b].every(s => s.near.me.member || s.heard()?.machines.length || s === a && b.near.me.member || s === b && a.near.me.member), "each heard the other, unless it is in", a, b);
  const views = [];
  for (const s of [a, b]) views.push(machineNodes(await s.machines(), { find: true, near: s.heard(), now: Date.now() }));
  return views.map((nodes, i) => ({ nodes, here: nodes[0], state: nodes[0].state, note: nodes[0].note, acts: nodes[0].acts, near: nodes.find(n => n.key === "n:" + idOf((i ? a : b).key())) }));
}
/** A board that says to press Invite on the other one is right only when that one has the button. */
function paired([a, b], when) {
  for (const [x, y] of [[a, b], [b, a]]) {
    const words = x.near && nearbyText(x.near, Date.now(), x.state === "alone").note;
    if (words?.startsWith("Press Invite on ")) assert.ok(y.near?.acts.includes("machine-invite"), when + ": " + words);
  }
}
/** What the hook reports reaches the live file through the real server, also beside a part that is refused. */
async function taken(t, machines) {
  const home = mkdtempSync(join(tmpdir(), "b1-report-"));
  const client = new Client({ name: "claude-code", version: MIN_CLAUDE_CODE });
  t.after(async () => { await client.close(); rmSync(home, { recursive: true, force: true }); });
  const env = { PATH: process.env.PATH ?? "", HOME: home, SHIPGANG_HOME: home };
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dirname, "../plugin/dist/server.mjs"), "--panel"], env, stderr: "ignore" }));
  const reply = await client.callTool({ name: "live_report", arguments: { session: { id: "a", name: "a", cwd: "/work/a" }, takes: true, machines, apps: [{}] } });
  assert.equal(reply.content[0].text, "ok");
  const live = join(home, "v1", "live");
  const file = () => existsSync(live) && readdirSync(live).find(f => f.endsWith(".json"));
  for (let i = 0; i < 100 && !file(); i++) await new Promise(r => setTimeout(r, 30));
  assert.match(machines.asking[0].near, /^[\da-f]{64}$/);
  assert.deepEqual(JSON.parse(readFileSync(join(live, file()), "utf8")).machines, machines);
}
/** Ending a relay waits on the clock for it. */
async function ticked(s, running) {
  let done = false;
  running.then(() => { done = true; }, () => { done = true; });
  while (!done) { await new Promise(r => setTimeout(r, 30)); if (!done) await s.m.advance(300); }
  return running;
}
const up = s => new Promise(r => { const c = connect(s.m.hostPort, LOOP, () => { c.destroy(); r(true); }).on("error", () => r(false)); });
/** One relay a machine: its own ends, within the second it takes to read that. */
async function ended(s) {
  for (let i = 0; i < 60; i++) { if (!await up(s)) return; await new Promise(r => setTimeout(r, 50)); }
  assert.fail("its own relay still runs");
}
const presses = async (s, key, act, extra = {}) => {
  const fields = machineRequest(machineNodes(await s.machines(), { find: true, near: s.heard(), now: Date.now() }), { act, on: key, ...extra }, s.heard());
  assert.ok(fields, act + " on " + key + " is offered");
  const r = await ticked(s, s.act({ act, ...fields }));
  assert.equal(r.state, "done", r.say);
  return r;
};

test("a host with nobody in is alone: it says so, each board can invite the other, and it can join that one, which ends its own relay", async t => {
  const mini = await box(t, "mini", "a", true), studio = await box(t, "studio", "b", true);
  for (const s of [mini, studio]) await s.act({ act: "machine-rename", text: s.near.o.name });
  await presses(mini, "m:here", "machine-invite", { kind: "one" });
  let both = await boards(mini, studio);
  paired(both, "one hosts");
  assert.deepEqual(both.map(b => [b.state, b.near.acts]), [["alone", ["machine-invite"]], ["alone", ["machine-invite"]]]);
  await presses(studio, "m:here", "machine-invite", { kind: "one" });
  both = await boards(mini, studio);
  paired(both, "both host");
  for (const b of both) {
    assert.deepEqual([b.state, b.near.acts], ["alone", ["machine-invite"]]);
    assert.ok(b.acts.includes("machine-paste") && !b.acts.includes("machine-leave"));
  }
  await presses(mini, both[0].near.key, "machine-invite");
  const offer = await until(() => studio.heard()?.invites[0], "studio sees the invitation", mini, studio);
  await presses(studio, "v:" + offer.id, "machine-accept");
  both = await boards(mini, studio);
  assert.deepEqual(both.map(b => [b.state, b.nodes.filter(n => n.key.startsWith("m:")).length]), [["online", 2], ["online", 2]]);
  await ended(studio);
  await presses(studio, "m:here", "machine-leave");
  both = await boards(mini, studio);
  paired(both, "studio left");
  assert.deepEqual(both.map(b => [b.state, b.note, b.near.acts]), [["alone", undefined, ["machine-invite"]], ["alone", undefined, ["machine-invite"]]]);
  await mini.act({ act: "machine-invite-end" });
  for (let i = 0; i < 14; i++) { await mini.m.advance(5000); await ticked(mini, mini.machines()); }
  both = await boards(mini, studio);
  assert.equal(both[0].acts.includes("machine-line"), false, "its relay ended by itself");
});

test("/shipgang join typed in a terminal ends a lone host's own relay, whether it is let in at once or waits; a failed one leaves it", async t => {
  const mini = await box(t, "mini", "a", true);
  for (const [id, ask] of [["b", false], ["c", true]]) {
    const studio = await box(t, "studio-" + id, id, true);
    await presses(studio, "m:here", "machine-invite", { kind: "one" });
    const { line } = await ticked(mini, mini.act({ act: "machine-invite", kind: "one" }));
    await mini.act({ act: "machine-ask", ask });
    const typed = words => ticked(studio, studio.slash(words));
    await typed("join sg1.nonsense");
    assert.deepEqual([await up(studio), (await studio.machines()).hosts], [true, true]);
    assert.match(await typed(line.replace("/shipgang ", "")), ask ? /^Waiting for the person/ : /^Joined the relay/);
    const view = await studio.machines();
    assert.deepEqual([view.hosts, view.here.state], [undefined, ask ? "asking" : "connected"]);
    await ended(studio);
  }
});

test("a lone host that joins another ends its own group: who got in or asked meanwhile hears it and is alone, and its open invite is dead", async t => {
  const mini = await box(t, "mini", "a", true), studio = await box(t, "studio", "b", true), guest = await box(t, "guest", "c"), late = await box(t, "late", "d");
  for (const s of [mini, studio]) await s.act({ act: "machine-rename", text: s.near.o.name });
  const day = (await presses(mini, "m:here", "machine-invite", { kind: "several" })).line;
  const { line } = await presses(studio, "m:here", "machine-invite", { kind: "one" });
  const paste = (s, text) => ticked(s, s.act({ act: "machine-paste", text }));
  let said;
  mini.m.hold = async path => {
    if (path !== "/join" || said) return;
    said = [(await paste(guest, day)).say];
    await adminCall(mini, "/admin/ask", { on: true });
    said.push((await paste(late, day)).say);
  };
  assert.match((await paste(mini, line)).say, /^Joined the relay/);
  assert.match(said[0], /^Joined the relay/);
  assert.match(said[1], /^Waiting for the person/);
  for (const s of [guest, late]) {
    for (let i = 0; i < 4; i++) await s.m.advance(5000);
    const { here, note } = await s.machines();
    assert.deepEqual([here, note?.what], [undefined, "ended"]);
  }
  await ended(mini);
  assert.equal(relayState(mini).several.ended, true);
  assert.deepEqual(Object.keys(relayState(studio).machines).sort(), ["mini", "studio"]);
});

test("two lone hosts that accept each other at once both end alone or both in one group, never offline", async t => {
  const mini = await box(t, "mini", "a", true), studio = await box(t, "studio", "b", true);
  for (const s of [mini, studio]) { await s.act({ act: "machine-rename", text: s.near.o.name }); await presses(s, "m:here", "machine-invite", { kind: "one" }); }
  const both = await boards(mini, studio);
  await presses(mini, both[0].near.key, "machine-invite");
  await presses(studio, both[1].near.key, "machine-invite");
  const offers = await until(() => mini.heard()?.invites[0] && studio.heard()?.invites[0] && [mini.heard().invites[0], studio.heard().invites[0]], "each invites the other", mini, studio);
  await Promise.all([mini, studio].map((s, i) => press(s, ALONE, "v:" + offers[i].id, "machine-accept")).map((p, i) => ticked([mini, studio][i], p)));
  for (let i = 0; i < 4; i++) for (const s of [mini, studio]) { await s.m.advance(5000); await ticked(s, s.machines()); }
  const states = (await boards(mini, studio)).map(b => b.state);
  assert.ok(states[0] === states[1] && ["alone", "online"].includes(states[0]), states.join());
  if (states[0] === "alone") for (const b of await boards(mini, studio)) assert.deepEqual(b.near.acts, ["machine-invite"]);
});

test("the line a relay run by hand prints, typed or pasted on the board, waits for Accept and is then in", async t => {
  const mini = await box(t, "mini", "a", true);
  await ticked(mini, mini.act({ act: "machine-invite", kind: "one" }));
  await mini.act({ act: "machine-ask", ask: true });
  for (const [id, board] of [["b", false], ["c", true]]) {
    const studio = await box(t, "studio-" + id, id);
    const { line } = await ticked(mini, mini.act({ act: "machine-invite", kind: "one" }));
    const { port, code, pin } = parseInvite(line.split(" ").at(-1));
    const words = "join " + [LOOP + ":" + port, code, pin].join(" ");
    const said = board ? (await presses(studio, "m:here", "machine-paste", { text: "/shipgang " + words })).say : await ticked(studio, studio.slash(words));
    assert.match(said, /^Waiting for the person/);
    assert.equal((await studio.machines()).here?.state, "asking");
    const [ask] = (await mini.machines()).asking;
    assert.equal((await mini.act({ act: "machine-accept", ask: ask.id })).state, "done");
    await studio.m.advance(10_000);
    const { here, list } = await studio.machines();
    assert.deepEqual([here?.state, here && list.length > 0], ["connected", true]);
  }
});

test("an invitation accepted while the host asks first shows the same digits on both boards, is online at once, and the host leaving reads as that", async t => {
  const mini = await box(t, "mini", "a", true), studio = await box(t, "studio", "b");
  for (const s of [mini, studio]) await s.act({ act: "machine-rename", text: s.near.o.name });
  const [first] = await boards(mini, studio);
  await presses(mini, first.near.key, "machine-invite");
  await mini.act({ act: "machine-ask", ask: true });
  const offer = await until(() => studio.heard()?.invites[0]?.code && studio.heard().invites[0], "the invitation and its digits", mini, studio);
  await presses(studio, "v:" + offer.id, "machine-accept");
  let [host, guest] = await boards(mini, studio);
  const ask = host.nodes.find(n => n.key.startsWith("q:"));
  await taken(t, await mini.machines());
  assert.deepEqual([guest.state, guest.here.code, ask.code], ["joining", offer.code, offer.code]);

  await presses(mini, ask.key, "machine-accept");
  assert.deepEqual((await mini.machines()).list.map(m => [m.name, m.online]), [["studio", true]], "before it asks again");
  await studio.m.advance(10_000);
  const before = await studio.machines();
  assert.equal(before.here.state, "connected");
  await until(() => studio.heard()?.member, "its announcer knows too", mini, studio);

  await presses(mini, "m:here", "machine-leave");
  await studio.m.advance(16_000);
  await until(() => studio.heard() && !studio.heard().member && studio.heard().machines.length, "its announcer knows it is out", mini, studio);
  assert.deepEqual(machineNodes(before, { find: true, near: studio.heard(), now: Date.now() }).map(n => n.key), ["m:here", "m:mini"], "nobody twice until the next look");
  [host, guest] = await boards(mini, studio);
  assert.deepEqual([guest.state, guest.note, guest.near.acts], ["alone", "mini ended the group.", ["machine-invite"]]);
});

test("a machine that joins by a pasted line is not also listed nearby on the host's board", async t => {
  const mini = await box(t, "mini", "a", true), studio = await box(t, "studio", "b");
  const { line } = await presses(mini, "m:here", "machine-invite", { kind: "one" });
  assert.ok((await boards(mini, studio))[0].near);
  await presses(studio, "m:here", "machine-paste", { text: line });
  const [host, guest] = await boards(mini, studio);
  assert.deepEqual([host.state, guest.state, host.near], ["online", "online", undefined]);
});

test("a removed machine announces again and accepts a new invitation without leaving first", async t => {
  const mini = await box(t, "mini", "a", true);
  const studio = await box(t, "studio", "b");
  mini.to = [studio];
  studio.to = [mini];
  async function pair(host, guest) {
    const peer = await until(() => mini.heard()?.machines.find(x => x.key === studio.key()), "studio announced", mini, studio);
    const sent = await press(mini, host, "n:" + peer.id, "machine-invite");
    assert.equal(sent.state, "done", sent.say);
    const offer = await until(() => studio.heard()?.invites[0], "studio sees the invitation", mini, studio);
    const accepted = await press(studio, guest, "v:" + offer.id, "machine-accept");
    assert.match(accepted.say, /^Joined the relay/);
    await until(() => studio.heard()?.member, "studio joined", mini, studio);
  }
  await pair(ALONE, ALONE);
  const first = studio.m.membership();
  const removed = await mini.act({ act: "machine-remove", machine: first.member });
  assert.equal(removed.state, "done", removed.say);
  await studio.m.advance(16_000);
  assert.equal(studio.m.membership().left, true, "its key is gone, so it is alone");
  const gone = { ...ALONE, note: { what: "removed", relay: LOOP + ":" + mini.m.hostPort } };
  const by = () => machineNodes(gone, { find: true, near: studio.heard(), now: Date.now() })[0].note;
  assert.equal(await until(() => by() === "mini removed this machine." && by(), "studio names who removed it", mini, studio), "mini removed this machine.");
  assert.equal(machineNodes(gone, { find: false, now: Date.now() })[0].note, gone.note.relay + " removed this machine.", "unheard, its address");
  await pair(hostView(mini), gone);
  const next = studio.m.membership();
  assert.notEqual(next.key, first.key);
  assert.equal(next.removed, undefined);
  assert.equal(relayState(mini).machines[next.member].hash, sha(next.key));
});

test("the name a person gives a machine is the one the others hear nearby, alone and once it hosts", async t => {
  const mini = await box(t, "mac-studio", "a", true);
  const studio = await box(t, "studio", "b");
  mini.to = [studio];
  studio.to = [mini];
  const named = () => studio.heard()?.machines.find(x => x.key === mini.key())?.name;
  assert.equal(await until(named, "studio hears it", mini, studio), "mac-studio");
  assert.equal((await mini.act({ act: "machine-rename", text: "My Mini" })).state, "done");
  await until(() => named() === "my-mini", "studio hears the name given while alone", mini, studio);
  const peer = await until(() => mini.heard()?.machines[0], "mini hears studio", mini, studio);
  await press(mini, ALONE, "n:" + peer.id, "machine-invite");
  assert.equal((await until(() => studio.heard()?.invites[0], "its invitation", mini, studio)).name, "my-mini");
  assert.deepEqual(Object.keys(relayState(mini).machines), ["my-mini"]);
  assert.equal((await mini.act({ act: "machine-rename", text: "attic" })).state, "done");
  await until(() => named() === "attic" && studio.heard().invites[0].name === "attic", "and the one given on its relay", mini, studio);
});

test("mini invites studio, studio accepts and is in; a copy of the name gets no invitation and only asks; refused and taken back say so; Unblock lets Invite again work", async t => {
  const mini = await box(t, "mini", "a", true);
  const studio = await box(t, "studio", "b");
  const copy = await box(t, "studio", "c");
  mini.to = [studio, copy];
  studio.to = copy.to = [mini];

  const heard = await until(() => mini.heard()?.machines.length === 2 && mini.heard().machines, "mini hears both", mini, studio, copy);
  const real = heard.find(x => x.key === studio.key());
  assert.ok(real && heard.some(x => x.key === copy.key() && x.name === "studio"), "two machines called studio, told apart by key");

  assert.match((await press(mini, ALONE, "n:" + real.id, "machine-invite")).say, /^Invited studio\./, "one press, and mini starts hosting by itself");
  const invite = await until(() => studio.heard()?.invites[0]?.code && studio.heard().invites[0], "studio hears its invitation and its digits", mini, studio, copy);
  const record = await until(() => mini.heard()?.invited[0]?.code && mini.heard().invited[0], "mini sees its invitation and its digits", mini, studio);
  assert.equal(invite.code, record.code, "both screens show the same code");
  assert.deepEqual([invite.name, record.state], ["mini", "open"]);
  assert.deepEqual(copy.heard().invites, [], "the copy of the name gets no invitation");

  // Mini is only heard by the copy, so it has no Join there; the copy even sends what an Accept would: it only asks.
  const members = () => Object.keys(relayState(mini).machines).length;
  const before = members();
  const miniOnCopy = machineNodes(ALONE, { find: true, near: copy.heard(), now: Date.now() }).find(n => n.name === "mini");
  assert.deepEqual([miniOnCopy.hosts, miniOnCopy.acts], [undefined, ["machine-invite"]]);
  assert.match((await copy.act({ act: "machine-near-accept", near: invite.id, address: invite.address, port: invite.port, pin: invite.pin })).say, /^Asked the relay/);
  assert.equal(members(), before);

  const seed = studio.seed();
  const done = await press(studio, ALONE, "v:" + invite.id, "machine-accept");
  assert.equal(done.state, "done", done.say);
  assert.match(done.say, /^Joined the relay at 127\.0\.0\.1:\d+ as "/, "the second press: it is in");
  assert.equal(members(), before + 1);
  assert.equal(studio.seed(), seed, "the machine keeps its key: only signatures left it");
  assert.equal((await until(() => mini.heard()?.invited.find(i => i.state === "joined"), "mini sees it joined", mini)).key, studio.key());
  // It stops announcing once in, but is still heard for a while: it is in, so nothing invites it.
  const joinedNode = machineNodes(hostView(mini), { find: true, near: mini.heard(), now: Date.now() }).find(n => n.key === "n:" + real.id);
  assert.deepEqual([joinedNode?.invited?.state, joinedNode?.acts], ["joined", []]);

  const desk = await box(t, "desk", "d");
  const lamp = await box(t, "lamp", "e");
  mini.to = [desk, lamp];
  desk.to = lamp.to = [mini];
  const deskNear = await until(() => mini.heard()?.machines.find(x => x.name === "desk" && x.key === desk.key()), "mini hears desk", mini, desk);
  const lampNear = await until(() => mini.heard()?.machines.find(x => x.name === "lamp"), "mini hears lamp", mini, lamp);
  await press(mini, hostView(mini), "n:" + deskNear.id, "machine-invite");
  await press(mini, hostView(mini), "n:" + lampNear.id, "machine-invite");
  await until(() => desk.heard()?.invites[0] && lamp.heard()?.invites[0], "both hear theirs", mini, desk, lamp);
  assert.match((await press(desk, ALONE, "v:" + desk.heard().invites[0].id, "machine-refuse")).say, /^Refused/);
  const stale = lamp.heard().invites[0];
  assert.match((await press(mini, hostView(mini), "n:" + lampNear.id, "machine-invite-end")).say, /taken back/);
  const states = await until(() => {
    const i = mini.heard()?.invited ?? [];
    const of = h => i.find(x => x.key === h)?.state;
    return of(deskNear.key) === "refused" && of(lampNear.key) === "ended" && i;
  }, "mini sees refused and taken back", mini);
  assert.ok(states);
  await until(() => lamp.heard()?.invites.length === 0, "the invitation goes from lamp's board", mini, lamp);
  assert.match((await lamp.act({ act: "machine-near-accept", near: stale.id, address: stale.address, port: stale.port, pin: stale.pin })).say, /^Asked the relay/,
    "an Accept after it was taken back only asks");

  // Refused, desk is still the same machine, one card on mini's board, with nothing to press until desk unblocks mini.
  const deskCard = () => machineNodes(hostView(mini), { find: true, near: mini.heard(), now: Date.now() }).filter(n => n.name === "desk");
  assert.deepEqual(deskCard().map(n => [n.state, n.acts.join(), n.invited?.state]), [["nearby", "", "refused"]]);
  const miniOnDesk = await until(() => machineNodes(ALONE, { find: true, near: desk.heard(), now: Date.now() }).find(n => n.name === "mini"), "desk's card for mini", mini, desk);
  assert.deepEqual([miniOnDesk.state, miniOnDesk.acts], ["blocked", ["machine-unblock"]]);
  assert.match((await press(desk, ALONE, miniOnDesk.key, "machine-unblock")).say, /^Unblocked mini\./);
  await until(() => deskCard()[0]?.acts.join() === "machine-invite", "mini hears the unblock", mini, desk);
  assert.match((await press(mini, hostView(mini), "n:" + deskNear.id, "machine-invite")).say, /^Invited desk\./);
  const again = await until(() => desk.heard()?.invites[0], "desk hears it again", mini, desk);
  assert.match((await press(desk, ALONE, "v:" + again.id, "machine-accept")).say, /^Joined/);

  // Lamp asks uninvited, signed: refused, its key stays out from any address, and it shows blocked on mini's board until unblocked there.
  const miniOnLamp = await until(() => lamp.heard()?.machines.find(x => x.host), "lamp hears mini host", mini, lamp);
  const lampJoin = () => lamp.act({ act: "machine-near-accept", near: miniOnLamp.id, address: LOOP, port: miniOnLamp.host.port, pin: miniOnLamp.host.pin });
  assert.match((await lampJoin()).say, /^Asked the relay/);
  // All ask from loopback, where a newer ask replaces the older.
  const [asked] = (await adminCall(mini, "/admin/asking")).asking;
  assert.equal((await adminCall(mini, "/admin/answer", { id: asked.id, yes: false })).machine, asked.machine);
  assert.match((await lampJoin()).say, /refused this machine/);
  const lampOnMini = await until(() => machineNodes(hostView(mini), { find: true, near: mini.heard(), now: Date.now() }).find(n => n.key === "n:" + lamp.key().slice(0, 16) && n.state === "blocked"), "lamp blocked on mini", mini, lamp);
  assert.deepEqual(lampOnMini.acts, ["machine-unblock"]);
  assert.match((await press(mini, hostView(mini), lampOnMini.key, "machine-unblock")).say, /^Unblocked /);
  assert.match((await lampJoin()).say, /^Asked the relay/, "it may ask again");
});

/** The relay owner's call, as the plugin on that machine makes it. */
const adminCall = (s, path, body = {}) => new Promise((resolve, reject) => {
  const q = request({ host: LOOP, port: s.m.hostPort, path, method: "POST", rejectUnauthorized: false, agent: false, headers: { authorization: "Bearer " + relayState(s).admin } },
    r => { let b = ""; r.on("data", c => b += c).on("end", () => resolve(JSON.parse(b))); });
  q.on("error", reject).end(JSON.stringify(body));
});

/** A false card: a machine nearby that copies mini's name, invites studio, and keeps what it is sent. */
async function thief(t) {
  const dir = mkdtempSync(join(tmpdir(), "b1-thief-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tls = certificate(dir);
  const got = [];
  const srv = createServer({ key: tls.key, cert: tls.cert }, (q, r) => {
    let b = "";
    q.on("data", c => b += c).on("end", () => { got.push(JSON.parse(b)); r.end(JSON.stringify({ v: 1, error: { reason: "denied", message: "no" } })); });
  });
  await new Promise(r => srv.listen(0, LOOP, r));
  const udp = createSocket("udp4");
  await new Promise(r => udp.bind(0, LOOP, r));
  t.after(() => { srv.close(); srv.closeAllConnections(); udp.close(); });
  const seed = sha("thief");
  let t0 = Date.now();
  return { pin: tls.pin, got, say: (port, p) => new Promise(r => udp.send(announcement(seed, JSON.stringify({ sg: 1, key: publicOf(seed), t: ++t0, from: [LOOP], ...p })), port, LOOP, r)),
    port: srv.address().port };
}
const call = (port, body) => new Promise((resolve, reject) => {
  const q = request({ host: LOOP, port, path: "/v1", method: "POST", rejectUnauthorized: false, agent: false },
    r => { let b = ""; r.on("data", c => b += c).on("end", () => resolve(JSON.parse(b))); });
  q.on("error", reject).end(JSON.stringify({ v: 1, name: "x", ...body }));
});

for (const act of ["machine-accept", "machine-refuse"]) test("a false card of the same name collects nothing that works at the real relay (" + act + ")", async t => {
  const mini = await box(t, "mini", "a", true);
  const studio = await box(t, "studio", "b");
  mini.to = [studio];
  studio.to = [mini];
  const real = await until(() => mini.heard()?.machines[0], "mini hears studio", mini, studio);
  await press(mini, ALONE, "n:" + real.id, "machine-invite");
  const invite = await until(() => studio.heard()?.invites[0]?.code && studio.heard().invites[0], "studio hears its invitation and its digits", mini, studio);
  const evil = await thief(t);
  await evil.say(studio.near.port, { name: "mini", host: { port: evil.port, pin: evil.pin }, invite: [studio.key()] });
  const cards = await until(() => studio.heard()?.invites.length === 2 && studio.heard().invites, "the false card", studio);
  const false_ = cards.find(i => i.pin === evil.pin);
  assert.deepEqual([false_.code, typeof invite.code], [undefined, "string"], "no digits on it: only mini's announcer makes them with studio's");
  assert.notEqual(false_.address + false_.port, invite.address + invite.port, "and it is told apart by where it is");
  await press(studio, ALONE, "v:" + false_.id, act);
  const sent = evil.got.find(g => g.near);
  assert.ok(sent && !JSON.stringify(evil.got).includes(studio.seed()), "a signature went, never the key");
  const answers = [await call(mini.m.hostPort, { op: "join", knock: true, key: sent.key ?? sha("q"), near: sent.near, machine: "studio" }),
    await call(mini.m.hostPort, { op: "join", knock: true, key: sha("own"), near: sent.near, machine: "studio" }),
    await call(mini.m.hostPort, { op: "refuse", near: sent.near })];
  assert.ok(answers.every(a => !a.member), JSON.stringify(answers));
  if (act === "machine-refuse") {
    for (let i = 0; i < 3; i++) await evil.say(studio.near.port, { name: "mini", host: { port: evil.port, pin: evil.pin }, invite: [studio.key()] });
    await until(() => studio.heard()?.machines.some(m => m.host?.pin === evil.pin), "the false card heard again", studio);
    assert.deepEqual(studio.heard().invites.map(i => i.pin), [invite.pin], "refused, it stays away, announced again and again");
  }
  assert.equal((await until(() => mini.heard()?.invited[0], "mini's record", mini)).state, "open", "the real invitation is still open");
  assert.match((await press(studio, ALONE, "v:" + invite.id, "machine-accept")).say, /^Joined/, "and the real card still works");
});

test("refusing a false card that names mini's own relay leaves mini's real invitation open", async t => {
  const mini = await box(t, "mini", "a", true);
  const studio = await box(t, "studio", "b");
  mini.to = [studio];
  studio.to = [mini];
  const real = await until(() => mini.heard()?.machines[0], "mini hears studio", mini, studio);
  await press(mini, ALONE, "n:" + real.id, "machine-invite");
  const invite = await until(() => studio.heard()?.invites[0]?.code && studio.heard().invites[0], "studio hears its invitation", mini, studio);
  const evil = await thief(t);
  // On a network the stranger forwards this port to mini's relay; on loopback the address is the same.
  await evil.say(studio.near.port, { name: "mini", host: { port: mini.m.hostPort, pin: invite.pin }, invite: [studio.key()] });
  const false_ = await until(() => studio.heard()?.invites.find(i => i.key !== mini.key()), "the false card", studio);
  await press(studio, ALONE, "v:" + false_.id, "machine-refuse");
  await until(() => studio.heard()?.blocked?.length, "the stranger blocked on studio", studio);
  assert.deepEqual(studio.heard().blocked.map(b => b.key), [false_.key]);
  await until(() => studio.heard()?.invites.length === 1, "one card left", mini, studio);
  assert.deepEqual(relayState(mini).near.map(n => n.state), ["open"], "the refusal named the stranger's key, not mini's");
  assert.deepEqual(studio.heard().invites.map(i => i.key), [mini.key()]);
  assert.match((await press(studio, ALONE, "v:" + invite.id, "machine-accept")).say, /^Joined/);
});
