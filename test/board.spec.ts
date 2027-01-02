import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, linkSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { HostAgent } from "../src/board/host.ts";
import { claudeRows } from "../src/board/claude.ts";
import { openBoard } from "../src/board/board.ts";
import { Joiner } from "../src/board/join.ts";
import { LiveFiles } from "../src/board/live.ts";
import { machineRequest, NO_FINDER, NONE_TELLS, reporter, routeOf } from "../src/board/machines.ts";
import type { LiveMachines, LiveTalk } from "../src/live/format.ts";
import { takeRequest } from "../src/live/requests.ts";
import { file, folder, started, uuid } from "./board-fixture.ts";

test("a live file is shown only when it is private, single, named for itself and from a running server", async t => {
  const { dir, live, put } = folder(t);
  put(uuid(1) + ".json", { ...file(1), extra: { terminal: "t-1" } });
  put(uuid(2) + ".json", file(2), 0o644);
  linkSync(put(uuid(3) + ".json", file(3)), join(dir, "hard"));
  symlinkSync(put(join("..", "outside.json"), file(4)), join(live, uuid(4) + ".json"));
  put(uuid(5) + ".json", file(6));
  put(uuid(7) + ".json", file(7, { at: Date.now() + 3_600_000 }));
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  put(uuid(8) + ".json", file(8, { pid: dead }));
  put(uuid(9) + ".json", file(9, { started: started - 3_600_000 }));
  put(uuid(10) + ".json", "x".repeat(300_000));
  put(uuid(11) + ".json", file(11, { session: { id: uuid(111), name: "a\u001b[2Jb\nc", cwd: "/w" } }));
  const files = new LiveFiles(live, () => {});
  t.after(() => files.close());
  await files.scan();
  assert.deepEqual([...files.files.keys()].sort(), [uuid(1), uuid(11)]);
  assert.equal("extra" in files.files.get(uuid(1))!, false);
  assert.equal(files.files.get(uuid(11))!.session.name, "a [2Jb c");
});

test("a live folder anyone else can enter is not read", async t => {
  const { live, put } = folder(t);
  put(uuid(1) + ".json", file(1));
  chmodSync(live, 0o755);
  const files = new LiveFiles(live, () => {});
  await files.scan();
  assert.equal(files.files.size, 0);
});

const hosted = (over: Partial<HostAgent>): HostAgent => ({ id: "t0", project: "proj", title: null, agent: "claude", state: "working", since: 1, sessionId: null, opens: true, ...over });
const say = (id: string, at: number, to: LiveTalk["to"], text = "hello"): LiveTalk => ({ id, at, kind: "message", to, text });

test("a session joins the host's terminal only on a session id both sides have once, and only then opens", () => {
  const a = file(1), b = file(2), c = file(3, { session: { ...file(2).session } });
  const j = new Joiner();
  const board = j.build({
    live: [a, b, c],
    agents: [hosted({ id: "t1", sessionId: a.session.id, state: "waiting" }), hosted({ id: "t2", sessionId: b.session.id })],
    claude: [],
  });
  const p = Object.fromEntries(board.parties.map(x => [x.key, x]));
  assert.equal(p["i:" + a.instance]!.opens, true);
  assert.equal(p["i:" + a.instance]!.state, "waiting");
  assert.equal(p["i:" + b.instance]!.opens, false);
  assert.equal(p["t:t2"]!.opens, true);
  assert.equal(p["t:t1"], undefined);
  assert.equal(j.places.get("i:" + a.instance)!.id, "t1");
});

