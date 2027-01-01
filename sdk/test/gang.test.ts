// The app's side: names, saved questions, lost responses and the handler's outcomes, over real sockets.
import { NoAnswer } from "../src/protocol.ts";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { openGang, type Gang } from "../src/gang.ts";
import { connect } from "../src/index.ts";
import { createHost } from "../src/host.ts";
import { type Pairings, type PairStore, type ServeOptions } from "../src/local-server.ts";
import { Collector } from "../src/receive.ts";
import { MachineRoutes, splitAddress, type Route } from "../src/routes.ts";
import { newQuestion, Question } from "../src/question.ts";
import { freshHome, removeHomes, serving, viaHost } from "./support.ts";

const gangs: Gang[] = [];
const stops: (() => Promise<void>)[] = [];
// The gangs close before their homes go.
after(async () => {
  await Promise.all([...gangs.map(g => g.close()), ...stops.map(stop => stop())]);
  await removeHomes();
});

async function gang(home: string, name: string) {
  const g = await openGang({ name, onPair: () => {} }, home);
  gangs.push(g);
  return g;
}

async function openReceiver(home: string, name: string, answer: string, { access = "open", ...options }: { access?: "open" | "pair" } & Omit<ServeOptions, "host" | "home"> = {}) {
  const host = await createHost({ name, access });
  const { stop } = await serving(host, home, options);
  const collector = new Collector(viaHost(host, { from: "self", name }), name, () => answer);
  await collector.start();
  return async () => {
    await collector.close();
    await stop();
  };
}

test("a name finds one contact; none lists the open ones, two list their addresses", async () => {
  const home = await freshHome();
  const [twinA, twinB, solo, asker] = await Promise.all(["twin", "twin", "solo", "app"].map(name => gang(home, name)));
  await twinA?.receive(() => "from A");
  await twinB?.receive(() => "from B");
  await solo?.receive(() => "solo here");
  assert.ok(asker);
  assert.deepEqual(await asker.ask("solo", "hi"), { state: "answered", text: "solo here", shown: "yes" });
  await assert.rejects(asker.ask("nobody", "hi"), { reason: "unavailable", message: /Open now: .*"solo".*"twin"|Open now: .*"twin".*"solo"/ });
  const twins = (await asker.list()).filter(c => c.name === "twin");
  await assert.rejects(asker.ask("twin", "hi"), { reason: "invalid", message: new RegExp(twins.map(c => c.address.replace(/[.]/g, "\\.")).join(".*")) });
  const [first] = twins;
  assert.ok(first);
  const outcome = await asker.ask(first, "hi");
  assert.equal(outcome.state, "answered");
});

test("an id reaches only the receiver it was made from, over a restart, never another of its name", async () => {
  const home = await freshHome();
  let kept: Pairings | undefined;
  const store: PairStore = { load: async () => kept, save: async pairings => {
    kept = pairings;
  } };
  const asker = await gang(home, "app");
  let stop = await openReceiver(home, "lead", "first", { pairings: store });
  const [lead] = await asker.list();
  assert.ok(lead?.id);
  assert.deepEqual(await asker.ask(lead.id, "hi"), { state: "answered", text: "first", shown: "yes" });
  await stop();
  stop = await openReceiver(home, "lead", "another lead");
  await assert.rejects(asker.ask(lead.id, "hi"), { reason: "unavailable", message: /not open on this machine/ });
  await stop();
  stops.push(await openReceiver(home, "lead", "first, started again", { pairings: store }));
  assert.deepEqual(await asker.ask(lead.id, "hi"), { state: "answered", text: "first, started again", shown: "yes" });
});

test("a contact from list is reached by its address, also when its group has its name", async () => {
  const home = await freshHome();
  await (await gang(home, "service")).receive(() => "here", { group: "service" });
  const asker = await gang(home, "app");
  const contacts = await asker.list();
  assert.deepEqual(contacts.map(c => c.scope).toSorted(), ["group", "one"]);
  for (const contact of contacts) {
    // oxlint-disable-next-line no-await-in-loop -- one receiver, asked in turn
    assert.equal((await asker.ask(contact, "hi")).state, "answered", contact.scope);
  }
});

