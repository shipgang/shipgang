import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Board } from "../src/team/board.ts";

// Outside npm test, since fsync tail latency depends on the local disk: node test/team-contention.ts
const duration = 5000;
const name = "contention";
async function writer(root: string) {
  const board = await Board.open(root, name, root, true);
  try {
    const start = once(process, "message");
    process.send!("ready");
    const [until] = await start;
    let revision = 0;
    while (Date.now() < until) {
      const result = board.apply({ board: name, epoch: 1, revision, requestId: randomUUID(),
        action: revision ? { op: "edit", id: 1, patch: { title: String(revision) } }
          : { op: "plan", tasks: [{ title: "0" }] } }, "user");
      revision = result.revision;
    }
    process.send!(revision);
  } finally { await board.close(); }
}

async function measure() {
  const root = mkdtempSync(join(tmpdir(), "team-contention-"));
  const child = fork(import.meta.filename, [root]);
  const exit = once(child, "exit");
  let reader: Board | undefined;
  try {
    assert.equal((await Promise.race([once(child, "message"), exit]))[0], "ready");
    reader = await Board.open(root, name, root, false);
    assert.equal(reader.status("user").mode, "reader");
    const done = Promise.race([once(child, "message"), exit]);
    const until = Date.now() + duration;
    child.send(until);
    const times: number[] = [];
    let busy = 0, unsafe = 0, last = 0;
    while (Date.now() < until) {
      const start = performance.now();
      try {
        const page: ReturnType<Board["view"]> = reader.view({ tab: "board" }, "user");
        const revision: number = page.current!.revision;
        assert.ok(revision >= last);
        if (revision) assert.equal(page.tasks[0].title, String(revision - 1));
        last = revision;
      } catch (error) {
        if (error instanceof Error && error.message.includes("database is locked")) busy++;
        else if (error instanceof Error && error.message.startsWith("UNSAFE:")) unsafe++;
        else throw error;
      }
      times.push(performance.now() - start);
    }
    const [writes] = await done;
    assert.deepEqual(await exit, [0, null]);
    times.sort((a,b) => a - b);
    console.log({ writes, reads: times.length, busy, unsafe, p95ms: times[Math.floor(times.length * 0.95)] });
    assert.ok(writes > 0 && last > 0);
    assert.equal(reader.status("user").revision, writes);
    assert.equal(unsafe, 0);
    assert.equal(busy, 0);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit;
    await reader?.close();
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.send) await writer(process.argv[2]);
else await measure();