test("a receiver is tied by address or a unique name, once, and the same words to several become one row", () => {
  const a = file(1), b = file(2), c = file(3, { session: { ...file(3).session, name: "twin" } }), d = file(4, { session: { ...file(4).session, name: "twin" } });
  a.talk = [
    say("m1", 1000, { kind: "address", address: b.session.address! }),
    say("m2", 2000, { kind: "name", name: "twin" }),
    say("m3", 9000, { kind: "name", name: "s9" }, "later"),
  ];
  const j = new Joiner();
  const first = j.build({ live: [a, b, c, d], agents: [], claude: [] });
  assert.deepEqual(first.talk.map(r => [r.id, r.to]), [
    [a.instance + "/m3", [{ name: "s9" }]],
    [a.instance + "/m1", [{ key: "i:" + b.instance, name: "s2" }, { name: "twin" }]],
  ]);
  const renamed = { ...b, session: { ...b.session, name: "renamed" } };
  const second = j.build({ live: [a, renamed, c, d, file(9)], agents: [], claude: [] });
  assert.deepEqual(second.talk.map(r => r.to), first.talk.map(r => r.to));
});

test("a message sent before a new session got the address is tied to the resumed one that had it", () => {
  const old = file(2).session.address!, now = Date.now();
  const resumed = file(3, { session: { ...file(3).session, was: [old] } }), later = file(2, { started: now });
  const a = file(1, { talk: [say("m1", now - 1, { kind: "address", address: old }, "before"), say("m2", now + 1, { kind: "address", address: old }, "after")] });
  const to = (...live: ReturnType<typeof file>[]) => new Joiner().build({ live, agents: [], claude: [] }).talk.map(r => r.to[0]!.name);
  assert.deepEqual(to(a, resumed, later), ["s2", "s3"]);
  assert.deepEqual(to(a, later), ["s2", "s2"]);
});

test("on a board left open, a line follows the resumed session when a new one takes its old address and key", () => {
  const old = file(2), now = Date.now();
  const a = file(1, { talk: [say("m1", now - 1, { kind: "address", address: old.session.address! }, "before")] });
  const j = new Joiner();
  const to = (...live: ReturnType<typeof file>[]) => j.build({ live, agents: [], claude: [] }).talk[0]!.to[0]!.key;
  assert.equal(to(a, old), "i:" + old.instance);
  const resumed = file(3, { started: now, session: { ...file(3).session, was: [old.session.address!] } }), later = file(2, { started: now });
  assert.equal(to(a, resumed, later), "i:" + resumed.instance);
  assert.equal(to(a, resumed, later), "i:" + resumed.instance);
});

test("a board stays under Orca's 1 MiB answer however much the files hold", () => {
  const files = Array.from({ length: 256 }, (_, n) => file(n, {
    talk: Array.from({ length: 200 }, (_, i) => say("m" + i, i, { kind: "name", name: "x".repeat(200) }, "y".repeat(200))),
    agents: Array.from({ length: 50 }, (_, i) => ({ instance: n + "-" + i, agent: "codex", state: "waiting" as const, since: 1, ask: { kind: "question" as const, since: 1, by: "person" as const, text: "z".repeat(200) } })),
  }));
  const board = new Joiner().build({ live: files, agents: [], claude: [] });
  assert.ok(JSON.stringify(board).length < 1_000_000);
});

test("Claude's own list keeps every running session, says nothing of when, and leaves out jobs with no process", () => {
  const row = (n: number, over: Record<string, unknown>) => ({ kind: "interactive", pid: 100 + n, cwd: "/w/p" + n, startedAt: 1, sessionId: uuid(n), name: "c" + n, ...over });
  const rows = claudeRows([
    row(1, { status: "waiting", waitingFor: "permission prompt" }), row(2, { status: "shell" }), row(3, { status: "something new" }),
    row(4, { status: "busy" }), { id: "j1", kind: "background", cwd: "/w", startedAt: 1, sessionId: uuid(5), name: "old", state: "blocked" },
  ]);
  assert.deepEqual(rows.map(r => [r.name, r.state, r.waits]), [["c1", "waiting", "request"], ["c2", "working", undefined], ["c3", "quiet", undefined], ["c4", "working", undefined]], "its permission names no call, which may be one from before");
  const board = new Joiner().build({ live: [], agents: [], claude: rows });
  assert.equal(board.parties.some(p => "since" in p), false);
  assert.equal(board.parties.find(p => p.name === "c1")!.waits, "request");
});

