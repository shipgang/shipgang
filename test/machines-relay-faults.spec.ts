import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";
import { test } from "node:test";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createServer } from "node:tls";
import { joinRelay, parseJoinFile, parseJoinLine, relayCall, type RelayTarget } from "../sdk/src/relay.ts";
import { serve } from "../src/relay/server.ts";
import { call, member, reason, receive, relay, tempHome, type Contact } from "./machines-relay-fixture.ts";

const offers = async (to: RelayTarget, instance: string) => ((await receive(to, instance)).messages as { text: string }[]).map(m => m.text);

/** Two joined machines; laptop has a terminal open. */
async function two(t: Parameters<typeof relay>[0]) {
  const r = await relay(t);
  const A = await member(r.line, "laptop");
  const B = await member(await r.newCode(), "desk");
  await receive(A, "lap-1");
  const to = ((await call(B, "list")).contacts as Contact[]).find(c => c.scope === "one")!.address;
  const dir = join(r.home, ".shipgang-machines");
  // A folder where the next write goes makes that file, and only that file, impossible to write.
  const block = (name: string) => mkdirSync(join(dir, name + ".tmp"));
  const unblock = (name: string) => rmSync(join(dir, name + ".tmp"), { recursive: true });
  return { r, A, B, to, dir, block, unblock };
}

test("a leave or a remove refuses the key at once, says what holds when a write fails, and a second remove finishes it", async t => {
  const { r, A, B, to, block, unblock } = await two(t);
  await call(B, "send", { id: randomUUID(), receipt: "q".repeat(30), to, kind: "question", text: "deploy?" });
  block("messages.json");
  await assert.rejects(call(B, "leave"), /did not answer/, "not confirmed: its question is still open");
  assert.equal(reason(await call(B, "list")), "denied", "the key is refused at once");
  assert.deepEqual(await offers(A, "lap-1"), ["deploy?"]);
  await assert.rejects(r.cli("remove", "desk"), /The key of desk is refused now; its open questions could not be ended yet\. Try again\./);
  assert.equal((await relayCall(r.line, { v: 1, op: "hello" })).error, undefined, "the relay still runs");
  unblock("messages.json");
  assert.match(await r.cli("remove", "desk"), /desk is removed/);
  assert.deepEqual(await offers(A, "lap-1"), [], "what the machine asked ends once it can be written");
  await assert.rejects(r.cli("remove", "nas"), /No machine called nas has joined/);

  const waiting = receive(A, "lap-1", { holdMs: 20_000 });
  await sleep(200);
  const removed = Date.now();
  block("relay.json");
  await assert.rejects(r.cli("remove", "laptop"), /refused now, but may work again after the relay restarts/);
  assert.equal(reason(await waiting), "denied");
  assert.ok(Date.now() - removed < 2000, "a remove ends the machine's waits at once");
  assert.equal(reason(await call(A, "list")), "denied");
});

test("a thousand wrong codes close the open one", async t => {
  const r = await relay(t);
  const key = "d".repeat(64);
  for (let i = 0; i < 999; i++) await relayCall(r.line, { v: 1, op: "join", code: "ZZZZZ-ZZZZZ", key, machine: "x" });
  const last = await relayCall(r.line, { v: 1, op: "join", code: "ZZZZZ-ZZZZZ", key, machine: "x" });
  assert.match(String((last.error as { message?: string }).message), /Wrong code/);
  await assert.rejects(joinRelay(r.line, "laptop"), /This invite has ended/);
});

test("a send or a join the relay could not write never comes back after a restart", async t => {
  const { r, A, B, to, block, unblock } = await two(t);
  const lost = { id: randomUUID(), receipt: "l".repeat(30) };
  block("messages.json");
  await assert.rejects(call(B, "send", { ...lost, to, kind: "question", text: "lost" }), /did not answer/);
  assert.equal(reason(await call(B, "status", lost)), "unavailable");
  unblock("messages.json");
  await call(B, "send", { id: randomUUID(), receipt: "k".repeat(30), to, kind: "question", text: "kept" });
  block("relay.json");
  const key = "c".repeat(64);
  const line = await r.newCode();
  await assert.rejects(relayCall(line, { v: 1, op: "join", code: line.code, key, machine: "nas" }), /did not answer/);
  assert.equal(reason(await call({ ...r.line, key }, "list")), "denied", "a join not on disk is no join");
  unblock("relay.json");
  await r.stop("SIGKILL");
  await r.start(r.line.port);
  assert.equal(reason(await call(B, "status", lost)), "unavailable");
  assert.deepEqual(await offers(A, "lap-1"), ["kept"]);
});