test("a name or group the host refuses rejects receive, and nothing is listed", async () => {
  const home = await freshHome();
  const service = await gang(home, "refused");
  await assert.rejects(service.receive(() => "x", { group: "" }), { reason: "invalid" });
  const asker = await gang(home, "app");
  assert.deepEqual((await asker.list()).map(c => c.name), []);
});

test("work is taken only by a receiver that asks for it, and the handler sees the mode", async () => {
  const home = await freshHome();
  const [reader, worker, asker] = await Promise.all(["reader", "worker", "app"].map(n => gang(home, n)));
  await reader?.receive(() => "read");
  await worker?.receive(question => question.mode, { work: true });
  assert.ok(asker);
  await assert.rejects(asker.ask("reader", "fix it", { mode: "work" }), { reason: "unsupported" });
  assert.deepEqual(await asker.ask("worker", "fix it", { mode: "work" }), { state: "answered", text: "work", shown: "yes" });
  assert.deepEqual(await asker.ask("worker", "look"), { state: "answered", text: "answer", shown: "yes" });
});

test("a saved question survives the asker's restart and runs once", async () => {
  const home = await freshHome();
  const service = await gang(home, "service");
  let runs = 0;
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await service.receive(async question => {
    runs++;
    await held;
    return "done: " + question.text;
  });
  const before = await gang(home, "app");
  const q = await before.question("service", "build it");
  const saved = JSON.stringify(q.save());
  await q.send();
  await before.close();

  const later = await gang(home, "app");
  const again = later.resume(JSON.parse(saved));
  await again.send();
  release();
  assert.deepEqual(await again.wait(), { state: "answered", text: "done: build it", shown: "yes" });
  assert.equal(runs, 1);
});

test("a response lost after the line went out is asked about, never sent as a new question", async () => {
  const home = await freshHome();
  const service = await gang(home, "service");
  let runs = 0;
  await service.receive(() => String(++runs));
  const asker = await gang(home, "app");
  const [contact] = await asker.list();
  const split = splitAddress(contact?.address ?? "");
  assert.ok(split);
  const routes = new MachineRoutes("app", home, () => {});
  await routes.refresh();
  const real = routes.route(split.route);
  const sent: unknown[] = [];
  const lossy: Route = {
    ...real,
    async call(body, options) {
      const result = await real.call(body, options);
      if (body.op !== "send") return result;
      sent.push(body.id);
      throw new NoAnswer("unknown");
    },
  };
  const q = new Question(newQuestion(contact?.address ?? "", "question", "count", {}), { route: async () => ({ route: lossy, address: split.address }) });
  await q.send();
  assert.deepEqual(await q.wait(), { state: "answered", text: "1", shown: "yes" });
  assert.deepEqual(sent, [q.id]);
  assert.equal(runs, 1);
});

test("null declines, a throw is unanswered, and a cancel ends the handler's signal", async () => {
  const home = await freshHome();
  const service = await gang(home, "service");
  const { promise: started, resolve: begin } = Promise.withResolvers<AbortSignal>();
  await service.receive((question, { signal }) => {
    if (question.text === "decline") return null;
    if (question.text === "fail") throw new Error("broken");
    begin(signal);
    return new Promise(resolve => signal.addEventListener("abort", () => resolve("too late"), { once: true }));
  });
  const asker = await gang(home, "app");
  assert.deepEqual(await asker.ask("service", "decline"), { state: "ended", reason: "declined", shown: "yes" });
  assert.deepEqual(await asker.ask("service", "fail"), { state: "ended", reason: "unanswered", shown: "yes" });
  const giveUp = new AbortController();
  const asked = asker.ask("service", "wait", { signal: giveUp.signal });
  const signal = await started;
  giveUp.abort();
  assert.deepEqual(await asked, { state: "ended", reason: "cancelled", shown: "yes" });
  assert.ok(signal.aborted);
});