test("a Claude session takes its state from Claude's own list, not the terminal's, and keeps no time the shown state did not give", () => {
  const a = file(1);
  const claude = [
    { sessionId: a.session.id, name: "s1", cwd: "/work/p1", state: "working" as const },
    { sessionId: uuid(202), name: "c2", cwd: "/work/p2", state: "quiet" as const },
  ];
  const board = new Joiner().build({
    live: [a],
    agents: [hosted({ id: "t1", sessionId: a.session.id, state: "waiting", since: 5 }), hosted({ id: "t2", sessionId: uuid(202), state: "working", since: 6 }), hosted({ id: "t3", agent: "codex", state: "waiting", since: 7 })],
    claude,
  });
  const p = Object.fromEntries(board.parties.map(x => [x.key, x]));
  assert.equal(p["i:" + a.instance]!.state, "working");
  assert.equal("since" in p["i:" + a.instance]!, false);
  assert.equal(p["t:t2"]!.state, "quiet");
  assert.equal("since" in p["t:t2"]!, false);
  assert.deepEqual([p["t:t3"]!.state, p["t:t3"]!.since], ["waiting", 7]);
});

test("since when comes from what the session told of itself, while Claude's list still says the same, and its folder is read from home", () => {
  const a = file(1, { session: { ...file(1).session, cwd: join(homedir(), "work/p1"), activity: { status: "busy", at: 40 } } });
  const row = { sessionId: a.session.id, name: "s1", cwd: a.session.cwd };
  const build = (state: "working" | "quiet") => new Joiner().build({ live: [a], agents: [], claude: [{ ...row, state }], listedAt: 50 }).parties[0]!;
  assert.deepEqual([build("working").since, build("working").folder], [40, "~/work/p1"]);
  assert.equal(build("quiet").since, undefined);
});

test("what a session waits for reaches the board in its own kind, and one that waits for something unknown, or no more, only says its state", async t => {
  const { dir, put } = folder(t);
  const cases = [["permission prompt", "permission"], ["sandbox request", "request"], ["input needed", "question"], ["goal proposal", "dialog"], ["something new", undefined], [7, undefined], [undefined, undefined]] as const;
  cases.forEach(([waitingFor], i) => { const f = file(i + 1); put(f.instance + ".json", { ...f, session: { ...f.session, activity: { status: "waiting", at: started, ...(waitingFor !== undefined && { waitingFor }) } } }); });
  const last = file(9);
  put(last.instance + ".json", { ...last, session: { ...last.session, activity: { status: "busy", at: started, waitingFor: "permission prompt" } } });
  const live = new LiveFiles(join(dir, "live"), () => {});
  await live.scan();
  const { parties } = new Joiner().build({ live: [...live.files.values()], agents: [], claude: [] });
  const of = (n: number) => { const p = parties.find(x => x.key === "i:" + file(n).instance)!; return [p.state, p.waits]; };
  cases.forEach(([, waits], i) => assert.deepEqual(of(i + 1), ["waiting", waits]));
  assert.deepEqual(of(9), ["working", undefined]);
});

test("parties with the same name are told apart", () => {
  const board = new Joiner().build({ live: [], agents: [hosted({ id: "t1", project: "alpha" }), hosted({ id: "t2", project: "beta" }), hosted({ id: "t3", project: "beta" })], claude: [] });
  const names = board.parties.map(x => x.name);
  assert.equal(new Set(names).size, 3);
  assert.ok(names.some(n => n.includes("alpha")));
});

test("the first board waits for Claude's own list, so the page does not grow in front of the person", async t => {
  const { dir } = folder(t);
  const door = openBoard({ agents: async () => [], open: async () => false }, {
    changed() {}, home: dir,
    claude: () => new Promise(r => setTimeout(() => r([{ sessionId: uuid(1), name: "c1", cwd: "/work/p1", state: "quiet" }]), 50)),
  });
  t.after(() => door.close());
  assert.deepEqual((await door.board()).parties.map(p => p.key), ["s:" + uuid(1)]);
});

