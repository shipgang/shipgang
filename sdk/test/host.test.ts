import assert from "node:assert/strict";
import { test } from "node:test";
import { Records } from "../src/host-records.ts";
import { app, ask, collect, join, lead, memoryStore, other, setup } from "./support.ts";

test("another sender repeating a send is a conflict", async () => {
  const { host, call, ids } = await setup();
  const { one } = await join(host, lead, "t1");
  const sent = ids();
  await call(app, "send", ask(one, sent));
  assert.equal((await call(other, "send", ask(one, sent))).error?.reason, "conflict");
});

test("the claim is the start: the same offer again gets the same claim, and a second terminal of the group never sees it", async () => {
  const { host, call, ids } = await setup();
  const { group } = await join(host, lead, "t1", { group: "api" });
  await join(host, lead, "t2", { group: "api" });
  const sent = ids();
  await call(app, "send", ask(group, sent));
  const first = await collect(host, lead, "t1", { group: "api" });
  const [a] = first.messages;
  const [b] = (await collect(host, lead, "t2", { group: "api" })).messages;
  assert.ok(a && b && a.offer !== b.offer);
  assert.equal(first.groupAddress, group, "a receiver learns its group's address, to give as inbox");
  assert.deepEqual([a.id, a.to, b.id, b.to], [sent.id, group, sent.id, group], "both terminals can tell it is one message, sent to their group");
  const claim = await call(lead, "claim", { offer: a.offer });
  assert.deepEqual(await call(lead, "claim", { offer: a.offer }), claim);
  assert.equal((await call(other, "claim", { offer: a.offer })).error?.reason, "denied");
  assert.deepEqual((await collect(host, lead, "t2", { group: "api" })).messages, []);
});

test("a receive answers at once only for a message it has not been offered, so a receiver that waits does not spin", async () => {
  const { host, fake, call, ids } = await setup();
  const { one } = await join(host, lead, "t1");
  await call(app, "send", ask(one, ids()));
  assert.equal((await collect(host, lead, "t1", { holdMs: 10_000 })).messages.length, 1);
  let second: { messages: unknown[] } | undefined;
  const held = collect(host, lead, "t1", { holdMs: 10_000 }).then(r => (second = r));
  await fake.advance(5_000);
  assert.equal(second, undefined);
  await call(app, "send", ask(one, ids()));
  assert.equal((await held).messages.length, 2);
});

test("cancel and claim meet on one queue: a cancel first leaves nothing to claim, a claim first leaves shown unknown and tells the receiver", async () => {
  const { host, call, ids } = await setup();
  const { one } = await join(host, lead, "t1");
  const early = ids();
  await call(app, "send", ask(one, early));
  const [offer] = (await collect(host, lead, "t1")).messages;
  const [cancelled, refused] = await Promise.all([call(app, "cancel", early), call(lead, "claim", { offer: offer?.offer })]);
  assert.deepEqual([cancelled.state, cancelled.reason, cancelled.shown, refused.error?.reason], ["ended", "cancelled", "no", "unavailable"]);

  const late = ids();
  await call(app, "send", ask(one, late));
  const [next] = (await collect(host, lead, "t1")).messages;
  const [claimed, after] = await Promise.all([call(lead, "claim", { offer: next?.offer }), call(app, "cancel", late)]);
  assert.deepEqual([after.reason, after.shown], ["cancelled", "unknown"]);
  assert.deepEqual((await collect(host, lead, "t1", { claims: [claimed.claim] })).ended, [claimed.claim]);
  assert.equal((await call(lead, "finish", { claim: claimed.claim, outcome: "answered", text: "8080" })).text, undefined);
});

test("status with after waits for a newer revision and no longer than its hold", async () => {
  const { host, fake, call, ids } = await setup();
  const { one } = await join(host, lead, "t1");
  const sent = ids();
  await call(app, "send", ask(one, sent));
  const waiting = call(app, "status", { ...sent, after: 1, holdMs: 20_000 });
  const [offer] = (await collect(host, lead, "t1")).messages;
  await call(lead, "claim", { offer: offer?.offer });
  assert.deepEqual([(await waiting).revision, (await waiting).shown], [2, "unknown"]);
  const quiet = call(app, "status", { ...sent, after: 2, holdMs: 20_000 });
  await fake.advance(20_000);
  assert.equal((await quiet).revision, 2);
});

