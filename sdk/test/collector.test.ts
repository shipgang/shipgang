import { isRecord, NoAnswer } from "../src/protocol.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Collector } from "../src/receive.ts";
import type { Body } from "../src/routes.ts";
import type { Host } from "../src/host.ts";
import { app, ask, contacts, setup } from "./support.ts";

function offer(text: string) {
  return { offer: text, text, name: "app", from: "app", mode: "answer", kind: "question", deadline: Date.now() + 30_000 };
}

async function hold(signal?: AbortSignal) {
  if (signal && !signal.aborted) await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
  return { messages: [], ended: [] };
}

test("an ended claim is omitted while its handler is still winding down", { timeout: 3000 }, async t => {
  const running = Promise.withResolvers<AbortSignal>();
  const stop = Promise.withResolvers<void>();
  const afterEnd = Promise.withResolvers<unknown>();
  let first = true, ended = false;
  const collector = new Collector(async (body, signal) => {
    if (body.op === "claim") return { claim: "mine" };
    if (body.op === "shown") return { state: "open", shown: "yes" };
    if (body.op !== "receive") return {};
    if (first) {
      first = false;
      return { messages: [offer("work")], ended: [] };
    }
    if (ended) afterEnd.resolve(body.claims);
    else if (Array.isArray(body.claims) && body.claims.includes("mine")) {
      await running.promise;
      ended = true;
      return { messages: [], ended: ["mine"] };
    }
    return hold(signal);
  }, "worker", async (_, { signal }) => {
    running.resolve(signal);
    await stop.promise;
    return null;
  });
  t.after(async () => { stop.resolve(); await collector.close(); });
  await collector.start();
  assert.deepEqual(await afterEnd.promise, []);
  assert.ok((await running.promise).aborted);
});

test("shown and finish survive three lost responses without rerunning either handler", { timeout: 8500 }, async t => {
  const done = Promise.withResolvers<void>();
  const answers: string[] = [], runs: string[] = [];
  const calls = new Map<string, number>();
  let first = true;
  const collector = new Collector(async (body, signal) => {
    if (body.op === "receive") {
      if (!first) return hold(signal);
      first = false;
      return { messages: [offer("shown"), offer("finish")], ended: [] };
    }
    if (body.op === "claim") return { claim: body.offer };
    if (body.op === body.claim && typeof body.op === "string") {
      const count = (calls.get(body.op) ?? 0) + 1;
      calls.set(body.op, count);
      if (count <= 3) throw new NoAnswer("unknown", "down");
    }
    if (body.op === "shown") return { state: "open", shown: "yes" };
    if (body.op === "finish") {
      answers.push(String(body.text));
      if (answers.length === 2) done.resolve();
    }
    return {};
  }, "worker", message => { runs.push(message.text); return message.text; });
  t.after(() => collector.close());
  await collector.start();
  await done.promise;
  assert.deepEqual(answers.toSorted(), ["finish", "shown"]);
  assert.deepEqual(runs.toSorted(), ["finish", "shown"]);
});

test("the next batch can include an offer whose claim is still in flight", { timeout: 3000 }, async () => {
  const [one, two] = [offer("one"), offer("two")];
  const batches = [[one], [two, one]];
  const calls: string[] = [];
  const sent = Promise.withResolvers<void>();
  const confirmed = Promise.withResolvers<void>();
  const collector = new Collector(async (body, signal) => {
    if (body.op === "receive") {
      const messages = batches.shift();
      if (messages) return { messages, ended: [] };
      confirmed.resolve();
      return hold(signal);
    }
    if (body.op === "claim") {
      await confirmed.promise;
      return { claim: body.offer };
    }
    if (body.op === "shown") return { state: "open", shown: "yes" };
    if (body.op === "finish") sent.resolve();
    return {};
  }, "worker", q => { calls.push(q.text); return "yes"; });
  await collector.start();
  await sent.promise;
  await collector.close();
  assert.deepEqual(calls.toSorted(), ["one", "two"]);
});

test("a claim whose answer is lost is asked again until it is answered, not given up after three", { timeout: 10_000 }, async t => {
  let claims = 0;
  let first = true;
  const ran = Promise.withResolvers<string>();
  const collector = new Collector(async (body, signal) => {
    if (body.op === "receive") {
      if (!first) return hold(signal);
      first = false;
      return { messages: [offer("late")], ended: [] };
    }
    if (body.op === "claim" && ++claims <= 4) throw new NoAnswer("unknown", "down");
    if (body.op === "claim") return { claim: "mine" };
    if (body.op === "shown") return { state: "open", shown: "yes" };
    return {};
  }, "worker", question => {
    ran.resolve(question.text);
    return "done";
  });
  t.after(() => collector.close());
  await collector.start();
  assert.equal(await ran.promise, "late");
  assert.equal(claims, 5);
});

