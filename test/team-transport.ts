// Outside npm test. node test/team-transport.ts runs the full 40 rounds (about ten minutes); --smoke is a short wiring
// check. Run the file directly: under node --test the flag can be lost and the full workload runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { TeamClaim } from "../plugin/types/index.d.ts";
import { teamPool } from "./team-pool.ts";

const smoke = process.argv.includes("--smoke");
const rounds = smoke ? 2 : 40;
const interval = smoke ? 0 : 15_000;
const now = () => performance.now();

function stats(times: number[]) {
  const sorted = times.toSorted((a, b) => a - b);
  const at = (p: number) => sorted[Math.ceil(sorted.length * p) - 1];
  return { n: times.length, p50: at(.5), p95: at(.95), peak: at(1) };
}

test("sustained Team ACP and worker MCP transport", { timeout: 720_000 }, async t => {
  const { a, view, round, teardown } = await teamPool(t, true);
  const reads: number[] = [], replies: number[] = [];
  let turns = 0, revoked = 0;
  const started = now();
  for (let i = 0; i < rounds; i++) {
    const result = await round(async step => {
      const until = started + (i + (step + 1) / 6) * interval;
      do {
        const before = now();
        const page = await view();
        reads.push(now() - before);
        assert.equal(page.current.attention, 12);
        assert.equal(page.pool.rows.length, 12);
        if (now() >= until) break;
        await delay(Math.min(500, until - now()));
      } while (now() < until);
    });
    replies.push(result.replyMs);
    const { claims }: { claims: TeamClaim[] } = await a.call("team_read", { tab: "claims" });
    assert.equal(claims.length, 12);
    assert.equal(new Set(claims.map(c => c.id)).size, 12);
    for (const { claim, version, stale, id } of claims) {
      assert.ok(stale && id > turns && id <= result.completed);
      await a.control({ ...await a.ref(), op: "apply", requestId: randomUUID(),
        action: { op: "revoke_claim", claim, version, reason: "Fixture result collected" } });
      revoked++;
    }
    turns = result.completed;
    const end = started + (i + 1) * interval;
    while (now() < end) await delay(Math.ceil(end - now()));
  }
  const elapsed = now() - started;
  const stop = now();
  assert.deepEqual((await a.call("team_read", { tab: "claims" })).claims, []);
  await teardown();
  const read = stats(reads), replyToIdle = stats(replies);
  console.log({ smoke, rounds, elapsed, turns, privateReplies: turns * 4, revoked, read, replyToIdle, detachAndReopen: now() - stop });
  assert.equal(turns, rounds * 12);
  assert.equal(revoked, turns);
  assert.ok(smoke || (elapsed >= 600_000 && elapsed <= 660_000), "transport duration outside scheduled window");
  assert.ok(read.p95 <= 250, "worker roster read p95 exceeded 250 ms");
  assert.ok(replyToIdle.peak <= 5000, "answering all 12 workers took longer than 5 s");
});