const machinesOf = (over: Partial<LiveMachines>): LiveMachines => ({ at: Date.now(), list: [], found: [], asking: [], ...over });

test("a relay found near this machine can be joined, and once joined its machines are listed with what they share", async t => {
  const { dir, put } = folder(t);
  const a = file(1, { started: started - 1000, takes: true }), b = file(2, { takes: true });
  put(a.instance + ".json", { ...a, machines: machinesOf({ found: [{ name: "relay-box", address: "box.example.ts.net", mine: true }, { name: "guest-box", address: "guest.example.ts.net", owner: "guest@example.com" }] }) });
  put(b.instance + ".json", { ...b, machines: machinesOf({ found: [{ name: "ignored", address: "x.example.ts.net" }] }) });
  const live = new LiveFiles(join(dir, "live"), () => {});
  await live.scan();
  const j = new Joiner();
  const files = [...live.files.values()];
  assert.equal(reporter(files)!.instance, b.instance);
  let board = j.build({ live: files, agents: [], claude: [], open: a.session.id });
  assert.deepEqual(board.machines!.map(m => [m.key, m.state, m.acts]), [["m:here", "alone", ["machine-paste", "machine-invite", "machine-rename"]], ["f:relay-box", "found", ["machine-join"]], ["f:guest-box", "found", []]]);
  assert.equal(j.machineOwner, a.instance);
  assert.deepEqual(machineRequest(board.machines, { act: "machine-join", on: "f:relay-box" }), { found: "relay-box" });

  put(a.instance + ".json", { ...a, machines: machinesOf({
    here: { name: "laptop", relay: "box.example.ts.net:47621", state: "connected" },
    list: [{ name: "relay-box", online: true, sessions: ["build", "review"] }],
    found: [{ name: "relay-box", address: "box.example.ts.net" }],
    asking: [{ id: uuid(7), machine: "mbp-office", from: "100.64.0.7", at: Date.now(), tailnet: { name: "guest-box", owner: "guest@example.com" } }],
  }) });
  await live.scan();
  board = j.build({ live: [...live.files.values()], agents: [], claude: [], open: a.session.id });
  assert.deepEqual(board.machines!.map(m => [m.key, m.state, m.sessions]), [["m:here", "online", []], ["m:relay-box", "online", ["build", "review"]], ["q:" + uuid(7), "asking", []]]);
  assert.deepEqual(board.machines![2]!.from, { address: "100.64.0.7", tailnet: "guest-box", owner: "guest@example.com" }, "who asks is told by where it came from, not only by the name it chose");
  assert.equal(machineRequest(board.machines, { act: "machine-join", on: "f:relay-box" }), undefined);
});

test("a machine's route is read from its address: Tailscale's range and names, or a private LAN; a tunnel or anything else says none", () => {
  const cases = [["box.example.ts.net:47621", "tailscale"], ["box.example.ts.net.", "tailscale"], ["100.101.7.3:47621", "tailscale"], ["[fd7a:115c:a1e0::3]:47621", "tailscale"],
    ["192.168.1.20:47621", "lan"], ["10.0.0.5", "lan"], ["127.0.0.1:47621", undefined], ["8.8.8.8:47621", undefined], ["printer.local:47621", undefined]];
  assert.deepEqual(cases.map(([a]) => routeOf(a!)), cases.map(([, r]) => r));
  const nodes = new Joiner().build({ agents: [], claude: [], open: uuid(101), live: [file(1, { takes: true, machines: machinesOf({
    here: { name: "laptop", relay: "192.168.1.20:47621", state: "connected" }, list: [{ name: "desk", online: true, sessions: [] }],
    asking: [{ id: uuid(7), machine: "mbp", from: "100.64.0.7", at: 1 }] }) })] }).machines!;
  assert.deepEqual(nodes.map(n => [n.key, n.route]), [["m:here", "lan"], ["m:desk", undefined], ["q:" + uuid(7), "tailscale"]]);
});

