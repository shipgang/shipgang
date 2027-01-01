import { isRecord, NoAnswer } from "../src/protocol.ts";
import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import { createHost } from "../src/host.ts";
import type { SavedQuestion } from "../src/index.ts";
import { openGang } from "../src/gang.ts";
import { LocalReceiver } from "../src/local-client.ts";
import type { Pairings } from "../src/local-server.ts";
import { Collector } from "../src/receive.ts";
import { splitAddress, type Body } from "../src/routes.ts";
import { ticket } from "./conformance-fixture.ts";
import { app, collect, contacts, freshHome, join, lead, removeHomes, serving, setup, viaHost } from "./support.ts";

after(removeHomes);

async function client(t: TestContext) {
  const home = await freshHome();
  const gang = await openGang({ name: app.name }, home);
  const stops: (() => Promise<void>)[] = [];
  t.after(async () => {
    await gang.close();
    await Promise.all(stops.map(stop => stop()));
  });
  async function listen(reply: (body: Body) => object) {
    const host = await createHost({ name: lead.name, access: "open" });
    const { one } = await join(host, lead, lead.name);
    const { server, stop } = await serving({
      ...host,
      async handle(caller, body, signal) {
        if (isRecord(body) && body.op !== "hello" && body.op !== "list") return reply(body);
        return host.handle(caller, body, signal);
      },
    }, home);
    stops.push(stop);
    return { route: server.receiver, address: one };
  }
  return { gang, listen, home };
}

const snapshot = (id: unknown) => ({ id, revision: 2, shown: "yes", deadline: Date.now() + 60_000 });

test("a state this version does not know is waited through, and an unknown end reason is no answer", async t => {
  const { gang, listen } = await client(t);
  const replies = [{ state: "archived" }, { state: "ended", reason: "forwarded" }];
  await listen(({ id }) => ({ ...snapshot(id), ...replies.shift(), text: "not an answer" }));
  assert.deepEqual(await gang.ask(lead.name, "Ready?"), { state: "ended", reason: "forwarded", shown: "yes" });
  assert.equal(replies.length, 0, "archived was not an end");
});

test("a lost send and unavailable status resume only at the saved host, even with a namesake", { timeout: 8000 }, async t => {
  const { gang, listen, home } = await client(t);
  const requests: Body[] = [], elsewhere: Body[] = [];
  const target = await listen(body => {
    requests.push(body);
    if (requests.length === 1) throw new Error("drop the connection");
    if (body.op === "status") return { error: { reason: "unavailable", message: "not here yet" } };
    return { ...snapshot(body.id), state: "answered", text: "yes" };
  });
  const fields = { thread: "review", waitMs: 60_000, mode: "answer" as const };
  const outgoing = t.mock.method(LocalReceiver.prototype, "request");
  const q = await gang.question(lead.name, "Ready?", fields);
  const saved = JSON.parse(JSON.stringify(q.save())) as SavedQuestion;
  assert.ok(outgoing.mock.calls.every(c => c.arguments[0].op === "list"));
  outgoing.mock.restore();
  assert.deepEqual(splitAddress(saved.to), { relay: false, ...target });
  assert.match(saved.id, /^[a-f0-9-]{36}$/i);
  assert.match(saved.receipt, /^[A-Za-z0-9_-]{22,200}$/);
  assert.ok(Number.isInteger(saved.made) && saved.made <= Date.now());
  const message = { v: 1, id: q.id, receipt: saved.receipt, kind: "question", text: "Ready?", ...fields };
  assert.deepEqual(saved, { ...message, to: saved.to, made: saved.made });
  await assert.rejects(q.send(), { sent: "unknown" });
  await gang.close();
  await listen(body => { elsewhere.push(body); return {}; });
  const next = await openGang({ name: app.name }, home);
  t.after(() => next.close());
  assert.deepEqual(await next.resume(saved).wait(), { state: "answered", text: "yes", shown: "yes" });
  assert.deepEqual(elsewhere, []);
  assert.deepEqual(requests.map(r => r.op), ["send", "status", "status", "send"]);
  for (const { op, age, ...rest } of requests) {
    if (op === "send") {
      assert.ok(typeof age === "number" && age >= 0);
      assert.deepEqual(rest, { ...message, name: app.name, to: target.address });
    } else assert.deepEqual([rest.id, rest.receipt], [saved.id, saved.receipt]);
  }
});

