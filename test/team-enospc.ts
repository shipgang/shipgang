import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statfsSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ActiveRun } from "../src/mcp/team-run.ts";
import type { Session } from "../src/session.ts";
import { Board } from "../src/team/board.ts";
import type { TeamResult, TeamRun } from "../plugin/types/index.d.ts";

// Opt-in, outside npm test: fills a private 1 MiB tmpfs, never a bind mount, volume or host temp directory. From the
// repository root:
//   tar -cf - package.json src/team src/platform/lock.ts src/platform/errno.ts src/messaging/home.ts src/mcp/team-run.ts test/team-enospc.ts |
//     docker run --rm -i --pull=never --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges \
//       --user=1000:1000 --tmpfs /tmp:rw,nosuid,nodev,size=16m,mode=1777 \
//       --tmpfs /team-enospc:rw,nosuid,nodev,size=1m,uid=1000,gid=1000,mode=0700 \
//       node:22.18.0-bookworm-slim sh -ec 'cd /tmp; tar -xf -; node --test test/team-enospc.ts'
const mount = "/team-enospc";
const capacity = 1024 * 1024;
const sqliteFull = { errcode: 13 };

function isolatedRoot() {
  assert.equal(process.platform, "linux");
  assert.match(readFileSync("/proc/self/mounts", "utf8"), /^tmpfs \/team-enospc tmpfs /m);
  const { blocks, bsize } = statfsSync(mount);
  assert.equal(blocks * bsize, capacity);
  assert.deepEqual(readdirSync(mount), []);
  return mkdtempSync(join(mount, "home-"));
}

function withoutSpace(root: string, check: () => void) {
  const path = join(root, "reserve");
  assert.throws(() => writeFileSync(path, Buffer.alloc(capacity), { flag: "wx" }), { code: "ENOSPC" });
  try {
    assert.equal(statfsSync(root).bavail, 0);
    check();
  } finally { unlinkSync(path); }
}

for (const recover of [false, true]) {
  test("full tmpfs: rollback dispatch and " + (recover ? "quarantine interrupted work on takeover" : "retain output until Close"), async t => {
    const root = isolatedRoot();
    let board: Board;
    t.after(async () => {
      try { await board?.close(); }
      finally { rmSync(root, { recursive: true, force: true }); }
    });
    board = await Board.open(root, "trial", root, true);
    const instance = randomUUID();
    const status = () => board.status("user");
    const detail = (id = 1) => board.view({ tab: "board", id }, "user");
    board.apply({ ...status(), requestId: randomUUID(), action: { op: "plan", tasks: [
      { title: "root", brief: "check" }, { title: "child", depends: [1] },
    ] } }, "user");
    board.apply({ ...status(), requestId: randomUUID(), action: { op: "assign", id: 1, instance } }, "user");
    const before = status();
    const task = detail().tasks[0];
    const run: TeamRun = { id: 1, instance, promptId: randomUUID(), epoch: before.epoch, generation: task.generation,
      agent: "fixture", policy: "ask", attempt: 1, deadline: Date.now() + 60_000, transcript: "fixture",
      batch: { id: randomUUID(), ordinal: 1, digest: "fixture", limit: 1 } };
    const dispatch = () => board.dispatch({ ...before, op: "dispatch", id: 1, instance, offer: randomUUID(),
      promptHash: "fixture", generation: task.generation, taskRevision: task.revision }, run);
    withoutSpace(root, () => assert.throws(dispatch, sqliteFull));
    assert.deepEqual(status(), before);
    assert.equal(detail().run, undefined);
    dispatch();
    const running = status();
    const calls: string[] = [];
    let finish!: (result: TeamResult) => void;
    const session = {
      sendTeam(_text: string, _id: string, done: typeof finish) { calls.push("send"); finish = done; },
      releaseTeam() { calls.push("drain"); },
    } as unknown as Session;
    const commits = t.mock.method(board, "complete");
    const active = new ActiveRun(run, session, board, () => calls.push("release"), () => calls.push("halt"));
    active.start("fixture");
    const result = { text: "verified".repeat(3000), truncated: false, stop: "end_turn" };
    withoutSpace(root, () => {
      finish(result);
      assert.equal(active.describe().state, "quarantined");
      assert.throws(() => active.beforeClose(), /STORAGE/);
    });
    assert.deepEqual(commits.mock.calls.map(call => (call.error as { errcode?: number })?.errcode),
      [sqliteFull.errcode, sqliteFull.errcode]);
    assert.deepEqual(status(), running);
    assert.equal(detail().run?.result, undefined);
    if (!recover) {
      active.beforeClose();
      active.beforeClose();
      assert.equal(commits.mock.calls.length, 3);
      assert.equal(status().latest, running.latest + 1);
    }
    await board.close();
    board = await Board.open(root, "trial", root, false);
    const pending = status();
    withoutSpace(root, () => assert.throws(() => board.confirm(pending), sqliteFull));
    assert.deepEqual(status(), pending);
    board.confirm(pending);
    assert.equal(status().epoch, before.epoch + 1);
    assert.equal(detail().tasks[0].state, recover ? "unknown" : "in_review");
    assert.equal(detail().run?.result?.text, recover ? undefined : result.text);
    assert.equal(detail(2).tasks[0].state, "waiting");
    assert.deepEqual(calls, ["send", "halt"]);
    await board.close();
    const db = new DatabaseSync(join(root, "teams", "trial", "board.sqlite"), { readOnly: true });
    try {
      assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
      assert.equal(db.prepare("PRAGMA foreign_key_check").get(), undefined);
      assert.equal(db.prepare("SELECT count(*) AS n FROM attempts").get()?.n, 1);
      assert.equal(db.prepare("SELECT revision FROM requests WHERE actor='batch' AND request=?").get(run.batch!.id)?.revision, 1);
    } finally { db.close(); }
  });
}