test("a machine act is taken only for a node the board listed and an act that node offers", () => {
  const a = file(1, { machines: machinesOf({ asking: [{ id: uuid(9), machine: "stranger", from: "192.168.1.9", at: Date.now() }], hosts: true, here: { name: "laptop", relay: "r:47621", state: "connected" }, list: [{ name: "desk", online: true, sessions: [] }] }) });
  const { machines } = new Joiner().build({ live: [a], agents: [], claude: [], open: a.session.id });
  assert.deepEqual(machineRequest(machines, { act: "machine-refuse", on: "q:" + uuid(9) }), { ask: uuid(9) });
  assert.deepEqual(machineRequest(machines, { act: "machine-line", on: "m:here" }), {});
  for (const input of [
    { act: "machine-accept", on: "q:" + uuid(8) },
    { act: "machine-join", on: "f:elsewhere" },
    { act: "machine-join", on: "q:" + uuid(9) },
    { act: "machine-paste", on: "m:here", text: "/shipgang join r 1 p=" },
    { act: "run", on: "m:here" },
  ]) assert.equal(machineRequest(machines, input), undefined, JSON.stringify(input));
  assert.equal(new Joiner().build({ live: [a], agents: [], claude: [] }).machines, undefined);
  const removed = file(2, { machines: machinesOf({ here: { name: "laptop", relay: "r:47621", state: "removed" } }) });
  assert.deepEqual(new Joiner().build({ live: [removed], agents: [], claude: [], open: removed.session.id }).machines![0]!.acts, ["machine-leave", "machine-paste"],
    "a removed machine takes a new invite where it is");
});

test("the host's card, the code both screens show and Remove come through the live file; the card's acts take only their own values", async t => {
  const { dir, put } = folder(t);
  const card: NonNullable<LiveMachines["invite"]> = { kind: "one", state: "open", until: Date.now() + 600_000, ask: true, joined: [], addresses: [{ address: "192.168.1.5", route: "lan" }] };
  const a = file(1, { takes: true });
  put(a.instance + ".json", { ...a, machines: machinesOf({ hosts: true, here: { name: "studio", relay: "192.168.1.5:47621", state: "connected" }, invite: card,
    list: [{ name: "laptop", online: true, sessions: [] }], asking: [{ id: uuid(9), machine: "guest", from: "192.168.1.9", at: Date.now(), code: "482 913", invite: true }] }) });
  const live = new LiveFiles(join(dir, "live"), () => {});
  await live.scan();
  const { machines } = new Joiner().build({ live: [...live.files.values()], agents: [], claude: [], open: a.session.id });
  const node = (key: string) => machines!.find(m => m.key === key)!;
  assert.deepEqual([node("m:here").acts, node("m:here").card], [["machine-leave", "machine-line", "machine-invite", "machine-ask", "machine-invite-end", "machine-rename"], card]);
  assert.deepEqual([node("m:laptop").acts, node("q:" + uuid(9)).code, node("q:" + uuid(9)).invite], [["machine-remove"], "482 913", true]);
  assert.deepEqual(machineRequest(machines, { act: "machine-invite", on: "m:here", kind: "several" }), { kind: "several" });
  assert.deepEqual(machineRequest(machines, { act: "machine-ask", on: "m:here", ask: false }), { ask: false });
  assert.deepEqual(machineRequest(machines, { act: "machine-remove", on: "m:laptop" }), { machine: "laptop" });
  for (const input of [{ act: "machine-invite", on: "m:here", kind: "all" }, { act: "machine-ask", on: "m:here", ask: "yes" }, { act: "machine-remove", on: "m:here" }]) {
    assert.equal(machineRequest(machines, input), undefined, JSON.stringify(input));
  }
});