test("finish: answered without shown counts as shown, busy as not shown, the first result counts", async () => {
  const { host, call, ids } = await setup();
  const { one } = await join(host, lead, "t1");
  const results = [];
  for (const outcome of ["answered", "busy"]) {
    const sent = ids();
    await call(app, "send", ask(one, sent));
    const [offer] = (await collect(host, lead, "t1")).messages;
    const { claim } = await call(lead, "claim", { offer: offer?.offer });
    const done = await call(lead, "finish", { claim, outcome, text: "8080" });
    assert.deepEqual(await call(lead, "finish", { claim, outcome: "declined" }), done);
    results.push([done.state, done.shown, done.reason, done.text]);
  }
  assert.deepEqual(results, [["answered", "yes", undefined, "8080"], ["ended", "no", "busy", undefined]]);
});

test("close ends what was only for it and all it claimed as gone, and leaves the group's other messages open", async () => {
  const { host, call, ids } = await setup();
  const { one, group } = await join(host, lead, "t1", { group: "api" });
  await join(host, lead, "t2", { group: "api" });
  const [alone, held, shown, waiting] = [ids(), ids(), ids(), ids()];
  for (const [to, sent] of [[one, alone], [group, held], [group, shown], [group, waiting]] as const) await call(app, "send", ask(to, sent));
  const offers = (await collect(host, lead, "t1", { group: "api" })).messages;
  const claims = await Promise.all(offers.slice(1, 3).map(m => call(lead, "claim", { offer: m.offer })));
  await call(lead, "shown", { claim: claims[1]?.claim });
  await call(lead, "close", { instance: "t1" });
  const states = await Promise.all([alone, held, shown, waiting].map(s => call(app, "status", s)));
  assert.deepEqual(states.map(s => [s.state, s.reason, s.shown]), [
    ["ended", "gone", "no"], ["ended", "gone", "unknown"], ["ended", "gone", "yes"], ["open", undefined, "no"],
  ]);
  assert.equal((await collect(host, lead, "t2", { group: "api" })).messages.length, 1);
  assert.equal((await call(app, "send", ask(one, ids()))).error?.reason, "unavailable");
});

test("a held receive wakes for the cancel of what it claimed", async () => {
  const { host, fake, call, ids } = await setup();
  const { one } = await join(host, lead, "t1");
  const sent = ids();
  await call(app, "send", ask(one, sent));
  const [offer] = (await collect(host, lead, "t1")).messages;
  const { claim } = await call(lead, "claim", { offer: offer?.offer });
  const told = collect(host, lead, "t1", { holdMs: 20_000, claims: [claim] });
  await fake.advance(1_000);
  await call(app, "cancel", sent);
  assert.deepEqual((await told).ended, [claim]);
});

test("a sender with 1,000 open messages is busy until one ends; answered ones do not count", async () => {
  const { host, call, ids } = await setup();
  const { one } = await join(host, lead, "t1");
  for (let i = 0; i < 1_001; i++) {
    // oxlint-disable-next-line no-await-in-loop -- one answered after the other, as a busy app sends all day
    await call(app, "send", ask(one, ids()));
    // oxlint-disable-next-line no-await-in-loop -- the receiver takes each in turn
    const [m] = (await collect(host, lead, "t1")).messages;
    // oxlint-disable-next-line no-await-in-loop -- the receiver takes each in turn
    const { claim } = await call(lead, "claim", { offer: m?.offer });
    // oxlint-disable-next-line no-await-in-loop -- the receiver takes each in turn
    assert.equal((await call(lead, "finish", { claim, outcome: "answered", text: "ok" })).state, "answered");
  }
  const sent = Array.from({ length: 1_000 }, () => ids());
  for (const s of sent) {
    // oxlint-disable-next-line no-await-in-loop -- one sender filling its share, as a loop by mistake would
    assert.equal((await call(app, "send", ask(one, s))).state, "open");
  }
  assert.equal((await call(app, "send", ask(one, ids()))).error?.reason, "busy");
  assert.equal((await call(other, "send", ask(one, ids()))).state, "open");
  await call(app, "cancel", sent[0]);
  assert.equal((await call(app, "send", ask(one, ids()))).state, "open");
});