test("wait ends by itself soon after the deadline when the receiver stays silent", async () => {
  const silent: Route = {
    id: "0".repeat(32), name: "silent", patienceMs: 6_000,
    // Written, as a real route writes the line, and then no answer.
    call: (body, options) => new Promise((_resolve, reject) => {
      JSON.stringify(body);
      setTimeout(() => reject(new NoAnswer("unknown")), options?.timeoutMs ?? 30_000);
    }),
  };
  const q = new Question(newQuestion("m." + "0".repeat(32) + ".x", "question", "hello?", { waitMs: 1_000 }), { route: async () => ({ route: silent, address: "x" }) });
  const began = Date.now();
  const outcome = await q.wait();
  assert.equal(outcome.state, "unknown");
  assert.ok(Date.now() - began < q.deadline - began + 7_000, "unknown about 5 s after the deadline");
});

test("a receiver away for a moment after the question went out is waited for within its patience", async () => {
  let misses = 0;
  const route: Route = { id: "0".repeat(32), name: "away", patienceMs: 6_000, call: async body => {
    JSON.stringify(body);
    const snapshot = { id: body.id, revision: 1, state: "open", shown: "yes", deadline: Date.now() + 60_000 };
    if (body.op === "send") return snapshot;
    if (misses++ < 2) throw new NoAnswer("no");
    return { ...snapshot, revision: 2, state: "answered", text: "back" };
  } };
  const q = new Question(newQuestion("m." + "0".repeat(32) + ".x", "question", "still there?", {}), { route: async () => ({ route, address: "x" }) });
  assert.deepEqual(await q.wait(), { state: "answered", text: "back", shown: "yes" });
});

test("waits that share one signal and each miss once leave no listener on it", async () => {
  const misses = new Set<unknown>();
  const route: Route = { id: "0".repeat(32), name: "away", patienceMs: 6_000, call: async body => {
    JSON.stringify(body);
    const snapshot = { id: body.id, revision: 1, state: "open", shown: "yes", deadline: Date.now() + 60_000 };
    if (body.op === "send") return snapshot;
    if (!misses.has(body.id)) {
      misses.add(body.id);
      throw new NoAnswer("no");
    }
    return { ...snapshot, revision: 2, state: "answered", text: "back" };
  } };
  const { signal } = new AbortController();
  await Promise.all(Array.from({ length: 5 }, async () => {
    const q = new Question(newQuestion("m." + "0".repeat(32) + ".x", "question", "still there?", {}), { route: async () => ({ route, address: "x" }) });
    assert.equal((await q.wait({ signal })).state, "answered");
  }));
  assert.equal(getEventListeners(signal, "abort").length, 0);
});

test("the age is read as the line is written, after a slow route", async () => {
  const ages: unknown[] = [];
  const route: Route = { id: "0".repeat(32), name: "slow", patienceMs: 6_000, call: async body => {
    ages.push(body.age);
    return { id: body.id, revision: 1, state: "answered", text: "ok", shown: "yes", deadline: Date.now() + 60_000 };
  } };
  const saved = newQuestion("m." + "0".repeat(32) + ".x", "question", "late?", {});
  // Measured here: a 300 ms timer may fire at 299 by Date.now().
  let waited = 0;
  const q = new Question(saved, { route: async () => {
    const began = Date.now();
    await new Promise(resolve => setTimeout(resolve, 300));
    waited = Date.now() - began;
    return { route, address: "x" };
  } });
  await q.send();
  assert.ok(typeof ages[0] === "number" && ages[0] >= waited);
});