test("while a page is open the door names the one session that asks for machines, and only one that takes requests", async t => {
  const { dir, put } = folder(t);
  const a = file(1, { takes: true, started: started - 1000 }), b = file(2);
  put(a.instance + ".json", a);
  put(b.instance + ".json", b);
  const door = openBoard({ agents: async () => [], open: async () => false }, { changed() {}, home: dir, claude: async () => [] });
  t.after(() => door.close());
  await door.board();
  const open = JSON.parse(readFileSync(join(dir, "board.open"), "utf8"));
  assert.equal(open.session, a.session.id);
  assert.ok(open.until > Date.now());
  assert.deepEqual(open.sessions, [a, b].map(f => ({ id: f.session.id, name: f.session.name })), "one that takes no requests is shared all the same");
  assert.equal(statSync(join(dir, "board.open")).mode & 0o777, 0o600);
});

test("a machine act goes to the session that reports machines, and only for a node and act the board listed", async t => {
  const { dir, live, put } = folder(t);
  const a = file(1, { takes: true, machines: machinesOf({ found: [{ name: "relay-box", address: "box.example.ts.net", mine: true }] }) });
  put(a.instance + ".json", a);
  const door = openBoard({ agents: async () => [], open: async () => false }, { changed() {}, home: dir, claude: async () => [] });
  t.after(() => door.close());
  assert.deepEqual((await door.board()).machines!.map(m => m.key), ["m:here", "f:relay-box"]);
  const [p] = door.act({ act: "machine-join", on: "f:relay-box" }).placed as { key: string; id: string }[];
  const taken = takeRequest(live, a.instance);
  assert.ok(taken && "request" in taken);
  assert.deepEqual({ ...taken.request, at: 0 }, { v: 1, id: p!.id, at: 0, act: "machine-join", found: "relay-box" });
  assert.throws(() => door.act({ act: "machine-join", on: "f:elsewhere" }), /does not offer/);
  assert.throws(() => door.act({ act: "machine-accept", on: "f:relay-box" }), /does not offer/);
  assert.throws(() => door.act({ act: "machine-paste", on: "m:here", text: "/shipgang join " + "x".repeat(1200) }), /does not offer/);
});

test("each app is one node under no project, wired to every session it may ask; only a paired wire of a session that takes requests can be cut", async t => {
  const { dir, live, put } = folder(t);
  const a = file(1, { takes: true, apps: [{ name: "dashboard", alias: "review", state: "paired", connected: true, asked: 5 }, { name: "notes", alias: "review", state: "asking", asked: 7, id: uuid(9) }] });
  const b = file(2, { apps: [{ name: "dashboard", alias: "lead", state: "paired" }] });
  put(a.instance + ".json", a);
  put(b.instance + ".json", b);
  const door = openBoard({ agents: async () => [], open: async () => false }, { changed() {}, home: dir, claude: async () => [] });
  t.after(() => door.close());
  const board = await door.board();
  const [ia, ib] = ["i:" + a.instance, "i:" + b.instance];
  assert.deepEqual(board.apps, [
    { key: "p:dashboard", name: "dashboard", wires: [
      { to: ia, alias: "review", state: "paired", connected: true, asked: 5, acts: ["unshare"] },
      { to: ib, alias: "lead", state: "paired", connected: false, acts: [] }] },
    { key: "p:notes", name: "notes", wires: [{ to: ia, alias: "review", state: "asking", connected: false, asked: 7, acts: [] }] },
  ]);
  assert.ok(board.parties.every(p => !p.key.startsWith("p:")));
  assert.deepEqual(board.asks, [{ key: ia, kind: "pairing", id: uuid(9), app: "notes", since: 7, text: "notes asks to pair with @review" }]);
  const [p] = door.act({ act: "unshare", on: ia, app: "dashboard" }).placed as { key: string; id: string }[];
  const taken = takeRequest(live, a.instance);
  assert.ok(taken && "request" in taken);
  assert.deepEqual({ ...taken.request, at: 0 }, { v: 1, id: p!.id, at: 0, act: "unshare", app: "dashboard" });
  assert.throws(() => door.act({ act: "unshare", on: ia, app: "notes" }), /not paired/);
  assert.throws(() => door.act({ act: "unshare", on: ib, app: "dashboard" }), /takes no requests/);
});

