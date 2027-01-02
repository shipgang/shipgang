import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHost } from "../sdk/src/host.ts";
import { bridge } from "../src/channel/bridge.ts";

const app = { from: "app", name: "Build bot" };
type Body = Record<string, unknown>;

// shiftMs: how far the host's clock is ahead of this machine's.
async function setup(t: TestContext, { allowed = true, checkMs = 0, shiftMs = 0 } = {}) {
  const clock = { now: () => Date.now() + shiftMs, timer: (ms: number, fire: () => void) => {
    const handle = setTimeout(fire, ms);
    return () => clearTimeout(handle);
  } };
  const host = await createHost({ name: "lead", access: "open", clock });
  const wakes: string[] = [];
  const waiting: (() => void)[] = [];
  const session = bridge(host, "lead", async wake => {
    wakes.push(wake);
    waiting.splice(0).forEach(go => go());
    return "queued" as const;
  }, async () => {
    await new Promise(resolve => setTimeout(resolve, checkMs));
    return allowed;
  });
  t.after(async () => {
    host.stop();
    await session.close();
  });
  const call = async (op: string, fields: Body = {}) => await host.handle(app, { v: 1, op, ...fields }) as Body;
  let to = "";
  for (let i = 0; !to && i < 100; i++) {
    const { contacts } = await call("list") as { contacts: { address: string }[] };
    to = contacts[0]?.address ?? "";
    if (!to) await new Promise(resolve => setTimeout(resolve, 10));
  }
  let n = 0;
  async function ask(fields: Body = {}) {
    const ids = { id: crypto.randomUUID(), receipt: "receipt-" + String(++n).padStart(16, "0") };
    const before = wakes.length;
    await call("send", { ...ids, to, kind: "question", text: "Is it ready?", ...fields });
    return {
      wake: () => before < wakes.length ? Promise.resolve(wakes[before]!) : new Promise<string>(resolve => waiting.push(() => resolve(wakes[before]!))),
      async ended() {
        for (;;) {
          const s = await call("status", { ...ids, holdMs: 1_000 });
          if (s.state !== "open") return s;
          // Status without "after" answers at once; without a pause this loop would starve the timers.
          await new Promise(resolve => setTimeout(resolve, 10));
        }
      },
      cancel: () => call("cancel", { ...ids, age: 0 }),
    };
  }
  const op = (name: string, data: Body) => Promise.resolve(session.ops[name]!(data)) as Promise<Body>;
  return { ask, op, wakes, close: () => session.close(), advance: (ms: number) => { shiftMs += ms; } };
}

test("a question reaches the session as one wake, and its answer goes back masked", async t => {
  const { ask, op } = await setup(t);
  const q = await ask({ thread: "release" });
  const wake = await q.wake();
  const found = await op("identify", { wake });
  assert.equal(found.text, "Is it ready?");
  assert.equal(found.app, "Build bot");
  assert.equal(found.threadId, "release");
  assert.equal(found.kind, "question");
  assert.deepEqual(await op("identify", { wake }), { error: "unavailable" });
  assert.deepEqual(await op("enter", { ticket: found.ticket }), { ok: true });
  assert.deepEqual(await op("shown", { ticket: found.ticket }), { ok: true });
  assert.deepEqual(await op("answer", { ticket: found.ticket, text: "Yes, key AKIAIOSFODNN7EXAMPLE" }), { ok: true, masked: true });
  const end = await q.ended();
  assert.equal(end.state, "answered");
  assert.equal(end.text, "Yes, key [redacted]");
  assert.equal(end.shown, "yes");
});

for (const reason of ["timeout", "unanswered"]) {
  test("the session cannot send a reply when the host ends the question first: " + reason, async t => {
    const { ask, op, advance } = await setup(t);
    const q = await ask({ waitMs: 60_000 });
    const { ticket } = await op("identify", { wake: await q.wake() });
    await op("enter", { ticket });
    // Both operations must reach the host before the bridge learns the question ended.
    if (reason === "timeout") advance(60_000);
    const closing = reason === "unanswered" ? op("unanswered", { ticket }) : undefined;
    const reply = await op("answer", { ticket, text: "Yes" });
    if (closing) assert.deepEqual(await closing, { ok: true });
    assert.equal((await q.ended()).reason, reason);
    assert.deepEqual(reply, { error: "unavailable" });
    assert.deepEqual(await op("enter", { ticket }), { error: "unavailable" });
  });
}

