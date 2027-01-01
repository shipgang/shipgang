// Pairing as an app meets it: asked once, shared, ended by close, and asked again only by a send.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { openGang, type Gang } from "../src/gang.ts";
import { createHost } from "../src/host.ts";
import type { Pairings, PairStore, ServeOptions } from "../src/local-server.ts";
import { Collector, type Handler } from "../src/receive.ts";
import { NoAnswer } from "../src/protocol.ts";
import { MachineRoutes } from "../src/routes.ts";
import { freshHome, removeHomes, serving, viaHost } from "./support.ts";

const gangs: Gang[] = [];
const stops: (() => Promise<void>)[] = [];
// The gangs close before their homes go.
after(async () => {
  await Promise.all([...gangs.map(g => g.close()), ...stops.map(stop => stop())]);
  await removeHomes();
});

async function gang(home: string, name: string, onPair: Parameters<typeof openGang>[0]["onPair"] = () => {}) {
  const g = await openGang({ name, onPair }, home);
  gangs.push(g);
  return g;
}

// "guarded" asks each app to pair; its pairings are kept here, so a test can revoke the one it made.
async function guarded(home: string, approve: ServeOptions["approve"], handler: Handler = () => "yes") {
  let kept: Pairings | undefined;
  const pairings: PairStore = { load: async () => kept, save: async saved => {
    kept = saved;
  } };
  const host = await createHost({ name: "guarded", access: "pair" });
  const { server, stop } = await serving(host, home, { pairings, ...approve && { approve } });
  const collector = new Collector(viaHost(host, { from: "self", name: "guarded" }), "guarded", handler);
  await collector.start();
  stops.push(async () => {
    await collector.close();
    await stop();
  });
  return async () => {
    const [key] = kept?.keys ?? [];
    assert.ok(key);
    await server.unpair(key.keyHash);
  };
}

