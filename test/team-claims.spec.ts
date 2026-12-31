import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ClaimAction, TeamActor, TeamRun, TeamTask } from "../plugin/types/index.d.ts";
import { applyClaim, ClaimConflict, listClaims, staleClaims } from "../src/team/claims.ts";
import { initialize, Journal, metadata, PAGE_SIZE, readEvents, saveTasks } from "../src/team/journal.ts";
import { dispatch } from "../src/team/attempts.ts";
import { workerCall } from "../src/team/worker-ops.ts";

async function setup(t: TestContext, taskCount = 2) {
  const { DatabaseSync } = await import("node:sqlite");
  const root = mkdtempSync(join(tmpdir(), "team-claims-"));
  const file = join(root, "board.sqlite");
  const db = new DatabaseSync(file);
  t.after(() => { db.close(); rmSync(root, { force: true, recursive: true }); });
  mkdirSync(join(root, "work"));
  const cwd = realpathSync(join(root, "work"));
  const stat = statSync(cwd, { bigint: true });
  initialize(db, "trial", cwd, stat.dev + ":" + stat.ino);
  db.exec("UPDATE meta SET revision=1");
  const meta = metadata(db);
  const tasks: TeamTask[] = Array.from({ length: taskCount }, (_, i) => ({ id: i + 1, title: "task", brief: "brief", criteria: "", owner: "",
    priority: 0, depends: [], state: "ready", revision: 1, generation: 1, attempt: 0, reason: "", evidence: "",
    missing: [], assignee: randomUUID() }));
  saveTasks(db, tasks, 1);
  const list = (offset = 0, id?: number) => listClaims(db, meta, offset, id);
  const apply = (action: ClaimAction, actor: TeamActor | TeamRun = "user") => {
    const journal = new Journal(db, typeof actor === "string" ? actor : "team", 2, randomUUID());
    db.exec("BEGIN IMMEDIATE");
    try {
      applyClaim(db, meta, journal, actor, action);
      db.exec("COMMIT");
    } catch (error) {
      db.exec(error instanceof ClaimConflict ? "COMMIT" : "ROLLBACK");
      throw error;
    }
  };
  const claim = (paths: string[], id = 1, actor: TeamActor | TeamRun = "user") => apply({ op: "claim", id, paths }, actor);
  const start = (id: number): TeamRun => {
    const run: TeamRun = { id, mcp: true, epoch: meta.epoch, attempt: 1, instance: tasks[id - 1].assignee!, generation: 1, promptId: randomUUID(),
      transcript: "local", deadline: Date.now() + 60_000, policy: "test", agent: "fake" };
    dispatch(db, meta, { ...meta, ...run, op: "dispatch", taskRevision: 1, offer: "checked", promptHash: "checked" }, run);
    return run;
  };
  return { DatabaseSync, db, cwd, file, meta, list, apply, claim, start };
}