test("a contact is a node only as a session reported it, with its supplier, and talk to it ties to that node", () => {
  const f = file(1, {
    contacts: [{ id: "team:lead", name: "Lead", at: 10, asks: 9 }],
    talk: [say(uuid(900), 10, { kind: "contact", id: "team:lead" }, "ready?"), say(uuid(901), 11, { kind: "contact", id: "team:other" }, "and you?")],
  });
  const g = file(2, { contacts: [{ id: "team:lead", name: "Lead", at: 12 }] });
  const board = new Joiner().build({ agents: [], claude: [], live: [f, g] });
  assert.deepEqual(board.contacts, [{ key: "c:team:lead", name: "Lead", supplier: "team", sessions: ["i:" + f.instance, "i:" + g.instance], at: 12, asks: 9 }]);
  assert.deepEqual(board.talk.map(r => r.to), [[{ name: "contact" }], [{ key: "c:team:lead", name: "Lead" }]]);
});

test("what a contact said stays under its name once it is no longer listed, and one whose name two sessions have is in no machine", () => {
  const from = { kind: "contact" as const, id: "relay:app@studio", name: "app@studio" };
  const machines = { at: 1, here: { name: "mini", relay: "127.0.0.1:1", state: "connected" as const }, list: [{ name: "studio", online: true, sessions: ["app~ab12", "app~cd34"] }], found: [], asking: [] };
  const f = file(1, { machines, talk: [{ id: uuid(900), at: 10, kind: "heard", from, text: "ready?" }] });
  const build = (live: typeof f) => new Joiner().build({ agents: [], claude: [], live: [live], open: f.session.id });
  assert.deepEqual(build(f).talk.map(r => [r.from, r.to, r.text]), [["name:app@studio", [{ key: "i:" + f.instance, name: "s1" }], "ready?"]]);
  const listed = build({ ...f, contacts: [{ id: from.id, name: from.name, at: 10 }] });
  assert.equal(listed.talk[0]!.from, "c:" + from.id);
  assert.equal(listed.contacts![0]!.in, undefined);
});

test("the live folder's watcher wakes the board for a live file, not for a session's own ping or request", async t => {
  const { live, put } = folder(t);
  let changes = 0;
  const files = new LiveFiles(live, () => { changes++; });
  t.after(() => files.close());
  await files.scan();
  put(uuid(1) + ".ping", "");
  put(uuid(1) + ".req", "{}");
  await new Promise(r => setTimeout(r, 300));
  assert.equal(changes, 0);
  put(uuid(1) + ".json", file(1));
  await new Promise(r => setTimeout(r, 300));
  assert.ok(changes > 0);
});

test("a change asks Claude's list again within seconds, and a failed ask keeps the last rows", async t => {
  const { dir, put } = folder(t);
  let calls = 0;
  const row = { sessionId: uuid(300), name: "c1", cwd: "/work/p1", state: "quiet" as const };
  const door = openBoard({ agents: async () => [], open: async () => false }, {
    changed() {}, home: dir, claudeSoonMs: 50, claude: async () => { if (++calls > 1) throw new Error("claude did not answer"); return [row]; },
  });
  t.after(() => door.close());
  assert.ok((await door.board()).parties.some(p => p.key === "s:" + uuid(300)));
  put(uuid(1) + ".json", file(1));
  // The watcher waits 400 ms for a burst of writes to settle; under load macOS can miss one written just as it starts.
  for (let i = 1; i < 200 && calls < 2; i++) {
    await new Promise(r => setTimeout(r, 50));
    if (i % 40 === 0) put(uuid(1) + ".json", file(1));
  }
  assert.equal(calls, 2);
  assert.ok((await door.board()).parties.some(p => p.key === "s:" + uuid(300)));
});

