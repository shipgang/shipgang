import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { LOCAL_APP, MAX_QUESTION_MS, QUESTION_MS } from "../shared/channel.ts";
import { outgoing, questions, type Delivery } from "../src/channel/questions.ts";

function setup() {
  let time = 1000;
  const target = { alias: "test", sessionId: randomUUID(), instanceId: randomUUID() };
  const wakes: string[] = [];
  let complete!: (status: Delivery) => void;
  const store = questions(target, wake => {
    wakes.push(wake);
    return new Promise(resolve => { complete = resolve; });
  }, () => time);
  const one = store.grant("first"), two = store.grant("second");
  const request = { requestId: randomUUID(), instanceId: target.instanceId };
  const ask = { ...request, op: "ask", text: "Is it ready?", threadId: "example" };
  const signal = new AbortController().signal;
  const status = async (op = "get") => await one({ ...request, op }, signal);
  function read() {
    const claimed = store.identify(wakes[0]);
    assert.ok("ticket" in claimed && claimed.ticket);
    assert.equal(claimed.text, ask.text);
    const ticket = claimed.ticket;
    assert.deepEqual(store.identify(wakes[0]), { error: "unavailable" });
    return ticket;
  }
  return { one, two, wakes, signal, ask, status, store, read, advance: (n: number) => { time += n; },
    deliver: async (state: Delivery) => { complete(state); await setImmediate(); } };
}

test("long-running local sharing preserves recent duplicates and reclaims old history", async () => {
  const { ask, store, signal, advance, wakes, deliver } = setup();
  const send = store.grant(LOCAL_APP);
  for (let i = 0; i < 513; i++) {
    const input = { ...ask, requestId: randomUUID() };
    await send(input, signal, "client");
    await deliver("refused");
    assert.equal((await send(input, signal, "client") as { state: string }).state, "refused");
    advance(10_000);
  }
  assert.equal(wakes.length, 513);
});

test("IDs are scoped by grant, payload and live instance; one read, no late receipt override", async () => {
  const { one, two, signal, ask, status, store, wakes, read, deliver } = setup();
  for (const edit of [{ instanceId: randomUUID() }, { op: "answer" }, { url: "not a callback" }, { text: "invalid\u202e" }]) {
    assert.deepEqual(await one({ ...ask, ...edit }, signal), { error: "invalid" });
  }
  assert.equal(wakes.length, 0);
  assert.equal((await one(ask, signal) as { state: string }).state, "pending");
  assert.deepEqual(await one(ask, signal), await status());
  assert.deepEqual(await one({ ...ask, text: "Different" }, signal), { error: "conflict" });
  assert.deepEqual(await two(ask, signal), { error: "busy" });
  for (const op of ["get", "wait", "cancel"]) assert.deepEqual(await two({ ...ask, op }, signal), { error: "unavailable" });
  const waiting = status("wait");
  const ticket = read();
  assert.deepEqual(store.answer(randomUUID(), "no"), { error: "unavailable" });
  assert.deepEqual(store.review(ticket, "yes"), { ok: true, question: ask.text, auto: false });
  assert.deepEqual(store.answer(ticket, "different"), { error: "invalid" });
  assert.deepEqual(store.answer(ticket, "yes"), { ok: true });
  assert.deepEqual(store.answer(ticket, "again"), { error: "unavailable" });
  await deliver("queued");
  assert.deepEqual(await waiting, { requestId: ask.requestId, threadId: ask.threadId, state: "answered", answer: "yes", release: "manual" });
  assert.deepEqual(await status("cancel"), await waiting);
  assert.deepEqual(await one(ask, signal), await waiting);
  assert.equal(wakes.length, 1);
});