test("close ends within 5 s when a handler ignores its signal, and still tells the host", { timeout: 10_000 }, async () => {
  let first = true;
  const started = Promise.withResolvers<void>();
  const closes: unknown[] = [];
  const collector = new Collector(async (body, signal) => {
    if (body.op === "receive") {
      if (!first) return hold(signal);
      first = false;
      return { messages: [offer("stuck")], ended: [] };
    }
    if (body.op === "claim") return { claim: "mine" };
    if (body.op === "shown") return { state: "open", shown: "yes" };
    if (body.op === "close") closes.push(body.instance);
    return {};
  }, "worker", () => {
    started.resolve();
    return new Promise<string>(() => {});
  });
  await collector.start();
  await started.promise;
  const began = Date.now();
  await collector.close();
  assert.ok(Date.now() - began < 6_000);
  assert.equal(closes.length, 1);
});

test("a question claimed and not yet shown when close comes is given back before close", { timeout: 8000 }, async () => {
  const ops: unknown[] = [];
  const asked = Promise.withResolvers<void>();
  let first = true;
  const collector = new Collector(async (body, signal) => {
    ops.push(body.op === "release" ? "release " + String(body.claim) : body.op);
    if (body.op === "receive") {
      if (!first) return hold(signal);
      first = false;
      return { messages: [offer("late")], ended: [] };
    }
    if (body.op === "claim") return { claim: "mine" };
    if (body.op === "shown") {
      asked.resolve();
      await hold(signal);
      throw new NoAnswer("no", "stopped");
    }
    return {};
  }, "worker", () => "never run");
  await collector.start();
  await asked.promise;
  await collector.close();
  assert.ok(ops.indexOf("release mine") !== -1 && ops.indexOf("release mine") < ops.indexOf("close"), JSON.stringify(ops));
});

test("a claim held by the host ends at the question's deadline", { timeout: 5000 }, async t => {
  let first = true;
  const ended = Promise.withResolvers<number>();
  const deadline = Date.now() + 300;
  const collector = new Collector(async (body, signal) => {
    if (body.op === "receive") {
      if (!first) return hold(signal);
      first = false;
      return { messages: [{ ...offer("held"), deadline }], ended: [] };
    }
    if (body.op === "claim") {
      await hold(signal);
      ended.resolve(Date.now());
    }
    return {};
  }, "worker", () => "never run");
  t.after(() => collector.close());
  await collector.start();
  const at = await Promise.race([ended.promise, new Promise<number>(resolve => setTimeout(resolve, 3000, Infinity))]);
  assert.ok(at - deadline < 1000, "the held claim outlived the deadline");
});

// The receive beside a claim hears that it ended right when a step of it is answered: the step's own answer must still count.
function endedBeside(step: string, reply: Body) {
  const seen = Promise.withResolvers<void>();
  const told = Promise.withResolvers<void>();
  const calls: Body[] = [];
  let first = true, ended = false;
  const call = async (body: Body, signal?: AbortSignal): Promise<Body> => {
    calls.push(body);
    if (body.op === "receive") {
      if (first) {
        first = false;
        return { messages: [{ ...offer("late"), kind: step === "shown" ? "notice" : "question" }], ended: [] };
      }
      if (!ended && Array.isArray(body.claims) && body.claims.includes("mine")) {
        await Promise.race([seen.promise, hold(signal)]);
        ended = true;
        told.resolve();
        return { messages: [], ended: ["mine"] };
      }
      return hold(signal);
    }
    if (body.op === "claim") return { claim: "mine" };
    if (body.op === step && calls.filter(c => c.op === step).length === 1) {
      seen.resolve();
      await told.promise;
      await new Promise(resolve => setTimeout(resolve, 50));
      if (signal?.aborted) throw new NoAnswer("no", "stopped");
      return reply;
    }
    if (body.op === "shown") return { state: "open", shown: "yes" };
    return {};
  };
  return { call, calls };
}

test("a notice runs its handler when the claim's end is heard before the answer to shown", { timeout: 5000 }, async t => {
  const { call } = endedBeside("shown", { state: "ended", reason: "delivered", shown: "yes" });
  const handled = Promise.withResolvers<string>();
  const collector = new Collector(call, "worker", () => "no", { notice: notice => handled.resolve(notice.text) });
  t.after(() => collector.close());
  await collector.start();
  assert.equal(await handled.promise, "late");
});