test("a second message while one is open ends busy and was never shown", async t => {
  const { ask } = await setup(t);
  const first = await ask();
  await first.wake();
  const second = await (await ask()).ended();
  assert.equal(second.reason, "busy");
  assert.equal(second.shown, "no");
});

test("a question still being checked when the session closes ends busy and is never handed over", async t => {
  const { ask, wakes, close } = await setup(t, { checkMs: 300 });
  const q = await ask({ waitMs: 2_000 });
  await new Promise(resolve => setTimeout(resolve, 100));
  await close();
  const end = await q.ended();
  assert.deepEqual([end.reason, end.shown, wakes.length], ["busy", "no", 0]);
});

test("a receiver Local no longer allows tells the app busy", async t => {
  const { ask } = await setup(t, { allowed: false });
  assert.equal((await (await ask()).ended()).reason, "busy");
});

test("a turn that is busy refuses an answer message but takes work", async t => {
  const { ask, op } = await setup(t);
  const answer = await ask();
  assert.deepEqual(await op("identify", { wake: await answer.wake(), busy: "answer" }), { error: "unavailable" });
  assert.equal((await answer.ended()).reason, "busy");
  const work = await ask({ mode: "work" });
  const found = await op("identify", { wake: await work.wake(), busy: "answer" });
  assert.equal(found.work, true);
});

