import assert from "node:assert/strict";
import { test } from "node:test";
import { app, ask, collect, contacts, fakeClock, join, lead, memoryStore, other, setup } from "./support.ts";

async function answer(call: Awaited<ReturnType<typeof setup>>["call"], host: Awaited<ReturnType<typeof setup>>["host"], text = "yes") {
  const [offer] = (await collect(host, lead, "t1")).messages;
  const { claim } = await call(lead, "claim", { offer: offer?.offer });
  return call(lead, "finish", { claim, outcome: "answered", text });
}

test("without the inbox ability an inbox is unsupported, and nothing is kept", async () => {
  const { host, call, ids } = await setup();
  const { one } = await join(host, lead, "t1");
  const sent = ids();
  assert.equal((await call(app, "send", ask(one, sent, { inbox: one }))).error?.reason, "unsupported");
  assert.equal((await call(app, "status", sent)).error?.reason, "unavailable");
});

test("requires and extension fields reach the offer; a list can require a name nobody understands", async () => {
  const { host, call, ids } = await setup();
  const { group } = await join(host, lead, "worker", { group: "api", abilities: ["work", "x-board"] });
  await call(app, "send", ask(group, ids(), { mode: "work", requires: ["x-board", "thread"], "x-board": { column: 2 } }));
  const [offered] = (await collect(host, lead, "worker", { group: "api", abilities: ["work", "x-board"] })).messages;
  assert.deepEqual([offered?.mode, offered?.requires, offered?.["x-board"]], ["work", ["x-board", "thread"], { column: 2 }]);
  assert.equal((await call(app, "list", { requires: ["x-unknown"] })).error?.reason, "unsupported");
});

test("records and claims survive a restart over the same store, with the same addresses; a lost store gives new ones", async () => {
  const fake = fakeClock();
  const options = { name: "relay", access: "member" as const, clock: fake.clock };
  const store = memoryStore();
  const first = await setup({ ...options, store });
  const { one } = await join(first.host, lead, "t1");
  const sent = first.ids();
  await first.call(app, "send", ask(one, sent));
  const [offer] = (await collect(first.host, lead, "t1")).messages;
  const { claim } = await first.call(lead, "claim", { offer: offer?.offer });
  first.host.stop();

  const second = await setup({ ...options, store });
  assert.equal((await join(second.host, lead, "t1")).one, one);
  assert.deepEqual(await second.call(lead, "claim", { offer: offer?.offer }), { claim });
  await second.call(lead, "finish", { claim, outcome: "answered", text: "after restart" });
  assert.equal((await second.call(app, "status", sent)).text, "after restart");
  second.host.stop();

  const lost = await setup({ ...options, store: memoryStore() });
  assert.notEqual((await join(lost.host, lead, "t1")).one, one);
  lost.host.stop();
});

test("the text goes 5 minutes after the first read and the record after keepMs, each on the second steady sweep", async () => {
  const { host, fake, call, ids } = await setup();
  const { one } = await join(host, lead, "t1");
  const sent = ids();
  await call(app, "send", ask(one, sent));
  await answer(call, host);
  await fake.advance(10 * 60_000);
  assert.equal((await call(app, "status", sent)).text, "yes");
  await fake.advance(5 * 60_000);
  assert.equal((await call(app, "status", sent)).text, "yes");
  await fake.advance(2 * 60_000);
  const kept = await call(app, "status", sent);
  assert.deepEqual([kept.state, kept.text], ["answered", undefined]);
  await fake.advance(host.limits.keepMs);
  assert.equal((await call(app, "status", sent)).error?.reason, "unavailable");
});

test("after a sleep the host still answers what it knew, and forgets it only a sweep later", async () => {
  const { host, fake, call, ids } = await setup();
  const { one } = await join(host, lead, "t1");
  const sent = ids();
  await call(app, "send", ask(one, sent));
  await answer(call, host);
  const waiting = call(app, "status", { ...sent, after: 99, holdMs: 20_000 });
  fake.sleep(host.limits.keepMs + 60_000);
  await fake.advance(0);
  assert.equal((await waiting).state, "answered");
  assert.equal((await call(app, "status", sent)).state, "answered");
  await fake.advance(60_000);
  assert.equal((await call(app, "status", sent)).error?.reason, "unavailable");
});

