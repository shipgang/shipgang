// A relay whose clock differs from the machines': both sides time a message from leftMs, not from the relay's deadline.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { dir, freshLine, fullName, gang, machine, ready, startRelay } from "./relay-fixture.ts";

const HOUR = 3_600_000;

async function relayOff(t: TestContext, shiftMs: number) {
  const stateFile = join(mkdtempSync(join(dir, "clock-")), "relay.json");
  const moved = "data:text/javascript," + encodeURIComponent("const now = Date.now; Date.now = () => now() + " + shiftMs + ";");
  const proc = startRelay(stateFile, ["--import", moved]);
  t.after(() => proc.kill());
  const line = await ready(proc, stateFile);
  return { line, next: () => freshLine(stateFile) };
}

test("with the relay's clock an hour behind, the receiver still claims and the asker waits for the answer", async t => {
  const relay = await relayOff(t, -HOUR);
  const service = await gang("behind", machine(false), relay.line);
  await service.receive(q => "yes: " + q.text, { machines: true });
  const asker = await gang("asker", machine(false), relay.next());
  assert.deepEqual(await asker.ask(await fullName(asker, "behind"), "ready?", { waitMs: 60_000 }), { state: "answered", text: "yes: ready?", shown: "yes" });
});

test("with the relay's clock an hour ahead, the handler is stopped at the deadline, not an hour later", async t => {
  const relay = await relayOff(t, HOUR);
  const service = await gang("ahead", machine(false), relay.line);
  const stopped = Promise.withResolvers<number>();
  await service.receive((_q, { signal }) => new Promise(resolve => signal.addEventListener("abort", () => { stopped.resolve(Date.now()); resolve(null); })), { machines: true });
  const asker = await gang("asker", machine(false), relay.next());
  const began = Date.now();
  const outcome = await asker.ask(await fullName(asker, "ahead"), "slow?", { waitMs: 2_000 });
  assert.equal(outcome.state, "ended");
  // The handler's own clock starts when the question arrives, so the asker can hear of the end first.
  const at = await Promise.race([stopped.promise, sleep(10_000, undefined, { ref: false })]);
  assert.ok(at !== undefined, "the handler's signal did not end within 10 s of the deadline");
  assert.ok(at - began >= 1_900, "the handler was stopped after " + (at - began) + " ms");
});