async function until(check: () => boolean) {
  const end = Date.now() + 5_000;
  while (!check()) {
    assert.ok(Date.now() < end, "timed out");
    // oxlint-disable-next-line no-await-in-loop -- polling the receiver's side is the point
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

function counted() {
  const asked = { count: 0 };
  const approve = async () => {
    asked.count++;
    return true;
  };
  return { asked, approve };
}

test("a receiver that asks for pairing: ask pairs by itself and gives the same code to onPair", async () => {
  const home = await freshHome();
  const shownThere: string[] = [];
  await guarded(home, async ({ code }) => {
    shownThere.push(code);
    return true;
  }, () => "allowed and answered");
  const shownHere: string[] = [];
  const asker = await gang(home, "app", ({ code }) => void shownHere.push(code));
  assert.deepEqual((await asker.list()).map(c => c.note), ["asks to pair first"]);
  assert.deepEqual(await asker.ask("guarded", "hi"), { state: "answered", text: "allowed and answered", shown: "yes" });
  assert.equal(shownHere.length, 1);
  assert.deepEqual(shownHere, shownThere);
});

test("ask stops at once while the person is asked to pair, with nothing sent", async () => {
  const home = await freshHome();
  let decide: ((allowed: boolean) => void) | undefined;
  await guarded(home, () => new Promise<boolean>(resolve => {
    decide = resolve;
  }));
  stops.push(async () => decide?.(false));
  const giveUp = new AbortController();
  const asker = await gang(home, "app", () => setTimeout(() => giveUp.abort(), 100));
  const began = Date.now();
  assert.deepEqual(await asker.ask("guarded", "hi", { signal: giveUp.signal }), { state: "ended", reason: "cancelled", shown: "no" });
  assert.ok(Date.now() - began < 2_000);
});

test("paired says whether the app may ask now, and a revoked key comes back as asking to pair", async () => {
  const home = await freshHome();
  const revoke = await guarded(home, async () => true);
  const asker = await gang(home, "app");
  assert.deepEqual((await asker.list()).map(c => c.paired), [false]);
  await asker.ask("guarded", "hi");
  assert.deepEqual((await asker.list()).map(c => c.paired), [true]);
  await revoke();
  assert.deepEqual((await asker.list()).map(c => [c.note, c.paired]), [["asks to pair first", false]]);
  assert.equal((await asker.ask("guarded", "again")).state, "answered", "pairing again needs no key file deleted by hand");
});

test("close ends a pairing that waits for the person", async () => {
  const home = await freshHome();
  const asking = Promise.withResolvers<void>();
  const hungUp = Promise.withResolvers<void>();
  await guarded(home, ({ signal }) => new Promise<boolean>(resolve => {
    asking.resolve();
    signal.addEventListener("abort", () => {
      hungUp.resolve();
      resolve(false);
    }, { once: true });
  }));
  const asker = await openGang({ name: "app", onPair: () => {} }, home);
  const asked = asker.ask("guarded", "hi");
  await asking.promise;
  await asker.close();
  await assert.rejects(asked, { reason: "unavailable", message: /closed while the person was asked to pair/ });
  await hungUp.promise;
});

test("a process that holds a revoked key leaves the key another process of the app paired since", async () => {
  const home = await freshHome();
  const { asked, approve } = counted();
  const revoke = await guarded(home, approve);
  const q = await (await gang(home, "app")).question("guarded", "hi");
  await q.send();
  await revoke();
  const second = await gang(home, "app");
  assert.equal((await second.ask("guarded", "again")).state, "answered");
  await q.status().catch(() => {});
  assert.equal(asked.count, 2, "the person is not asked again for a key that still works");
  assert.deepEqual((await second.list()).map(c => c.paired), [true]);
});

test("asks at once to a receiver that asks for pairing share one pairing, and a caller that stops ends only its own wait", async () => {
  const home = await freshHome();
  const { asked, approve } = counted();
  await guarded(home, async request => {
    await new Promise(resolve => setTimeout(resolve, 300));
    return approve(request);
  });
  const asker = await gang(home, "app");
  const giveUp = new AbortController();
  const asks = [asker.ask("guarded", "one"), asker.ask("guarded", "two"), asker.ask("guarded", "stops", { signal: giveUp.signal })];
  setTimeout(() => giveUp.abort(), 100);
  const [one, two, stopped] = await Promise.all(asks);
  assert.deepEqual([one?.state, two?.state, stopped], ["answered", "answered", { state: "ended", reason: "cancelled", shown: "no" }]);
  assert.equal(asked.count, 1);
});

test("only a send asks the person to pair: a status refused after a revoke ends at once", async () => {
  const home = await freshHome();
  const { asked, approve } = counted();
  const revoke = await guarded(home, approve, (_q, { signal }) => new Promise(resolve => signal.addEventListener("abort", () => resolve(null))));
  const q = await (await gang(home, "app")).question("guarded", "hi");
  await q.send();
  await revoke();
  const began = Date.now();
  await assert.rejects(q.status(), { reason: "denied" });
  await assert.rejects(q.cancel(), { reason: "denied" });
  assert.equal(asked.count, 1, "nobody asked for this pairing");
  assert.ok(Date.now() - began < 2_000);
});

test("a caller already stopped raises no request, and the last caller to stop ends the one it waited for", async () => {
  const home = await freshHome();
  const { asked } = counted();
  const hungUp = Promise.withResolvers<void>();
  await guarded(home, ({ signal }) => {
    asked.count++;
    return new Promise<boolean>(resolve => signal.addEventListener("abort", () => {
      hungUp.resolve();
      resolve(false);
    }, { once: true }));
  });
  const asker = await gang(home, "app");
  const cancelled = { state: "ended", reason: "cancelled", shown: "no" };
  assert.deepEqual(await asker.ask("guarded", "never", { signal: AbortSignal.abort() }), cancelled);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(asked.count, 0, "nobody waits for this request");
  const [one, two] = [new AbortController(), new AbortController()];
  const asks = [asker.ask("guarded", "one", { signal: one.signal }), asker.ask("guarded", "two", { signal: two.signal })];
  await until(() => asked.count === 1);
  one.abort();
  await new Promise(resolve => setTimeout(resolve, 300));
  let ended = false;
  void hungUp.promise.then(() => (ended = true));
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(ended, false, "the other caller still waits");
  two.abort();
  assert.deepEqual(await Promise.all(asks), [cancelled, cancelled]);
  await Promise.race([hungUp.promise, new Promise((_resolve, reject) => setTimeout(() => reject(new Error("the request outlived its last caller")), 2_000))]);
});

test("a pairing asked for right after the last caller stopped is a new one, not the stopped one", async () => {
  const home = await freshHome();
  const { asked } = counted();
  await guarded(home, ({ signal }) => {
    asked.count++;
    if (asked.count > 1) return Promise.resolve(true);
    return new Promise<boolean>(resolve => signal.addEventListener("abort", () => resolve(false), { once: true }));
  });
  const routes = new MachineRoutes("app", home, () => {});
  const [receiver] = await routes.refresh();
  assert.ok(receiver);
  const giveUp = new AbortController();
  const first = routes.pair(receiver, giveUp.signal);
  // Asked for in the first tick after the last caller stopped, while the stopped request is still winding down.
  const second = first.then(() => assert.fail("the first caller stopped"), (e: unknown) => {
    assert.ok(e instanceof NoAnswer);
    return routes.pair(receiver);
  });
  await until(() => asked.count === 1);
  giveUp.abort();
  await second;
  assert.equal(asked.count, 2);
  routes.close();
});

test("a receiver that asked nobody about a pairing says busy with its reason, not that the person refused", async () => {
  const home = await freshHome();
  await guarded(home, async () => ({ busy: "another app waits for the person here" }));
  const asker = await gang(home, "app");
  await assert.rejects(asker.ask("guarded", "hi"), { reason: "busy", message: "another app waits for the person here" });
});
