import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TeamAction } from "../plugin/types/index.d.ts";
import { Board } from "../src/team/board.ts";

// Local storage + graph microbenchmark, not the multi-worker endurance gate. Outside npm test, and slow (minutes):
// node test/team-load.ts
const root = mkdtempSync(join(tmpdir(), "sg-team-perf-"));
const cwd = mkdtempSync(join(root, "work-"));
const board = await Board.open(root, "bench", cwd, true);
let revision = 0;
function mutate(action: TeamAction) {
  const result = board.apply({ board: "bench", epoch: 1, revision, requestId: randomUUID(), action }, "user");
  revision = result.revision;
}

try {
  let edges = 0;
  for (let start = 1; start <= 1000; start += 50) {
    mutate({ op: "plan", tasks: Array.from({ length: 50 }, (_, n) => {
      const id = start + n;
      const depends = id <= 10 ? [] : Array.from({ length: id <= 60 ? 6 : 5 }, (_, i) => id - i - 1);
      edges += depends.length;
      return { title: "Task " + id, brief: "sample ".repeat(60), criteria: "check fixture", depends };
    }) });
  }
  assert.equal(edges, 5000);
  assert.equal(board.status("user").latest, 1010);
  for (let i = 0; i < 8990; i++) mutate({ op: "message", body: "fixture only" });
  assert.equal(board.status("user").latest, 10000);
  const base = process.memoryUsage().rss;
  const times: Record<string, number[]> = { list: [], detail: [], mutation: [], inbox: [] };
  let maxBytes = 0;
  let peak = base;
  for (let i = 0; i < 110; i++) {
    const calls = {
      list: () => board.view({ tab: "board", offset: i % 50 * 20 }, "user"),
      detail: () => board.view({ tab: "board", id: 10 }, "user"),
      mutation: () => mutate({ op: "edit", id: 1, patch: { brief: "edit " + i } }),
      inbox: () => board.view({ tab: "inbox" }, "claude"),
    };
    for (const [name, run] of Object.entries(calls)) {
      const start = performance.now();
      const data = JSON.stringify(run() ?? null);
      const elapsed = performance.now() - start;
      if (i >= 10) times[name].push(elapsed);
      maxBytes = Math.max(maxBytes, Buffer.byteLength(data));
    }
    peak = Math.max(peak, process.memoryUsage().rss);
  }
  for (const [name, values] of Object.entries(times)) {
    values.sort((a,b) => a - b);
    console.log(name, "p50/p95/peak (ms)", [values[49], values[94], values[99]].map(d => d.toFixed(2)));
  }
  console.log({ maxBytes, rssGrowthMiB: (peak - base) / 1048576, latest: board.status("user").latest });
  assert.ok(maxBytes <= 128 * 1024);
  assert.equal(board.status("user").latest, 10220);
  const inbox = board.view({ tab: "inbox", id: 1 }, "user").events;
  assert.equal(inbox.filter(e => !e.superseded).length, 1);
  assert.equal(inbox[0].generation, 111);
} finally {
  await board.close();
  rmSync(root, { recursive: true, force: true });
}