test("a cancel before anything was written ends it here, and nothing is called", async () => {
  let calls = 0;
  const q = new Question(newQuestion("m." + "0".repeat(32) + ".x", "question", "never mind", {}), { route: async () => {
    calls++;
    throw new Error("not called");
  } });
  const ended = { state: "ended", reason: "cancelled", shown: "no" };
  assert.deepEqual(await q.wait({ signal: AbortSignal.abort() }), ended);
  assert.deepEqual(await q.send(), { ...await q.status(), state: "ended" });
  assert.deepEqual(await q.wait(), ended);
  assert.equal(calls, 0);
  const copy = new Question(newQuestion("m." + "0".repeat(32) + ".x", "question", "saved first", {}), { route: async () => {
    calls++;
    throw new NoAnswer("no");
  } });
  void copy.save();
  await assert.rejects(copy.cancel(), NoAnswer, "a saved copy may be sent elsewhere, so the host is asked");
  assert.equal(calls, 1);
  const resumed = new Question(q.save(), { route: async () => {
    calls++;
    throw new NoAnswer("no");
  } }, true);
  await assert.rejects(resumed.cancel(), NoAnswer);
  assert.equal(calls, 2, "a resumed question may have been sent by the run that saved it");
});

test("a question resumed after its deadline asks once, and never claims it was sent", async () => {
  const ops: unknown[] = [];
  const route: Route = { id: "0".repeat(32), name: "alive", patienceMs: 6_000, call: async body => {
    ops.push(body.op);
    return { error: { reason: "unavailable", message: "no such message" } };
  } };
  const saved = { ...newQuestion("m." + "0".repeat(32) + ".x", "question", "deploy?", { waitMs: 1_000 }), made: Date.now() - 60_000 };
  const outcome = await new Question(saved, { route: async () => ({ route, address: "x" }) }, true).wait();
  assert.deepEqual(outcome, { state: "unknown", message: "No answer by the deadline; if the question was sent before, the receiver may have read it." });
  assert.deepEqual(ops, ["status"]);
});

test("a resumed question whose receiver is gone may have been read, and says so", async () => {
  const home = await freshHome();
  const service = await gang(home, "service");
  await service.receive((_question, { signal }) => new Promise(resolve => signal.addEventListener("abort", () => resolve(null))));
  const asker = await gang(home, "app");
  const q = await asker.question("service", "are you there?");
  await q.send();
  const saved = JSON.parse(JSON.stringify(q.save()));
  assert.equal(saved.sent, true);
  await service.close();
  const outcome = await asker.resume(saved).wait();
  assert.deepEqual(outcome, { state: "unknown", message: "The receiver is gone. The question was sent before and may have been read." });
});

test("connect takes a home for tests, so the real one is never read", async () => {
  const home = await freshHome();
  await (await gang(home, "here")).receive(() => "from the test home");
  const g = await connect({ name: "app", home });
  gangs.push(g);
  assert.deepEqual(await g.ask("here", "hi"), { state: "answered", text: "from the test home", shown: "yes" });
});

test("send with a signal that is already aborted writes nothing", async () => {
  const home = await freshHome();
  let asked = 0;
  await (await gang(home, "service")).receive(() => {
    asked++;
    return "no";
  });
  const q = await (await gang(home, "app")).question("service", "never");
  await assert.rejects(q.send({ signal: AbortSignal.abort() }), NoAnswer);
  await assert.rejects(q.status(), { reason: "unavailable" });
  assert.equal(asked, 0);
});

test("asks that share one signal leave no listener on it", async () => {
  const home = await freshHome();
  await (await gang(home, "service")).receive(() => "yes");
  const asker = await gang(home, "app");
  const { signal } = new AbortController();
  for (let i = 0; i < 20; i++) {
    // oxlint-disable-next-line no-await-in-loop -- one after another, as a long-lived caller asks
    assert.equal((await asker.ask("service", "again?", { signal })).state, "answered");
  }
  assert.equal(getEventListeners(signal, "abort").length, 0);
});