for (const lose of ["receive", "claim"]) test("lost " + lose + " response: recover the same offer and run once", { timeout: 5000 }, async t => {
  const host = await createHost({ name: "relay", access: "member" });
  const holds: unknown[] = [], events: unknown[] = [];
  const done = Promise.withResolvers<void>();
  const viaLead = viaHost(host, lead);
  const collector = new Collector(async (body, signal) => {
    if (body.op === "receive") holds.push(body.holdMs);
    const reply = await viaLead(body, signal);
    if (lose === "receive" && body.op === "receive" && holds.length === 2) throw new NoAnswer("unknown", "down");
    if (body.op === "claim") {
      events.push(body.offer);
      if (lose === "claim" && events.length === 1) throw new NoAnswer("unknown", "down");
      if ("claim" in reply) events.push("confirmed");
    }
    if (body.op === "finish") done.resolve();
    return reply;
  }, lead.name, () => { events.push("handler"); return "yes"; });
  t.after(async () => { await collector.close(); host.stop(); });
  await collector.start();
  const to = (await contacts(host, app))[0]?.address;
  const key = ticket();
  await host.handle(app, { v: 1, op: "send", ...key, to, kind: "question", text: "Ready?" });
  await done.promise;
  assert.equal(typeof events[0], "string");
  if (lose === "receive") {
    assert.equal(holds[2], 0);
    assert.ok(Number(holds[1]) > 0 && Number(holds[3]) > 0);
    assert.deepEqual(events, [events[0], "confirmed", "handler"]);
  } else assert.deepEqual(events, [events[0], events[0], "confirmed", "handler"]);
  const answer = await host.handle(app, { v: 1, op: "status", ...key });
  assert.ok(isRecord(answer) && answer.state === "answered" && answer.text === "yes");
});

test("the pairing survives record loss, but a shown question is never safe to repeat", { timeout: 5000 }, async t => {
  const home = await freshHome();
  let saved: Pairings | undefined;
  let approvals = 0;
  const pairings = { load: async () => saved, save: async (p: Pairings) => { saved = p; } };
  async function start() {
    const { host, call } = await setup({ name: lead.name, access: "pair" });
    const { one } = await join(host, lead, lead.name);
    const { stop } = await serving(host, home, { pairings, approve: async () => { approvals++; return true; } });
    return { host, call, one, close: stop };
  }
  const gang = await openGang({ name: app.name, onPair: () => {} }, home);
  let service = await start();
  t.after(async () => { await gang.close(); await service.close(); });
  const q = await gang.question(lead.name, "Ready?");
  const copy = q.save();
  await q.send();
  const [message] = (await collect(service.host, lead, lead.name)).messages;
  const { claim } = await service.call(lead, "claim", { offer: message?.offer });
  assert.equal((await service.call(lead, "shown", { claim })).shown, "yes");
  const old = service.one;
  await service.close();
  service = await start();
  assert.notEqual(service.one, old);
  const again = gang.resume(copy);
  assert.equal((await again.wait()).state, "unknown");
  await assert.rejects(again.send(), { reason: "unavailable" });
  const end = await again.cancel();
  assert.deepEqual([end.id, end.state, end.shown], [q.id, "ended", "unknown"]);
  assert.deepEqual(await again.send(), end);
  assert.deepEqual((await collect(service.host, lead, lead.name)).messages, []);
  assert.equal(approvals, 1);
});

test("a delayed receive cannot show the same notice twice", { timeout: 3000 }, async t => {
  const { host, call, ids } = await setup();
  const repeated = Promise.withResolvers<void>();
  const shown = Promise.withResolvers<void>();
  const drained = Promise.withResolvers<void>();
  const seen: string[] = [];
  let reads = 0;
  const viaLead = viaHost(host, lead);
  const collector = new Collector(async (body, signal) => {
    if (body.op === "claim") await repeated.promise;
    if (body.op !== "receive") return call(lead, String(body.op), body);
    reads++;
    if (reads === 1) {
      const { address } = await call(lead, "receive", body);
      await call(app, "send", { ...ids(), to: address, kind: "notice", text: "ready" });
    }
    if (reads === 3) drained.resolve();
    const result = await viaLead({ ...body, holdMs: reads <= 2 ? 0 : 25_000 }, signal);
    if (reads === 2) {
      repeated.resolve();
      await shown.promise;
      await new Promise(resolve => setImmediate(resolve));
    }
    return result;
  }, lead.name, () => null, { notice: n => { seen.push(n.text); shown.resolve(); } });
  t.after(() => host.stop());
  await collector.start();
  await drained.promise;
  await collector.close();
  assert.deepEqual(seen, ["ready"]);
});
