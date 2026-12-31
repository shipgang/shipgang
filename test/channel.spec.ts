import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { LOCAL_APP, MAX_QUESTION_MS, QUESTION_MS } from "../plugin/shared/channel.ts";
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

test("a longer first deadline does not block reclaiming later local requests", async () => {
  const { ask, store, signal, advance, deliver } = setup();
  const send = store.grant(LOCAL_APP);
  const first = { ...ask, waitMs: MAX_QUESTION_MS };
  await send(first, signal);
  await deliver("refused");
  for (let i = 1; i < 512; i++) {
    await send({ ...ask, requestId: randomUUID() }, signal);
    await deliver("refused");
  }
  advance(3_600_000 + QUESTION_MS);
  const next = await send({ ...ask, requestId: randomUUID() }, signal);
  assert.equal((next as { state: string }).state, "pending");
  await deliver("refused");
  assert.equal((await send(first, signal) as { state: string }).state, "refused");
});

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
  assert.deepEqual(store.answer(ticket, "invalid\u202e"), { error: "invalid" });
  assert.deepEqual(store.answer(ticket, "yes"), { ok: true, masked: false });
  assert.deepEqual(store.answer(ticket, "again"), { error: "unavailable" });
  await deliver("queued");
  assert.deepEqual(await waiting, { requestId: ask.requestId, threadId: ask.threadId, state: "answered", entered: false, answer: "yes", release: "auto" });
  assert.deepEqual(await status("cancel"), await waiting);
  assert.deepEqual(await one(ask, signal), await waiting);
  assert.equal(wakes.length, 1);
});

test("text that looks like a secret is readable in a question and masked in the reply", async () => {
  const { one, signal, ask, store, wakes, status } = setup();
  const secret = "sk-ant-" + "a".repeat(40);
  await one({ ...ask, text: "Is " + secret + " still used?" }, signal);
  const claimed = store.identify(wakes[0]);
  assert.ok("ticket" in claimed && claimed.ticket);
  assert.equal(claimed.text, "Is " + secret + " still used?");
  assert.deepEqual(store.answer(claimed.ticket, "Yes, " + secret + " is.\nRotate it."), { ok: true, masked: true });
  assert.equal((await status() as { answer: string }).answer, "Yes, [redacted] is.\nRotate it.");
});

test("masking never makes a reply longer than the limit", async () => {
  const { one, signal, ask, store, read, status } = setup();
  await one(ask, signal);
  store.answer(read(), "x".repeat(7985) + " API_KEY=secret");
  assert.equal((await status() as { answer: string }).answer.length, 8000);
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

for (const reason of ["cancel", "revoke", "timeout"]) test(reason + " closes a question Claude is answering", async () => {
  const { one, signal, ask, status, store, read, advance, deliver } = setup();
  await one(ask, signal);
  await deliver("queued");
  const ticket = read();
  const wait = status("wait");
  if (reason === "timeout") advance(QUESTION_MS);
  if (reason === "cancel") await status("cancel");
  if (reason === "revoke") store.revoke("first");
  assert.deepEqual(store.answer(ticket, "late"), { error: "unavailable" });
  assert.equal((await wait as { state: string }).state, reason === "timeout" ? "timeout" : "cancelled");
  if (reason === "revoke") assert.deepEqual(await status(), { error: "unavailable" });
});

for (const state of ["busy", "refused", "unknown"] as const) test("no redelivery after " + state, async () => {
  const { one, signal, ask, wakes, status, deliver } = setup();
  await one(ask, signal);
  await deliver(state);
  assert.equal((await one(ask, signal) as { state: string }).state, state);
  assert.equal(wakes.length, 1);
  await status("cancel");
  await one({ ...ask, requestId: randomUUID() }, signal);
  assert.equal(wakes.length, 2);
});