test("a question the app cancelled is no longer open in the session", async t => {
  const { ask, op } = await setup(t);
  const q = await ask();
  const found = await op("identify", { wake: await q.wake() });
  await q.cancel();
  for (let i = 0; i < 100 && (await op("enter", { ticket: found.ticket })).ok; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(await op("enter", { ticket: found.ticket }), { error: "unavailable" });
  assert.deepEqual(await op("answer", { ticket: found.ticket, text: "late" }), { error: "unavailable" });
});

for (const [close, reason] of [[{ op: "unanswered" }, "unanswered"], [{ op: "answer", text: null }, "declined"]] as const) {
  test("a turn's end closes its question: " + reason, async t => {
    const { ask, op } = await setup(t);
    const q = await ask();
    const { ticket } = await op("identify", { wake: await q.wake() });
    await op("shown", { ticket });
    const { op: name, ...rest } = close;
    assert.deepEqual(await op(name, { ticket, ...rest }), { ok: true });
    const end = await q.ended();
    assert.equal(end.reason, reason);
    assert.equal(end.shown, "yes");
  });
}

test("a notice is done once it is shown, and takes no answer", async t => {
  const { ask, op } = await setup(t);
  const q = await ask({ kind: "notice", text: "Deploy finished" });
  const found = await op("identify", { wake: await q.wake() });
  assert.equal(found.kind, "notice");
  assert.deepEqual(await op("answer", { ticket: found.ticket, text: "thanks" }), { error: "invalid" });
  assert.deepEqual(await op("shown", { ticket: found.ticket }), { ok: true, done: true });
  assert.equal((await q.ended()).reason, "delivered");
});

test("a busy close before the turn has a ticket uses the wake, and never after the turn entered", async t => {
  const { ask, op } = await setup(t);
  const q = await ask();
  const wake = await q.wake();
  const { ticket } = await op("identify", { wake });
  await op("enter", { ticket });
  assert.deepEqual(await op("busy", { ticket: wake }), { error: "unavailable" });
  assert.deepEqual(await op("busy", { ticket, entered: false }), { ok: true });
  assert.equal((await q.ended()).reason, "busy");
});

test("an answer cut at the limit keeps whole characters, and a tab is text", async t => {
  const { ask, op } = await setup(t);
  // The mask makes this one longer than the limit, with the emoji on the edge.
  const long = ["PASSWORD=x " + "a".repeat(7_979) + "😀", "PASSWORD=[redacted] " + "a".repeat(7_979), true];
  for (const [text, sent, masked] of [long, ["one\ttwo", "one two", false]]) {
    const q = await ask();
    const { ticket } = await op("identify", { wake: await q.wake() });
    await op("enter", { ticket });
    const res = await op("answer", { ticket, text });
    assert.deepEqual(res, { ok: true, masked });
    const end = await q.ended();
    assert.equal(end.state, "answered");
    assert.equal(end.text, sent);
  }
});

test("a turn that never begins ends busy at its deadline, so the app may ask again", async t => {
  const { ask, op } = await setup(t);
  const unseen = await ask({ waitMs: 1_000 });
  await unseen.wake();
  const queued = await ask({ waitMs: 1_000, mode: "work" });
  // Behind the first one: busy at once.
  const behind = await queued.ended();
  assert.deepEqual([behind.reason, behind.shown], ["busy", "no"]);
  const end = await unseen.ended();
  assert.deepEqual([end.reason, end.shown], ["busy", "no"]);

  const waiting = await ask({ waitMs: 1_000, mode: "work" });
  const { ticket } = await op("identify", { wake: await waiting.wake(), busy: "answer" });
  const late = await waiting.ended();
  assert.deepEqual([late.reason, late.shown], ["busy", "no"]);
  assert.deepEqual(await op("enter", { ticket }), { error: "unavailable" });

  const begun = await ask({ waitMs: 1_000 });
  const found = await op("identify", { wake: await begun.wake() });
  await op("enter", { ticket: found.ticket });
  assert.equal((await begun.ended()).reason, "timeout");
});

test("with the host's clock an hour ahead, an unseen question still ends busy, and the session gets this machine's deadline", async t => {
  const { ask, op } = await setup(t, { shiftMs: 3_600_000 });
  const unseen = await ask({ waitMs: 1_000 });
  await unseen.wake();
  const end = await unseen.ended();
  assert.deepEqual([end.reason, end.shown], ["busy", "no"]);
  const next = await ask({ waitMs: 60_000 });
  const { deadline } = await op("identify", { wake: await next.wake() });
  const left = Number(deadline) - Date.now();
  assert.ok(left > 50_000 && left <= 60_000, "the session was told " + left + " ms");
});

test("a short question keeps most of its life: a turn that starts late still answers it", async t => {
  const { ask, op } = await setup(t);
  const q = await ask({ waitMs: 1_000 });
  const wake = await q.wake();
  await new Promise(resolve => setTimeout(resolve, 650));
  const { ticket } = await op("identify", { wake });
  assert.deepEqual(await op("enter", { ticket }), { ok: true });
  assert.deepEqual(await op("answer", { ticket, text: "In time" }), { ok: true, masked: false });
  assert.equal((await q.ended()).state, "answered");
});

test("a turn that never begins ends busy even when this process stalls over its deadline", async t => {
  const { ask } = await setup(t);
  const sent = Date.now();
  const q = await ask({ waitMs: 2_000 });
  await q.wake();
  // 150 ms of work that yields to nothing, as on a loaded machine.
  setTimeout(() => { for (const until = Date.now() + 150; Date.now() < until;); }, 2_000 - 100 - (Date.now() - sent));
  const end = await q.ended();
  assert.deepEqual([end.reason, end.shown], ["busy", "no"]);
});

test("an answered or closed question leaves no timer behind", async t => {
  const { ask, op, close } = await setup(t);
  const timers = () => process.getActiveResourcesInfo().filter(kind => kind === "Timeout").length;
  const before = timers();
  for (let i = 0; i < 20; i++) {
    const q = await ask();
    const { ticket } = await op("identify", { wake: await q.wake() });
    // Half never begin: the app cancels them, so only the question's end clears their deadline timer.
    if (i % 2) {
      await q.cancel();
      assert.deepEqual(await op("shown", { ticket }), { error: "unavailable" });
    } else {
      await op("enter", { ticket });
      await op("answer", { ticket, text: "Done" });
    }
    await q.ended();
  }
  assert.ok(timers() < before + 5, before + " before, " + timers() + " after");
  // Closing with a claimed question whose turn never began ends it busy, not maybe shown.
  const pending = await ask();
  await pending.wake();
  await close();
  const end = await pending.ended();
  assert.deepEqual([end.reason, end.shown], ["busy", "no"]);
});