test("withdrawn access ends what the party sent as cancelled (a notice stays), what waits for it as gone, and closes its receivers", async () => {
  const { host, call, ids } = await setup();
  const { one, group } = await join(host, lead, "t1", { group: "api" });
  await join(host, app, "app-inbox");
  const [sent, notice] = [ids(), ids()];
  await call(app, "send", ask(one, sent));
  await call(app, "send", ask(one, notice, { kind: "notice" }));
  await host.withdraw(app.from);
  assert.deepEqual([(await call(app, "status", sent)).reason, (await call(app, "status", sent)).shown], ["cancelled", "no"]);
  assert.deepEqual((await contacts(host, lead)).map(c => c.name), ["t1", "api"]);
  assert.deepEqual((await collect(host, lead, "t1", { group: "api" })).messages.map(m => m.id), [notice.id], "a notice stays for its recipient");
  const toGroup = ids();
  await call(other, "send", ask(group, toGroup));
  await call(lead, "close", { instance: "t1" });
  assert.equal((await call(other, "status", toGroup)).state, "open", "another receiver of the group may still come");
  await host.withdraw(lead.from);
  assert.deepEqual([(await call(other, "status", toGroup)).state, (await call(other, "status", toGroup)).reason], ["ended", "gone"]);
});

test("a store that fails under a timer does not stop the host: the next request reports it and a later one works", async () => {
  const store = memoryStore();
  const { host, fake, call, ids } = await setup({ name: "relay", access: "member", store });
  const { one } = await join(host, lead, "t1");
  const sent = ids();
  await call(app, "send", ask(one, sent, { waitMs: 1_000 }));
  const save = store.save.bind(store);
  store.save = () => Promise.reject(new Error("disk full"));
  await fake.advance(60_000);
  await assert.rejects(call(app, "status", sent), /disk full/);
  store.save = save;
  assert.equal((await call(app, "status", sent)).reason, "timeout");
  host.stop();
});

for (const action of ["withdraw", "silence"]) test(action + " after restart ends claims and direct messages", async () => {
  const store = memoryStore();
  const { host, fake, call, ids } = await setup({ store, closeSilentMs: 120_000 });
  const { one, group } = await join(host, lead, "a", { group: "review" });
  const held = ids(), direct = ids(), waiting = ids();
  await call(app, "send", ask(group, held));
  const [offer] = (await collect(host, lead, "a", { group: "review" })).messages;
  const { claim } = await call(lead, "claim", { offer: offer?.offer });
  assert.equal((await call(lead, "shown", { claim })).shown, "yes");
  await call(app, "send", ask(one, direct));
  await call(app, "send", ask(group, waiting));
  await fake.advance(60_000);
  host.stop();
  const next = await setup({ store, clock: fake.clock, closeSilentMs: 120_000 });
  if (action === "withdraw") await next.host.withdraw(lead.from);
  else {
    await fake.advance(60_000);
    assert.equal((await next.call(app, "status", held)).state, "open");
    await fake.advance(60_000);
  }
  const states = await Promise.all([held, direct, waiting].map(key => next.call(app, "status", key)));
  assert.deepEqual(states.map(s => [s.state, s.reason, s.shown]), [
    ["ended", "gone", "yes"], ["ended", "gone", "no"], action === "withdraw" ? ["ended", "gone", "no"] : ["open", undefined, "no"],
  ]);
  next.host.stop();
});

test("an answer already delivered to an inbox outlives the answering member", async () => {
  const { host, call, ids } = await setup({ abilities: ["inbox"] });
  const { one } = await join(host, lead, "t1");
  const inbox = (await join(host, app, "inbox")).one;
  const sent = ids();
  await call(app, "send", ask(one, sent, { inbox }));
  assert.equal((await answer(call, host)).state, "answered");
  await host.withdraw(lead.from);
  const { messages } = await collect(host, app, "inbox");
  assert.deepEqual(messages.map(m => [m.replyTo, m.text, m.from]), [[sent.id, "yes", lead.from]]);
});