test("a finish refused as too long is tried again unanswered when the claim's end is heard first", { timeout: 5000 }, async t => {
  const { call, calls } = endedBeside("finish", { error: { reason: "invalid", message: "too long" } });
  const collector = new Collector(call, "worker", () => "a long answer");
  t.after(() => collector.close());
  const lines = [];
  const original = console.error;
  console.error = (...parts: unknown[]) => void lines.push(parts.join(" "));
  t.after(() => {
    console.error = original;
  });
  await collector.start();
  const end = Date.now() + 3000;
  while (!calls.some(c => c.op === "finish" && c.outcome === "unanswered")) {
    assert.ok(Date.now() < end, "the second finish never came: " + JSON.stringify(calls.map(c => c.op)));
    // oxlint-disable-next-line no-await-in-loop -- waits for the collector's second try
    await new Promise(resolve => setTimeout(resolve, 20));
  }
});

// A relay that accepts and never answers: each call ends only at its caller's abort, or after 5 s of its own.
const quiet = (signal?: AbortSignal) => new Promise<never>((_resolve, reject) => {
  const timer = setTimeout(() => reject(new NoAnswer("no")), 5_000);
  signal?.addEventListener("abort", () => {
    clearTimeout(timer);
    reject(new NoAnswer("no", "stopped"));
  }, { once: true });
});

test("close takes at most 5 s in all with a relay that went quiet, and still sends the final close", { timeout: 15_000 }, async () => {
  const sent: string[] = [];
  const closing = Promise.withResolvers<void>();
  let first = true;
  const collector = new Collector(async (body, signal) => {
    sent.push(String(body.op));
    if (body.op === "receive" && first) {
      first = false;
      return { messages: [offer("late")], ended: [] };
    }
    if (body.op === "receive") return hold(signal);
    if (body.op === "claim") {
      // The claim's answer comes only once close began.
      await closing.promise;
      return { claim: "c" };
    }
    return quiet(signal);
  }, "worker", () => "never");
  await collector.start();
  while (!sent.includes("claim")) await new Promise(resolve => setTimeout(resolve, 10)); // oxlint-disable-line no-await-in-loop -- until the claim is in flight
  const began = Date.now();
  closing.resolve();
  await collector.close();
  assert.ok(Date.now() - began < 5_600, "close took " + (Date.now() - began) + " ms");
  assert.deepEqual(sent.filter(op => op === "release" || op === "close"), ["release", "close"]);
});

// The host has a step once its line is written; the answer comes a moment later, unless the caller stops first.
function slowShown(host: Host) {
  const shown = Promise.withResolvers<void>();
  const call = async (body: Body, signal?: AbortSignal): Promise<Body> => {
    const result = await host.handle({ from: "self", name: "worker" }, { v: 1, ...body }, signal);
    if (body.op === "shown") {
      shown.resolve();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, 50);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new NoAnswer("unknown"));
        }, { once: true });
      });
    }
    return isRecord(result) ? result : {};
  };
  return { call, shown: shown.promise };
}

test("a notice whose shown is written when close comes still runs its handler", { timeout: 8000 }, async () => {
  const { host, call: send, ids } = await setup();
  const slow = slowShown(host);
  let ran = false;
  const collector = new Collector(slow.call, "worker", () => "x", { notice: () => void (ran = true) });
  await collector.start();
  const sent = ids();
  await send(app, "send", { ...ask((await contacts(host, app))[0]?.address ?? "", sent), kind: "notice" });
  await slow.shown;
  await collector.close();
  assert.deepEqual([(await send(app, "status", sent)).reason, ran], ["delivered", true]);
});

test("a question whose shown is written when close comes tells its asker it was shown", { timeout: 8000 }, async () => {
  const { host, call: send, ids } = await setup();
  const slow = slowShown(host);
  const collector = new Collector(slow.call, "worker", () => "x");
  await collector.start();
  const sent = ids();
  await send(app, "send", ask((await contacts(host, app))[0]?.address ?? "", sent));
  await slow.shown;
  await collector.close();
  const told = await send(app, "status", sent);
  assert.deepEqual([told.state, told.shown], ["ended", "yes"]);
});

test("start rejects with the host's words when it is busy", async () => {
  const words = "this member already has 256 receivers open here; close one first";
  const collector = new Collector(async () => ({ error: { reason: "busy", message: words } }), "worker", () => "x");
  await assert.rejects(collector.start(), { reason: "busy", message: words });
  await collector.close();
});