test("directory and descendant claims conflict in either order; a multi-path failure owns nothing", async t => {
  const { db, claim, list, start } = await setup(t);
  claim(["./src//deep/./secret.ts", "lib/"]);
  assert.deepEqual(list()[0].paths, ["src/deep/secret.ts", "lib"]);
  for (const path of ["src/deep", "src", "lib/new/file", "src/deep/secret.ts"]) {
    assert.throws(() => claim(["free", path], 2, "claude"), /CLAIM_CONFLICT: claim #\d+ by user on task #1/);
  }
  assert.equal(list().length, 1);
  claim(["src2", "free", "library", "src/deep/secret.tsx"], 2, "claude");
  assert.equal(list().length, 2);
  assert.throws(() => claim(["foo", "./foo/bar"]), /INVALID_PATH/);
  assert.throws(() => claim(["other"], 99), /MISSING/);
  assert.equal(readEvents(db, {}).filter(e => e.kind === "claim.conflict").length, 4);
  assert.doesNotMatch(JSON.stringify(readEvents(db, {})), /secret/);
  start(2);
  assert.equal(list(0, 2)[0].stale, true);
});

test("canonicalize in-tree links, including absent suffixes; compare existing and absent case per filesystem", async t => {
  const { cwd, claim, list } = await setup(t);
  mkdirSync(join(cwd, "Real"));
  writeFileSync(join(cwd, "Real", "File"), "");
  symlinkSync("Real", join(cwd, "alias"));
  symlinkSync("alias/File", join(cwd, "leaf"));
  claim(["leaf", "alias/Future/file"]);
  assert.deepEqual(list()[0].paths, ["Real/File", "Real/Future/file"]);
  assert.throws(() => claim(["Real/File"]), ClaimConflict);
  assert.throws(() => claim(["Real/Future"]), ClaimConflict);
  assert.equal(existsSync(join(cwd, "Real", "Future")), false);
  for (const path of ["real/file", "REAL/FUTURE/File"]) {
    if (existsSync(join(cwd, "real"))) assert.throws(() => claim([path]), ClaimConflict);
    else claim([path]);
  }
});

test("reject escapes, ambiguous links, malformed names and excess path work before writing", async t => {
  const { db, cwd, claim, list } = await setup(t);
  mkdirSync(cwd + "-sibling");
  symlinkSync(cwd + "-sibling", join(cwd, "escape"));
  symlinkSync("missing", join(cwd, "dangling"));
  symlinkSync("loop", join(cwd, "loop"));
  writeFileSync(join(cwd, "target"), "");
  writeFileSync(join(cwd, "file"), "");
  linkSync(join(cwd, "target"), join(cwd, "hardlink"));
  symlinkSync("hardlink", join(cwd, "indirect"));
  for (const path of ["", " ", ".", "..", "../outside", "file/child", "a/../../other", "escape", "escape/new",
    "loop", "dangling", "dangling/new", "target", "hardlink", "indirect", "/absolute", "C:/other", "a\\b", "a\0b",
    "a\nb", "a\u202eb", "x\ud800", "x".repeat(256), "x/".repeat(33) + "z"]) {
    assert.throws(() => claim(["safe", path]), /INVALID_PATH/);
  }
  assert.throws(() => claim([]), /INVALID_PATH/);
  assert.throws(() => claim(Array.from({ length: 9 }, (_, i) => String(i))), /INVALID_PATH/);
  assert.throws(() => claim(Array.from({ length: 8 }, (_, i) => String(i) + "/" + "a".repeat(254))), /SIZE/);
  assert.deepEqual(list(), []);
  assert.deepEqual(readEvents(db, {}), []);
});

test("revalidate a previously absent ancestor; changed targets require reconciliation", async t => {
  const { cwd, claim, list, apply } = await setup(t);
  claim(["new/path"]);
  const { claim: id, version } = list()[0];
  mkdirSync(join(cwd, "other"));
  symlinkSync("other", join(cwd, "new"));
  assert.equal(list()[0].stale, true);
  assert.throws(() => claim(["other/path"]), ClaimConflict);
  claim(["unrelated"]);
  assert.throws(() => apply({ op: "renew_claim", claim: id, version }), /STALE/);
  apply({ op: "release_claim", claim: id, version });
  claim(["new/path"]);
  unlinkSync(join(cwd, "new"));
  mkdirSync(join(cwd, "redirect"));
  symlinkSync("redirect", join(cwd, "new"));
  assert.throws(() => claim(["redirect/path"]), /CLAIM_CONFLICT: claim #\d+ by user on task #1 overlaps. STALE/);
  assert.throws(() => claim(["other/path"]), ClaimConflict);
  assert.throws(() => claim(["new"]), ClaimConflict);
  claim(["redirect/sibling"]);
});

test("one unverifiable source does not hide other redirects or poison unrelated claims", async t => {
  const { cwd, list, claim, apply } = await setup(t);
  for (const dir of ["links", "before", "after", "moved"]) mkdirSync(join(cwd, dir));
  writeFileSync(join(cwd, "locked"), "");
  symlinkSync("../before", join(cwd, "links", "alias"));
  claim(["locked", "escaping/file", "./links//alias/./future", "unchanged"]);
  const [original] = list();
  linkSync(join(cwd, "locked"), join(cwd, "hard"));
  assert.equal(list()[0].stale, true);
  claim(["free"], 2);
  symlinkSync("..", join(cwd, "escaping"));
  unlinkSync(join(cwd, "links", "alias"));
  symlinkSync("../after", join(cwd, "links", "alias"));
  symlinkSync("../moved", join(cwd, "before", "future"));
  claim(["free2", "after/sibling"], 2);
  assert.deepEqual(list(0, 1), [{ ...original, stale: true }]);
  for (const path of ["links", "before", "after/future/child", "moved", "unchanged"]) {
    assert.throws(() => claim([path], 2), ClaimConflict);
  }
  for (const path of ["locked", "hard", "escaping/file"]) assert.throws(() => claim([path]), /INVALID_PATH/);
  const ref = { claim: original.claim, version: original.version };
  assert.throws(() => apply({ op: "renew_claim", ...ref }), /STALE/);
  apply({ op: "release_claim", ...ref });
  claim(["after/future", "moved"]);
});

test("an escaping symlink alone is stale but its source directory stays reserved", async t => {
  const { cwd, list, claim } = await setup(t);
  mkdirSync(join(cwd, "dir"));
  claim(["dir/missing/file"]);
  symlinkSync("../..", join(cwd, "dir", "missing"));
  assert.equal(list()[0].stale, true);
  claim(["dir/unrelated"]);
  assert.throws(() => claim(["dir"]), ClaimConflict);
});

test("versioned owner renew/release, stale expiry, user-only reasoned revoke and sanitized audit", async t => {
  const { db, claim, list, apply } = await setup(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  claim(["private-path"], 1, "claude");
  const first = list()[0];
  assert.equal(first.version, 1);
  assert.equal(first.stale, false);
  const ref = { claim: first.claim, version: 1 };
  for (const op of ["renew_claim", "release_claim"] as const) assert.throws(() => apply({ op, ...ref }), /FORBIDDEN/);
  now++;
  apply({ op: "renew_claim", ...ref }, "claude");
  assert.throws(() => apply({ op: "release_claim", ...ref }, "claude"), /STALE/);
  const renewed = list()[0];
  assert.equal(renewed.version, 2);
  assert.ok(renewed.expires > first.expires);
  now = renewed.expires;
  assert.equal(list()[0].stale, true);
  assert.throws(() => claim(["private-path"]), ClaimConflict);
  ref.version++;
  assert.throws(() => apply({ op: "renew_claim", ...ref }, "claude"), /STALE/);
  const revoke = { op: "revoke_claim", ...ref, reason: "secret rationale" } as const;
  assert.throws(() => apply(revoke, "claude"), /FORBIDDEN/);
  for (const reason of [" ", "\u200b", "x".repeat(513)]) assert.throws(() => apply({ ...revoke, reason }), /REASON_REQUIRED/);
  apply(revoke);
  assert.throws(() => apply(revoke), /STALE/);
  assert.equal(db.prepare("SELECT reason FROM claims WHERE claim=?").get(first.claim)?.reason, revoke.reason);
  assert.deepEqual(list(), []);
  claim(["private-path"]);
  const [next] = list();
  assert.notEqual(next.claim, first.claim);
  apply({ op: "release_claim", claim: next.claim, version: next.version });
  const feed = readEvents(db, {});
  assert.deepEqual(feed.map(e => e.kind), ["claim.released", "claim.acquired", "claim.revoked", "claim.conflict", "claim.renewed", "claim.acquired"]);
  assert.doesNotMatch(JSON.stringify(feed), /private-path|secret rationale/);
});

test("worker binding must match task, active attempt and prompt for acquisition, renewal and release", async t => {
  const { db, claim, list, start, apply } = await setup(t);
  const run = start(1);
  const other = start(2);
  assert.throws(() => claim(["a"], 2, run), /STALE/);
  claim(["a"], 1, run);
  claim(["b"], 2, other);
  claim(["c"], 1, "claude");
  const [personal, worker] = list(0, 1);
  assert.deepEqual([worker.instance, worker.owner, worker.attempt], [run.instance, "team", run.attempt]);
  const ref = { claim: worker.claim, version: worker.version };
  for (const patch of [{ id: 2 }, { attempt: 2 }, { epoch: 2 }, { generation: 2 }, { promptId: "wrong" },
    { instance: "wrong" }, { deadline: 0 }, { mcp: undefined }, other]) {
    const wrong = { ...run, ...patch };
    assert.throws(() => claim(["fail"], 1, wrong), /STALE/);
    for (const op of ["renew_claim", "release_claim"] as const) assert.throws(() => apply({ op, ...ref }, wrong), /STALE/);
  }
  assert.throws(() => apply({ op: "revoke_claim", ...ref, reason: "wrong" }, run), /FORBIDDEN/);
  assert.throws(() => apply({ op: "release_claim", claim: personal.claim, version: personal.version }, run), /FORBIDDEN/);
  apply({ op: "renew_claim", ...ref }, run);
  const [b] = list(0, 2);
  apply({ op: "release_claim", claim: b.claim, version: b.version }, other);
  staleClaims(db, { ...run, promptId: "old" });
  assert.equal(list(0, 1)[1].stale, false);
  staleClaims(db, run);
  staleClaims(db, run);
  db.exec("UPDATE attempts SET outcome='unknown' WHERE task=1");
  const [c, a] = list();
  assert.equal(c.stale, false);
  assert.equal(a.stale, true);
  assert.equal(a.version, 3);
  assert.throws(() => claim(["a"], 2, other), ClaimConflict);
  assert.throws(() => apply({ op: "release_claim", claim: a.claim, version: a.version }, run), /STALE/);
  apply({ op: "revoke_claim", claim: a.claim, version: a.version, reason: "reviewed" });
  claim(["a"], 2, other);
});

const batch = (i: number) => Array.from({ length: 8 }, (_, j) => i + "/" + j);

test("worker path quota is per attempt; conflicts still produce exactly one replayable receipt", async t => {
  const { db, meta, cwd, claim, start, list, apply } = await setup(t);
  const run = start(1), other = start(2);
  for (let i = 0; i < 4; i++) claim(batch(i), 1, run);
  mkdirSync(join(cwd, "redirect"));
  symlinkSync("redirect", join(cwd, "3"));
  const [held] = list();
  assert.equal(held.stale, true);
  const request = { requestId: randomUUID(), action: { op: "claim" as const, paths: ["more"] } };
  assert.throws(() => workerCall(db, meta, run, request), /QUOTA:.*attempt/);
  claim(["other"], 2, other);
  const conflict = { ...request, requestId: randomUUID(), action: { ...request.action, paths: ["redirect/0"] } };
  assert.deepEqual(workerCall(db, meta, run, conflict), { value: { conflict: true }, emitted: true });
  apply({ op: "release_claim", claim: held.claim, version: held.version }, run);
  assert.deepEqual(workerCall(db, meta, run, conflict), { value: { conflict: true }, emitted: false });
  assert.equal(workerCall(db, meta, run, request).emitted, true);
  assert.equal(readEvents(db, {}).filter(e => e.kind === "claim.conflict").length, 1);
});

test("stale and expired workers leave live headroom without surrendering paths; total work is capped", async t => {
  const { db, claim, start, list, apply } = await setup(t, 9);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  for (let id = 1; id <= 8; id++) {
    if (id === 5) now += 60_000;
    const run = start(id);
    for (let j = 0; j < 4; j++) claim(batch(4 * (id - 1) + j), id, run);
    if (id > 4) staleClaims(db, run);
  }
  const fresh = start(9);
  claim(batch(32), 9, fresh);
  for (let i = 33; i < 64; i++) claim(batch(i));
  assert.throws(() => claim(["extra"]), /QUOTA/);
  now += 1_800_000;
  assert.throws(() => claim(["extra"]), /QUOTA/);
  for (const path of ["0", "31/7", "63"]) assert.throws(() => claim([path]), ClaimConflict);
  const [expired] = list(0, 8);
  apply({ op: "revoke_claim", claim: expired.claim, version: expired.version, reason: "checked" });
  claim(expired.paths);
});

test("retain claims across connections, respect workspace and page boundaries, bound active work", async t => {
  const { db, DatabaseSync, file, meta, claim, list } = await setup(t);
  for (let i = 0; i < PAGE_SIZE + 2; i++) claim(["dir/" + i]);
  claim(["different"], 2);
  assert.equal(list().length, PAGE_SIZE + 1);
  assert.equal(list(0, 1).length, PAGE_SIZE + 1);
  assert.equal(list(PAGE_SIZE, 1).length, 2);
  assert.deepEqual(list(0, 2)[0].paths, ["different"]);
  assert.deepEqual(listClaims(db, { ...meta, identity: "changed" }, 0), []);
  const second = new DatabaseSync(file);
  try {
    assert.deepEqual(listClaims(second, meta, 0), list());
    assert.throws(() => applyClaim(second, { ...meta, identity: "changed" }, new Journal(second, "user", 3, randomUUID()),
      "user", { op: "claim", id: 1, paths: ["dir"] }), /WORKSPACE/);
    const action: ClaimAction = { op: "claim", id: 1, paths: ["racing"] };
    db.exec("BEGIN IMMEDIATE");
    applyClaim(db, meta, new Journal(db, "user", 3, randomUUID()), "user", action);
    assert.throws(() => second.exec("BEGIN IMMEDIATE"), /locked/);
    db.exec("COMMIT");
    second.exec("BEGIN IMMEDIATE");
    assert.throws(() => applyClaim(second, meta, new Journal(second, "claude", 3, randomUUID()),
      "claude", { ...action, id: 2 }), ClaimConflict);
    second.exec("COMMIT");
    assert.equal(list(0, 1)[0].owner, "user");
  } finally { second.close(); }
  for (let i = 0; i < 29; i++) claim(batch(i));
  assert.throws(() => claim(batch(29)), /QUOTA/);
});
