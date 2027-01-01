// What a host's timing can and cannot do to wait().
import { test } from "node:test";
import assert from "node:assert/strict";
import { type Route } from "../src/routes.ts";
import { newQuestion, Question } from "../src/question.ts";

test("a host that keeps a question open past its deadline, answering at once, is paced and cannot keep wait going", async () => {
  let looks = 0;
  const route: Route = { id: "0".repeat(32), name: "stuck", patienceMs: 6_000, call: async body => {
    // Serialized as a route writes it, which reads age and so marks the question sent.
    JSON.stringify(body);
    looks++;
    // As a network would, so a test timeout can end a wait that never does.
    await new Promise(resolve => setImmediate(resolve));
    return { id: body.id, revision: 1, state: looks % 2 ? "open" : "x-working", shown: "yes", deadline: Date.now() + 60_000, leftMs: 0 };
  } };
  const q = new Question(newQuestion("m." + "0".repeat(32) + ".x", "question", "still going?", {}), { route: async () => ({ route, address: "x" }) });
  const began = performance.now();
  assert.equal((await q.wait()).state, "unknown");
  assert.ok(performance.now() - began < 7_000, "it ends a few seconds after the first leftMs ran out");
  assert.ok(looks <= 12, "asked " + looks + " times in about 5 s");
});

test("a host that gives more time than the asker's waitMs is not waited for past it, resumed or not", async () => {
  const route: Route = { id: "0".repeat(32), name: "generous", patienceMs: 6_000, call: async body => {
    // Serialized as a route writes it, which reads age and so marks the question sent.
    JSON.stringify(body);
    await new Promise(resolve => setImmediate(resolve));
    return { id: body.id, revision: 1, state: "open", shown: "yes", deadline: Date.now() + 1e9, leftMs: 1e9 };
  } };
  const to = "m." + "0".repeat(32) + ".x";
  const fresh = new Question(newQuestion(to, "question", "quick?", { waitMs: 1_000 }), { route: async () => ({ route, address: "x" }) });
  const saved = { ...newQuestion(to, "question", "resumed?", { waitMs: 2_000 }), made: Date.now() - 1_500, sent: true as const };
  const resumed = new Question(saved, { route: async () => ({ route, address: "x" }) }, true);
  const began = performance.now();
  const [a, b] = await Promise.all([fresh.wait(), resumed.wait()]);
  assert.deepEqual([a.state, b.state], ["unknown", "unknown"]);
  assert.ok(performance.now() - began < 8_000, "both end a few seconds after their own waitMs");
});