test("with Claude sessions open and none that tells the board anything, the machines area says to restart one", async t => {
  const { dir, put } = folder(t);
  const row = { sessionId: uuid(101), name: "old", cwd: "/work/p1", state: "quiet" as const };
  const here = async (...claude: (typeof row)[]) => {
    const door = openBoard({ agents: async () => [], open: async () => false }, { changed() {}, home: dir, claude: async () => claude });
    const m = (await door.board()).machines![0]!;
    door.close();
    return [m.note, m.find?.note];
  };
  assert.deepEqual(await here(), [undefined, NO_FINDER]);
  assert.deepEqual(await here(row), [NONE_TELLS, undefined]);
  put(uuid(1) + ".json", file(1));
  assert.deepEqual(await here(row), [undefined, undefined]);
});

test("with two pages open, each board says the other's latest seen", async t => {
  const { dir } = folder(t);
  const host = { agents: async () => [], open: async () => false };
  const a = openBoard(host, { changed() {}, home: dir, claude: async () => [] });
  const b = openBoard(host, { changed() {}, home: dir, claude: async () => [] });
  t.after(() => { a.close(); b.close(); });
  await b.board();
  a.seen(4321);
  assert.equal((await b.board()).seen, 4321);
});

test("alone, this machine keeps its name and says who removed it or said no; its name changes from the board, and once joined what its sessions share", async t => {
  const { dir, live, put } = folder(t);
  const shares = { rows: [{ id: "local-0", name: "build", on: true }], fresh: true };
  const a = file(1, { takes: true, machines: machinesOf({ name: "studio", note: { what: "removed", relay: "192.168.1.5:47621", host: "mini" } }) });
  put(a.instance + ".json", a);
  const door = openBoard({ agents: async () => [], open: async () => false }, { changed() {}, home: dir, claude: async () => [] });
  t.after(() => door.close());
  let here = (await door.board()).machines![0]!;
  assert.deepEqual([here.name, here.state, here.note], ["studio", "alone", "mini removed this machine."]);
  assert.deepEqual(here.acts, ["machine-paste", "machine-invite", "machine-find", "machine-rename"]);
  door.act({ act: "machine-rename", on: "m:here", text: " studio-2 " });
  const renamed = takeRequest(live, a.instance);
  assert.ok(renamed && "request" in renamed);
  assert.deepEqual([renamed.request.act, (renamed.request as { text?: string }).text], ["machine-rename", "studio-2"]);

  const second = folder(t);
  second.put(a.instance + ".json", { ...a, machines: machinesOf({ name: "studio", note: { what: "refused", relay: "192.168.1.5:47621" }, shares,
    here: { name: "studio", relay: "192.168.1.5:47621", state: "connected" } }) });
  const door2 = openBoard({ agents: async () => [], open: async () => false }, { changed() {}, home: second.dir, claude: async () => [] });
  t.after(() => door2.close());
  here = (await door2.board()).machines![0]!;
  assert.equal(here.note, "192.168.1.5:47621 said no.");
  assert.deepEqual(here.shares, shares);
  assert.ok(here.acts.includes("machine-rename"));
  const [p] = door2.act({ act: "machine-share", on: "m:here", session: "local-0", share: false }).placed as { id: string }[];
  const taken = takeRequest(second.live, a.instance);
  assert.ok(taken && "request" in taken);
  assert.deepEqual({ ...taken.request, at: 0 }, { v: 1, id: p!.id, at: 0, act: "machine-share", session: "local-0", share: false });
  for (const input of [{ act: "machine-share", on: "m:here", session: "local-9", share: false }, { act: "machine-share", on: "m:here", session: "new", share: "no" },
    { act: "machine-rename", on: "m:here", text: " " }]) assert.throws(() => door2.act(input), /does not offer/, JSON.stringify(input));
});