test("a message that ends keeps neither its text nor the fields it carried", async () => {
  const store = memoryStore();
  const { host, call, ids } = await setup({ store });
  const { one } = await join(host, lead, "t1", { abilities: ["x-note"] });
  await call(app, "send", { ...ask(one, ids()), kind: "notice", requires: ["x-note"], "x-note": "carried" });
  const [m] = (await collect(host, lead, "t1", { abilities: ["x-note"] })).messages;
  const { claim } = await call(lead, "claim", { offer: m?.offer });
  assert.equal((await call(lead, "shown", { claim })).state, "ended");
  const [kept] = (await store.load())?.records ?? [];
  assert.deepEqual([kept?.state, kept?.ask, kept?.extra], ["ended", undefined, {}]);
});

test("one member may keep 256 receivers open here, then it is busy", async () => {
  const { call } = await setup();
  for (let i = 0; i < 256; i++) {
    // oxlint-disable-next-line no-await-in-loop -- one member opening receivers, as a loop by mistake would
    assert.ok(!("error" in await call(lead, "receive", { name: "r", instance: "i" + i, abilities: [], holdMs: 0 })));
  }
  assert.equal((await call(lead, "receive", { name: "r", instance: "one more", abilities: [], holdMs: 0 })).error?.reason, "busy");
  assert.ok(!("error" in await call(lead, "receive", { name: "r", instance: "i0", abilities: [], holdMs: 0 })), "one that is open already goes on");
  assert.ok(!("error" in await call(other, "receive", { name: "r", instance: "i0", abilities: [], holdMs: 0 })));
});

test("an inbox reply for an end names who held the question, else the receiver's full name, and is no open message of either side", async () => {
  const { host, fake, call, ids } = await setup({ abilities: ["inbox"] });
  const { one } = await join(host, lead, "t1");
  const { one: inbox } = await join(host, app, "mine");
  const held = ids();
  await call(app, "send", { ...ask(one, held), inbox });
  const [m] = (await collect(host, lead, "t1")).messages;
  const { claim } = await call(lead, "claim", { offer: m?.offer });
  await call(lead, "finish", { claim, outcome: "declined" });
  const shop = { from: "shop", name: "shop@laptop" };
  const alone = await join(host, shop, "t2");
  const { group } = await join(host, shop, "t3", { group: "a1b2c3" });
  const left = ids();
  const grouped = ids();
  await call(app, "send", { ...ask(alone.one, left), inbox });
  await call(app, "send", { ...ask(group, grouped), inbox, waitMs: 1_000 });
  await call(shop, "close", { instance: "t2" });
  await fake.advance(1_500);
  await call(app, "status", grouped);
  const told = (await collect(host, app, "mine")).messages;
  assert.deepEqual(told.map(r => [r.replyTo, r.from, r.name, r.reason]), [
    [held.id, lead.from, lead.name, "declined"], [left.id, shop.from, shop.name, "gone"], [grouped.id, shop.from, shop.name, "timeout"],
  ]);
  const records = new Records();
  records.put({ ...told[0], kind: "reply", from: lead.from, member: app.from, state: "open" } as never);
  assert.deepEqual([records.opened(lead.from), records.opened(app.from), records.kept(lead.from), records.kept(app.from)], [0, 0, 0, 1]);
});

test("a list that would pass 1,048,576 bytes is cut after the last contact that fits", async () => {
  const { host, call } = await setup();
  const abilities = Array.from({ length: 64 }, (_, i) => "x-" + String(i).padStart(2, "0") + "a".repeat(60));
  for (let i = 0; i < 256; i++) await collect(host, lead, "t" + i, { name: ("n" + i).padEnd(100, "n"), abilities });
  const listed = await call(lead, "list") as { contacts: unknown[] };
  assert.ok(Buffer.byteLength(JSON.stringify(listed)) <= 1_048_576);
  assert.ok(listed.contacts.length > 200 && listed.contacts.length < 256, "cut at " + listed.contacts.length);
});