test("after a restart, what a machine that is gone had asked ends, and a terminal's name is its own member's", async t => {
  const { r, A, B, to, dir } = await two(t);
  await call(B, "send", { id: randomUUID(), receipt: "o".repeat(30), to, kind: "question", text: "orphan" });
  await r.stop("SIGKILL");
  const state = JSON.parse(readFileSync(join(dir, "relay.json"), "utf8")) as { machines: Record<string, unknown> };
  delete state.machines.desk;
  writeFileSync(join(dir, "relay.json"), JSON.stringify(state));
  await r.start(r.line.port);
  assert.deepEqual(await offers(A, "lap-1"), [], "a question from a member that no longer exists is not offered");

  const C = await member(await r.newCode(), "nas");
  await receive(A, "same", { group: "f00d", "x-project": "api" });
  await receive(C, "same", { group: "beef", "x-project": "web" });
  await receive(C, "other", { group: "cafe", "x-project": "tricky\u202Eiwj.exe" });
  const D = await member(await r.newCode(), "pc");
  const names = ((await call(D, "list")).contacts as Contact[]).filter(c => c.scope === "group").map(c => c.name).sort();
  assert.deepEqual(names, ["laptop · api", "nas · cafe", "nas · web"], "the same instance name at two members stays two terminals; a project name that would reorder what people read is not used");
});

test("a terminal that closes or stays silent for a day leaves the relay's record of terminals, a machine of the join file silent for a week the relay", async t => {
  const home = tempHome(t);
  // Timers that let the test end; the relay's own process stays up for its sockets.
  const clock = { now: Date.now, timer: (ms: number, fire: () => void) => { const h = setTimeout(fire, ms).unref(); return () => clearTimeout(h); } };
  const r = await serve({ port: 0, listen: ["127.0.0.1"], state: join(home, "relay.json"), hosted: false, cli: "node relay.mjs", clock });
  t.after(() => { for (const s of r.servers) s.close().closeAllConnections(); });
  const A = await member(parseJoinFile(readFileSync(join(home, "join"), "utf8")), "laptop");
  await Promise.all([receive(A, "lap-1"), receive(A, "lap-2")]);
  assert.equal(r.terminals.size, 2);
  await call(A, "close", { instance: "lap-1" });
  assert.deepEqual([r.terminals.named("lap-1").length, r.terminals.named("lap-2").length], [0, 1]);
  r.forgetIdleTerminals(Date.now() + 23 * 3_600_000);
  assert.equal(r.terminals.size, 1, "a day has not passed");
  r.forgetIdleTerminals(Date.now() + 25 * 3_600_000);
  assert.equal(r.terminals.size, 0);

  r.members.state.machines.laptop!.seen = Date.now() - 8 * 86_400_000;
  assert.deepEqual(r.members.silent(Date.now()), ["laptop"]);
  await call(A, "list");
  assert.deepEqual(r.members.silent(Date.now()), [], "any request counts, not only a receive");
});

test("receives the host refuses as busy leave no terminal behind", async t => {
  const home = tempHome(t);
  const clock = { now: Date.now, timer: (ms: number, fire: () => void) => { const h = setTimeout(fire, ms).unref(); return () => clearTimeout(h); } };
  const r = await serve({ port: 0, listen: ["127.0.0.1"], state: join(home, "relay.json"), hosted: false, cli: "node relay.mjs", clock });
  t.after(() => { for (const s of r.servers) s.close().closeAllConnections(); });
  const A = await member(parseJoinLine(r.joinLine()), "laptop");
  for (let i = 0; i < 256; i += 32) await Promise.all(Array.from({ length: 32 }, (_, j) => receive(A, "t-" + (i + j), { holdMs: 0 })));
  assert.equal(r.terminals.size, 256);
  const refused = await Promise.all(Array.from({ length: 40 }, (_, i) => call(A, "receive", { name: "spec", instance: "x-" + i, abilities: [], holdMs: 0 })));
  assert.ok(refused.every(x => reason(x) === "busy"), "the host has 256 receivers of this member");
  assert.equal(r.terminals.size, 256, "and the relay keeps no record of the refused ones");
  // A terminal the relay listed before stays until it goes silent, even when one of its receives is refused.
  const [seen] = r.terminals.named("t-0");
  await r.host.handle(seen!.caller, { v: 1, op: "close", instance: "t-0" });
  assert.equal(reason(await call(A, "receive", { name: "spec", instance: "x-new", abilities: [], holdMs: 0 })), undefined);
  assert.equal(reason(await call(A, "receive", { name: "spec", instance: "t-0", abilities: [], holdMs: 0 })), "busy");
  assert.equal(r.terminals.named("t-0").length, 1);
});

test("an answer of 1,048,576 bytes is read whole, headers aside; one byte more is no answer", async t => {
  const r = await relay(t);
  const dir = join(r.home, ".shipgang-machines");
  const body = (size: number) => JSON.stringify({ pad: "" }).replace('""', () => JSON.stringify("x".repeat(size - 10)));
  let size = 0;
  const big = createServer({ key: readFileSync(join(dir, "relay.key")), cert: readFileSync(join(dir, "relay.crt")) }, socket => {
    socket.once("data", () => socket.end("HTTP/1.0 200 OK\r\ncontent-type: application/json\r\n\r\n" + body(size)));
  });
  big.listen(0, "127.0.0.1");
  await once(big, "listening");
  t.after(() => big.close());
  const target = { host: "127.0.0.1", port: (big.address() as AddressInfo).port, pin: r.line.pin };
  size = 1_048_576;
  assert.equal(String((await relayCall(target, { v: 1, op: "hello" })).pad).length, size - 10);
  size += 1;
  await assert.rejects(relayCall(target, { v: 1, op: "hello" }), { reason: "unavailable" });
});