test("auto release needs the owner setting and a marked Local question, up to the moment of sending", async () => {
  const { store, one, ask, wakes, signal, advance, deliver } = setup();
  const local = store.grant(LOCAL_APP);
  async function reply(on: boolean, release?: string, stop = false, text = "yes") {
    store.auto(on);
    const input = { ...ask, requestId: randomUUID(), ...(release && { release }) };
    await local(input, signal);
    await deliver("queued");
    const claimed = store.identify(wakes.at(-1)!);
    assert.ok("ticket" in claimed && claimed.ticket);
    const review = store.review(claimed.ticket, text);
    if (stop) store.auto(false);
    store.answer(claimed.ticket, text, "auto" in review && review.auto);
    advance(10_000);
    const { state, release: mode } = await local({ ...input, op: "get" }, signal) as { state: string; release?: string };
    return [state, mode];
  }
  assert.deepEqual(await reply(true, "auto"), ["answered", "auto"]);
  assert.deepEqual(await reply(true), ["answered", "manual"]);
  assert.deepEqual(await reply(true, "yes"), ["answered", "manual"]);
  assert.deepEqual(await reply(false, "auto"), ["answered", "manual"]);
  assert.deepEqual(await reply(true, "auto", true), ["refused", undefined]);
  assert.deepEqual(await reply(true, "auto", false, "sk-ant-" + "a".repeat(40)), ["refused", undefined]);
  assert.deepEqual(await one({ ...ask, release: "auto" }, signal), { error: "invalid" });
});

test("only an exact work mode lets a question change the project, and a client never sends answer mode", async () => {
  const { store, ask, wakes, signal, advance, deliver } = setup();
  const send = store.grant("third");
  for (const [mode, work] of [["work", true], ["answer", false], ["WORK", false], [undefined, false]] as const) {
    await send({ ...ask, requestId: randomUUID(), mode }, signal);
    const claimed = store.identify(wakes.at(-1)!);
    assert.equal("work" in claimed && claimed.work, work);
    store.answer("ticket" in claimed ? claimed.ticket! : "", null);
    await deliver("queued");
    advance(10_000);
  }
  assert.ok(!("mode" in outgoing({ ...ask, mode: "answer" })));
});

test("an app can wait up to 30 minutes, and the default never goes to an older session", async () => {
  const { one, signal, ask, store, status, wakes, advance, deliver } = setup();
  for (const waitMs of [QUESTION_MS - 1, MAX_QUESTION_MS + 1, QUESTION_MS + 0.5, "600000"]) {
    assert.deepEqual(await one({ ...ask, waitMs }, signal), { error: "invalid" });
  }
  await one({ ...ask, waitMs: MAX_QUESTION_MS }, signal);
  await deliver("queued");
  assert.deepEqual(await one(ask, signal), { error: "conflict" });
  advance(MAX_QUESTION_MS - 1);
  assert.ok("ticket" in store.identify(wakes[0]));
  assert.equal((await status() as { state: string }).state, "queued");
  advance(1);
  assert.equal((await status() as { state: string }).state, "timeout");
  assert.ok(!("waitMs" in outgoing({ ...ask, waitMs: QUESTION_MS })));
});

for (const reason of ["cancel", "revoke", "timeout", "sensitive"]) test(reason + " closes a question even during review", async () => {
  const { one, signal, ask, status, store, read, advance, deliver } = setup();
  await one(ask, signal);
  await deliver("queued");
  const ticket = read();
  const wait = status("wait");
  if (reason === "timeout") advance(QUESTION_MS);
  if (reason === "cancel") await status("cancel");
  if (reason === "revoke") store.revoke("first");
  if (reason === "sensitive") assert.deepEqual(store.review(ticket, "Bearer synthetic-placeholder"), { error: "invalid" });
  assert.deepEqual(store.answer(ticket, "late"), { error: "unavailable" });
  assert.equal((await wait as { state: string }).state, reason === "timeout" ? "timeout" : reason === "sensitive" ? "refused" : "cancelled");
  if (reason === "revoke") assert.deepEqual(await status(), { error: "unavailable" });
});

for (const state of ["busy", "refused", "unknown"] as const) test("no redelivery after " + state, async () => {
  const { one, signal, ask, wakes, status, advance, deliver } = setup();
  await one(ask, signal);
  await deliver(state);
  assert.equal((await one(ask, signal) as { state: string }).state, state);
  assert.equal(wakes.length, 1);
  await status("cancel");
  const next = { ...ask, requestId: randomUUID() };
  assert.deepEqual(await one(next, signal), { error: "rate_limited" });
  advance(60_000);
  await one(next, signal);
  assert.equal(wakes.length, 2);
});
