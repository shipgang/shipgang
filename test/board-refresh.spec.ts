import assert from "node:assert/strict";
import { test } from "node:test";
import { openBoard } from "../src/board/board.ts";
import { claudeRows } from "../src/board/claude.ts";
import { Joiner } from "../src/board/join.ts";
import type { LiveFile, LiveMachines } from "../src/live/format.ts";
import { Live } from "../src/mcp/live.ts";
import { Fleet } from "../src/mcp/fleet.ts";
import { file, folder, uuid } from "./board-fixture.ts";

test("Shares survives a change of reporter, but an old report cannot undo a remove or leave", t => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  const j = new Joiner();
  const report: LiveMachines = {
    at: now - 90_000, here: { name: "mini", relay: "studio", state: "connected" },
    list: [{ name: "studio", online: true, sessions: [] }], asking: [], found: [],
    shares: { rows: [{ id: "s", name: "shop", on: true }], fresh: true },
  };
  const a = file(1, { takes: true, machines: report });
  const b = file(2, { takes: true });
  const build = (chosen: LiveFile, ...others: LiveFile[]) => j.build({
    live: [chosen, ...others], agents: [], claude: [], find: true, open: chosen.session.id,
  }).machines!;
  const first = build(a);
  // What is known stays, also what was offered; the board is told that nobody takes it now.
  const kept = first.map((m, i) => (i ? m : { ...m, waits: true }));
  assert.deepEqual(build(b, a), kept);
  t.mock.timers.tick(5000);
  assert.deepEqual(build(b), kept, "the last session closed before its successor reported");
  assert.equal(j.machineOwner, undefined, "no act goes to a session that hasn't reported");
  b.machines = { ...report, at: now, list: [] };
  assert.equal(build(b).length, 1);
  assert.equal(j.machineOwner, b.instance);
  assert.equal(build(a).length, 1, "a former reporter still has the removed machine");
  b.machines = { ...report, at: now + 1, list: [], here: undefined, name: "mini" };
  assert.equal(build(b)[0]!.state, "alone");
  assert.equal(build(a)[0]!.state, "alone");
  t.mock.timers.tick(30_000);
  assert.equal(build(a)[0]!.name, "This machine", "a missing report cannot last indefinitely");
});

test("a later Claude title reaches the board, Shares, Talk and the peer an introduction names", async t => {
  const { dir, live, put } = folder(t);
  const a = new Live(new Fleet({}), live);
  t.after(() => a.writer.close());
  const b = file(2, { takes: true, session: { ...file(2).session, name: "shop-api", address: "uds:/tmp/api.sock" } });
  const mine = { ...file(1).session, name: "shop-web", address: "uds:/tmp/web.sock" };
  const shares = { fresh: true, rows: [{ id: b.session.id, name: b.session.name, on: true, as: "shop-api" }] };
  const machines = { at: Date.now(), shares, list: [], asking: [], found: [] };
  a.report({ session: mine, takes: true, machines, talk: [{ id: uuid(1), at: Date.now(), to: b.session.address! }] });
  a.writer.flush();
  put(b.instance + ".json", { ...b, machines });
  let wake!: () => void;
  let name = "shop-api";
  const door = openBoard({ agents: async () => [], open: async () => false, listen(fn) { wake = fn; } }, {
    home: dir, changed() {}, claudeSoonMs: 1,
    claude: async () => claudeRows([mine, b.session].map((s, i) => ({ pid: 10 + i, sessionId: s.id, cwd: s.cwd, name: i ? name : "shop-web-43" }))),
  });
  t.after(() => door.close());
  const from = "i:" + a.writer.instance, to = "i:" + b.instance;
  const first = await door.board();
  assert.equal(first.parties.find(p => p.key === from)?.name, "shop-web-43");
  assert.equal(first.machines?.[0]?.shares?.rows[0]?.as, undefined, "the same name elsewhere is not said twice");
  name = "Billing-app-port-on-desk";
  wake();
  let board = first;
  for (let i = 0; i < 100 && board.revision === first.revision; i++) {
    await new Promise(r => setTimeout(r, 20));
    board = await door.board();
  }
  assert.equal(board.parties.find(p => p.key === to)?.name, name);
  assert.deepEqual(board.machines?.[0]?.shares?.rows[0], { id: b.session.id, name, on: true, as: "shop-api", party: to });
  assert.equal(board.talk[0]?.to[0]?.key, to);
  assert.equal(board.parties.find(p => p.key === board.talk[0]?.to[0]?.key)?.name, name);
  door.act({ act: "introduce", on: from, to, text: "compare", name: "ignored" });
  const result = await a.take();
  assert.deepEqual(result.peer, { name, address: b.session.address });
  a.report({ talk: [{ id: uuid(2), at: Date.now(), to: name }] });
  const said = a.state().talk.at(-1)!;
  assert.deepEqual("to" in said && said.to, { kind: "address", address: b.session.address });
});

test("a turn ending wakes a busy board without waiting for another Claude list or another message", async t => {
  const { dir, live } = folder(t);
  const server = new Live(new Fleet({}), live);
  t.after(() => server.writer.close());
  const session = file(3).session;
  server.report({ session });
  server.writer.flush();
  let calls = 0;
  const initial = Promise.withResolvers<void>();
  const door = openBoard({ agents: async () => [], open: async () => false }, {
    home: dir, changed() { initial.resolve(); }, claude: async () => {
      calls++;
      return [{ sessionId: session.id, name: session.name, cwd: session.cwd, state: "working" }];
    },
  });
  t.after(() => door.close());
  assert.equal((await door.board()).parties[0]?.state, "working");
  await initial.promise;
  server.report({ session, activity: { status: "idle", at: Date.now() } });
  server.writer.flush();
  for (let i = 0; i < 100 && (await door.board()).parties[0]?.state !== "quiet"; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal((await door.board()).parties[0]?.state, "quiet");
  assert.equal(calls, 1);
});

test("what a session works on reaches the board without asking Claude's list again", async t => {
  const { dir, live } = folder(t);
  const server = new Live(new Fleet({}), live);
  t.after(() => server.writer.close());
  const session = file(3).session;
  server.report({ session });
  server.writer.flush();
  let calls = 0;
  const door = openBoard({ agents: async () => [], open: async () => false }, { home: dir, changed() {}, claudeSoonMs: 1, claude: async () => { calls++; return []; } });
  t.after(() => door.close());
  await door.board();
  const settled = calls;
  for (const text of ["Read src/cart.ts", "Edit src/cart.ts"]) {
    server.report({ work: { tools: [{ text, on: true }] } });
    server.writer.flush();
    for (let i = 0; i < 100 && (await door.board()).parties[0]?.work?.tools[0]?.text !== text; i++) await new Promise(r => setTimeout(r, 20));
    assert.equal((await door.board()).parties[0]?.work?.tools[0]?.text, text);
  }
  assert.equal(calls, settled);
});
