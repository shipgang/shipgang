import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { error, items, record, snapshot, string } from "./conformance-assert.ts";
import { app, scenario, ticket, type Fixture } from "./conformance-fixture.ts";

// Each fixture says what its host must offer, so a host that drops an ability fails instead of skipping those checks.
export function conformance(label: string, make: (t: TestContext) => Promise<Fixture>, must: { inbox: boolean }) {
  type Case = (s: Awaited<ReturnType<typeof scenario>>, t: TestContext) => Promise<void>;
  const check = (title: string, run: Case) => test(label + ": " + title, { timeout: 20_000 }, async t => {
    await run(await scenario(await make(t)), t);
  });

  check("retry after a lost response keeps one offer and the original deadline", async ({ send, key, group, status, messages, take }) => {
    await send();
    const accepted = await status();
    snapshot(accepted, "open", "no");
    assert.equal(accepted.id, key.id);
    assert.deepEqual(await send({ age: 100, mode: "answer", waitMs: 300_000 }), accepted);
    for (const change of [{ text: "Different" }, { receipt: ticket().receipt }, { waitMs: 1000 }]) error(await send(change), "conflict");
    const mail = await messages();
    assert.equal(mail.length, 1);
    assert.deepEqual([mail[0]!.id, mail[0]!.to], [key.id, group]);
    assert.deepEqual([mail[0]!.deadline, mail[0]!.text], [accepted.deadline, "Ready?"]);
    // What is left of the default 5 minutes as the host writes: a reader times from it, not from deadline.
    for (const left of [accepted.leftMs, mail[0]!.leftMs]) assert.ok(Number(left) > 290_000 && Number(left) <= 300_000, "leftMs " + String(left));
    await take();
    snapshot(await send(), "open", "unknown");
    assert.deepEqual(await messages(), []);
  });

  check("version, unknown and required fields, and UTF-16 limits", async ({ f, hello, limits, send, messages, status }) => {
    assert.ok(Array.isArray(hello.versions) && hello.versions.includes(1));
    assert.ok(Number(limits.keepMs) >= 3_600_000);
    error(await f.request(app, { op: "hello" }), "invalid");
    assert.deepEqual(error(await send({ v: 999 }), "version").supported, hello.versions);
    error(await send({ "x-future": true, requires: ["x-future"] }), "unsupported");
    error(await send({ mode: null }), "invalid");
    error(await send({ mode: "work" }), "unsupported");
    const text = "a".repeat(Number(limits.text) - 1) + "😀";
    error(await send({ text }), "invalid");
    error(await status(), "unavailable");
    assert.deepEqual(await messages(), []);
    snapshot(await send({ "x-future": true, from: "invented" }), "open", "no");
    assert.notEqual(string((await messages())[0]!.from), "invented");
  });

  check("a group offers work only to capable receivers", async ({ b, receive, send, group, list, messages }) => {
    const capabilities = { abilities: ["work"] };
    await receive(b, capabilities);
    const address = (await list()).find(c => c.address === group);
    assert.deepEqual(address?.abilities, ["work"]);
    snapshot(await send({ mode: "work" }), "open", "no");
    assert.deepEqual(await messages(), []);
    assert.deepEqual((await messages(b, capabilities)).map(m => m.mode), ["work"]);
  });

  check("group abilities cannot be split across two receivers", async ({ a, b, group, receive, send, status, list }) => {
    await receive(a, { abilities: ["work"] });
    await receive(b, { abilities: ["x-format"] });
    const listed = (await list()).find(c => c.address === group);
    assert.ok(Array.isArray(listed?.abilities));
    assert.deepEqual(listed.abilities.toSorted(), ["work", "x-format"]);
    const fields = { mode: "work", requires: ["x-format"], "x-format": "plain" };
    error(await send(fields), "unsupported");
    error(await status(), "unavailable");
    await receive(b, { abilities: ["work", "x-format"] });
    snapshot(await send(fields), "open", "no");
  });

  check("a full unclaimed batch cannot hide newer offers", async ({ send, receive, limits }) => {
    const text = "界".repeat(Math.min(8000, Number(limits.text)));
    const count = Math.ceil(512 * 1024 / Buffer.byteLength(text)) + 2;
    const ids = Array.from({ length: count }, ticket);
    for (const key of ids) snapshot(await send({ ...key, text, kind: "notice" }), "open", "no");
    const first = await receive();
    const batch = items(first.messages);
    assert.ok(batch.length > 0 && batch.length < count);
    assert.ok(Buffer.byteLength(JSON.stringify(first)) <= 512 * 1024);
    assert.deepEqual(batch.map(m => m.id), ids.slice(0, batch.length).map(k => k.id));
    const next = await receive(undefined, { holdMs: 25_000 });
    assert.ok(Buffer.byteLength(JSON.stringify(next)) <= 512 * 1024);
    const order = [...ids.slice(batch.length), ...ids.slice(0, batch.length)];
    const again = items(next.messages);
    assert.ok(again.length >= count - batch.length);
    assert.deepEqual(again.map(m => m.id), order.slice(0, again.length).map(k => k.id));
    // The second response was lost. The whole backlog must still be reachable without a claim.
    const recovered = new Set(batch.map(m => m.id));
    for (let i = 0; i < 2; i++) {
      for (const m of items((await receive()).messages)) recovered.add(m.id);
    }
    assert.deepEqual(recovered, new Set(ids.map(k => k.id)));
  });

  check("two instances race for one group message", async ({ b, receive, send, offer, claim, messages, status }) => {
    await receive(b);
    await send();
    const tokens = [await offer(), await offer(b)];
    const results = await Promise.all(tokens.map(claim));
    const winner = results.findIndex(r => "claim" in r);
    assert.notEqual(winner, -1);
    string(record(results[winner]).claim);
    error(record(results[1 - winner]), "taken");
    assert.deepEqual(await claim(tokens[winner]!), results[winner]);
    snapshot(await status(), "open", "unknown");
    assert.deepEqual(await messages(b), []);
    assert.deepEqual(await messages(), []);
  });

  check("cancel racing claim admits only the two serial results", async ({ send, cancel, offer, claim, status, finish }) => {
    await send();
    const token = await offer();
    const [end, result] = await Promise.all([cancel(), claim(token)]);
    if ("claim" in result) await finish(string(result.claim));
    else error(result, "unavailable");
    snapshot(end, "ended", "claim" in result ? "unknown" : "no", "cancelled");
    assert.deepEqual(await status(), end);
  });

  check("an early cancel blocks a late send; stale unknown ids leave no record", async ({ limits, send, cancel, status, messages }) => {
    const age = Number(limits.keepMs);
    error(await send({ age }), "unavailable");
    error(await cancel({ age }), "unavailable");
    error(await status(), "unavailable");
    const end = await cancel();
    snapshot(end, "ended", "unknown", "cancelled");
    assert.deepEqual(await send(), end);
    error(await send({ receipt: ticket().receipt }), "conflict");
    assert.deepEqual(await messages(), []);
  });

  check("unanswered before shown is not proof that nothing ran", async ({ send, take, receiver, status }) => {
    await send();
    const claim = await take();
    const end = await receiver("finish", { claim, outcome: "unanswered" });
    snapshot(end, "ended", "unknown", "unanswered");
    assert.deepEqual(await receiver("shown", { claim }), end);
    assert.deepEqual(await status(), end);
  });

  check("expiry before and after claim", async ({ f, send, status, offer, claim, take, finish, receive, messages }) => {
    await send({ waitMs: 1000 });
    const held = await take();
    const second = ticket();
    await send({ ...second, waitMs: 1000 });
    const late = await offer();
    if (f.advance) await f.advance(1100); else await delay(1100);
    error(await claim(late), "unavailable");
    snapshot(await status(second), "ended", "no", "timeout");
    const over = await finish(held);
    snapshot(await status(), "ended", "unknown", "timeout");
    assert.deepEqual(over, await status());
    assert.deepEqual((await receive(undefined, { claims: [held] })).ended, [held]);
    assert.deepEqual(await messages(), []);
  });

  for (const restart of [false, true]) check("close never redirects private or claimed work" + (restart ? " after restart" : ""), async (s, t) => {
    const { a, b, f, receive, send, one, take, receiver, status, messages } = s;
    if (restart && !f.restart) { t.skip("not durable"); return; }
    await receive(b);
    await send();
    await take();
    const direct = ticket();
    snapshot(await send({ ...direct, to: one }), "open", "no");
    assert.deepEqual((await messages()).map(m => [m.id, m.to]), [[direct.id, one]]);
    assert.deepEqual(await messages(b), []);
    if (restart) await f.restart?.();
    assert.deepEqual(await receiver("close", { instance: a }), {});
    snapshot(await status(), "ended", "unknown", "gone");
    snapshot(await status(direct), "ended", "no", "gone");
    assert.deepEqual(await messages(b), []);
    snapshot(await send(), "ended", "unknown", "gone");
  });

  check("release wakes the owner and a group peer; showing a notice ends it", async ({ a, b, send, take, receiver, status, messages, offer }) => {
    await send({ kind: "notice" });
    await offer(b);
    const held = await take();
    const wait = (instance: typeof a) => messages(instance, { holdMs: 25_000 });
    const [own, peer, back] = await Promise.all([wait(a), wait(b), delay(20).then(() => receiver("release", { claim: held }))]);
    snapshot(back, "open", "no");
    assert.deepEqual([own.length, peer.length], [1, 1]);
    const claim = await take();
    snapshot(await receiver("shown", { claim }), "ended", "yes", "delivered");
    snapshot(await status(), "ended", "yes", "delivered");
  });

  check("held status and a change between reads", async ({ send, status, take, receiver, cancel, finish }) => {
    const first = await send();
    // Schedule the change after the transport has had a chance to submit the wait.
    const [next, claim] = await Promise.all([status({ after: first.revision, holdMs: 10_000 }), delay(20).then(take)]);
    if (next.revision === first.revision) assert.deepEqual(next, first);
    const before = await status();
    snapshot(before, "open", "unknown");
    if (next.revision !== first.revision) assert.deepEqual(next, before);
    const shown = await receiver("shown", { claim });
    assert.ok(Number(shown.revision) > Number(before.revision) && Number(before.revision) > Number(first.revision));
    assert.deepEqual(await status({ after: before.revision, holdMs: 10_000 }), shown);
    error(await receiver("release", { claim }), "invalid");
    const end = await cancel();
    snapshot(end, "ended", "yes", "cancelled");
    await finish(claim);
    assert.deepEqual(await status({ after: end.revision, holdMs: 10_000 }), end);
  });

  check("wrong receipt cannot read or stop work; first answer wins", async ({ send, take, finish, status, cancel }) => {
    snapshot(await send(), "open", "no");
    const wrong = { receipt: ticket().receipt };
    error(await cancel(wrong), "denied");
    const claim = await take();
    const answer = await finish(claim);
    assert.deepEqual(await finish(claim), answer);
    await finish(claim, "No");
    error(await status(wrong), "denied");
    const read = await status();
    snapshot(read, "answered", "yes");
    assert.equal(read.text, "Yes");
    assert.deepEqual(await status(), read);
    assert.deepEqual(await cancel(), read);
  });

  for (const op of ["status", "send", "cancel"] as const) check("answer retention starts at first " + op + " read", async (s, t) => {
    const { f, send, take, finish, status } = s;
    if (!f.advance) { t.skip("requires a controllable clock"); return; }
    await send();
    await finish(await take());
    await f.advance(240_000);
    assert.equal((await s[op]()).text, "Yes");
    await f.advance(240_000);
    assert.equal((await status()).text, "Yes");
    await f.advance(180_000);
    const dropped = await status();
    snapshot(dropped, "answered", "yes");
    assert.ok(!("text" in dropped));
  });

  check("inbox gets exactly one reply instead of snapshot text", async ({ hello, call, key, one, send, take, finish, status }, t) => {
    assert.equal(Array.isArray(hello.abilities) && hello.abilities.includes("inbox"), must.inbox, "the inbox ability");
    if (!must.inbox) { t.skip("no inbox ability"); return; }
    const fields = { name: app.name, instance: randomUUID(), abilities: [], holdMs: 0 };
    const inbox = string((await call(app, "receive", fields)).address);
    const into = { inbox, thread: "deploy" };
    error(await send({ inbox: one }), "invalid");
    await send(into);
    const claim = await take();
    for (const reply of [await finish(claim), await finish(claim), await status(), await send(into)]) {
      snapshot(reply, "answered", "yes");
      assert.ok(!("text" in reply));
    }
    const mail = items((await call(app, "receive", fields)).messages);
    assert.deepEqual(mail.map(m => [m.kind, m.replyTo, m.text, m.thread]), [["reply", key.id, "Yes", "deploy"]]);
  });

check("a question to an inbox that ends without an answer says so there once; a cancelled one does not", async (s, t) => {
    const { f, call, receiver, key, one, a, send, take, cancel, status } = s;
    if (!must.inbox) { t.skip("no inbox ability"); return; }
    const fields = { name: app.name, instance: randomUUID(), abilities: [], holdMs: 0 };
    const inbox = string((await call(app, "receive", fields)).address);
    const told = async () => items((await call(app, "receive", fields)).messages).map(m => [m.kind, m.replyTo, m.text, m.state, m.reason, m.shown, m.thread]);
    await send({ inbox, thread: "deploy" });
    const claim = await take();
    for (let i = 0; i < 2; i++) snapshot(await receiver("finish", { claim, outcome: "declined" }), "ended", "no", "declined");
    const cancelled = ticket();
    await send({ ...cancelled, inbox });
    snapshot(await cancel(cancelled), "ended", "no", "cancelled");
    const gone = ticket();
    await send({ ...gone, to: one, inbox });
    await receiver("close", { instance: a });
    const expected = [["reply", key.id, "", "ended", "declined", "no", "deploy"], ["reply", gone.id, "", "ended", "gone", "no", undefined]];
    assert.deepEqual(await told(), expected);
    if (!f.advance) return;
    await s.receive();
    const late = ticket();
    await send({ ...late, inbox, waitMs: 1_000 });
    await f.advance(1_500);
    snapshot(await status(late), "ended", "no", "timeout");
    assert.deepEqual((await told()).filter(m => m[1] === late.id), [["reply", late.id, "", "ended", "timeout", "no", undefined]]);
  });

  check("restart remembers an unanswered claim and a cancellation", async ({ f, send, offer, claim, cancel, status, messages, call, limits }, t) => {
    if (!f.restart) { t.skip("not durable"); return; }
    const cancelled = ticket();
    const end = await cancel(cancelled);
    snapshot(end, "ended", "unknown", "cancelled");
    await send();
    const token = await offer();
    const result = await claim(token);
    string(result.claim);
    await f.restart();
    assert.equal(record((await call(app, "hello")).limits).keepMs, limits.keepMs);
    assert.deepEqual(await send(cancelled), end);
    assert.deepEqual(await messages(), []);
    assert.deepEqual(await claim(token), result);
    snapshot(await status(), "open", "unknown");
  });

  check("losing the records invalidates both addresses", async ({ f, one, group, receive, list, send }, t) => {
    if (!f.reset) { t.skip("no storage reset"); return; }
    await send();
    await f.reset();
    await receive();
    for (const to of [one, group]) {
      assert.ok(!(await list()).some(c => c.address === to));
      error(await send({ to }), "unavailable");
    }
  });

  check("invalid framing: malformed, non-object and oversized JSON", async ({ f }, t) => {
    if (!f.wire) { t.skip("no wire transport"); return; }
    for (const body of ["{", "[]", JSON.stringify({ v: 1, op: "hello", name: app.name, pad: "z".repeat(65_536) })]) {
      error(await f.wire(app, body), "invalid");
    }
  });
}
