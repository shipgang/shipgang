import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openStorage, type Storage } from "../src/team/storage.ts";

const MODULE = new URL("../src/team/storage.ts", import.meta.url).href;
const BOARD = "board-1";
const SEED = "CREATE TABLE sample (n INTEGER); INSERT INTO sample VALUES (1);";

function fixture(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), "team-storage-"));
  const root = join(base, "home #?% ");
  const teams = join(root, "teams");
  const dir = join(teams, BOARD);
  const file = join(dir, "board.sqlite");
  const handles: Storage[] = [];
  t.after(async () => {
    for (const store of handles) await store.close();
    rmSync(base, { recursive: true, force: true });
  });
  async function open(create = false, board = BOARD) {
    const store = await openStorage(root, board, create);
    handles.push(store);
    return store;
  }
  return { base, root, teams, dir, file, open };
}

function value({ db }: Storage) {
  return db.prepare("SELECT n FROM sample").get()?.n;
}

test("importing the adapter does not load SQLite", () => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", "await import(process.argv[1])", MODULE], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.doesNotMatch(result.stderr, /SQLite/i);
});

test("slug and path validation run before creation; missing opens have no side effects", async t => {
  const { base, root, open } = fixture(t);
  for (const board of ["", ".", "..", "a/b", "../elsewhere", "a\0", "a\n", "a_b", "a.b", "Board", "é", "1a", "-a", "a".repeat(49)]) {
    await assert.rejects(open(true, board), /slug/);
  }
  for (const path of ["relative", root + "/../wrong", root + "\n"]) {
    await assert.rejects(openStorage(path, BOARD, true), /absolute/);
  }
  await assert.rejects(open(), { code: "ENOENT" });
  assert.deepEqual(readdirSync(base), []);
  assert.ok((await open(true, "a".repeat(48))).locked);
});

test("exclusive creation leaves one private database and never resets a pre-existing board", async t => {
  const { root, teams, dir, file, open } = fixture(t);
  const attempts = await Promise.allSettled([open(true), open(true)]);
  const winner = attempts.find(a => a.status === "fulfilled");
  assert.ok(winner?.value.locked);
  assert.equal(attempts.find(a => a.status === "rejected")?.reason.code, "EEXIST");
  for (const path of [root, teams, dir]) assert.equal(lstatSync(path).mode & 0o777, 0o700);
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
  winner.value.db.exec(SEED + "PRAGMA user_version=999;");
  await winner.value.close();
  const bytes = readFileSync(file);
  await assert.rejects(open(true), { code: "EEXIST" });
  const reopened = await open();
  assert.equal(reopened.db.prepare("PRAGMA user_version").get()?.user_version, 999);
  assert.equal(value(reopened), 1);
  await reopened.close();
  assert.deepEqual(readFileSync(file), bytes);
  unlinkSync(file);
  await assert.rejects(open(), { code: "ENOENT", message: /INCOMPLETE:.*restore offline/ });
  assert.deepEqual(readdirSync(dir), []);
  assert.ok((await open(true)).locked);
});

test("concurrent opens elect one writer; a real read-only reader sees commits and never promotes", async t => {
  const { open } = fixture(t);
  const seed = await open(true);
  seed.db.exec(SEED);
  await seed.close();
  const stores = await Promise.all([open(), open()]);
  const writer = stores.find(s => s.locked);
  const reader = stores.find(s => !s.locked);
  assert.ok(writer && reader);
  assert.ok((await open(true, "another")).locked);
  for (const store of stores) {
    store.verify();
    const pragma = (name: string) => Object.values(store.db.prepare("PRAGMA " + name).get()!)[0];
    assert.equal(pragma("journal_mode"), "delete");
    assert.equal(pragma("synchronous"), 2);
    assert.equal(pragma("foreign_keys"), 1);
    const timeout = Number(pragma("busy_timeout"));
    assert.equal(timeout, store.locked ? 50 : 1);
  }
  reader.db.exec("PRAGMA query_only=OFF");
  assert.throws(() => reader.db.exec("UPDATE sample SET n=0"), /readonly/);
  writer.db.exec("BEGIN IMMEDIATE; UPDATE sample SET n=2");
  writer.verify();
  assert.equal(value(reader), 1);
  writer.db.exec("COMMIT");
  assert.equal(value(reader), 2);
  reader.db.exec("BEGIN");
  assert.equal(value(reader), 2);
  writer.db.exec("BEGIN IMMEDIATE; UPDATE sample SET n=3");
  assert.throws(() => writer.db.exec("COMMIT"), /locked/);
  writer.db.exec("ROLLBACK");
  reader.db.exec("COMMIT");
  assert.equal(value(reader), 2);
  writer.db.exec("BEGIN; UPDATE sample SET n=4");
  await Promise.all([writer.close(), writer.close()]);
  assert.throws(writer.verify, /CLOSED/);
  assert.throws(() => reader.db.exec("UPDATE sample SET n=5"), /readonly/);
  const next = await open();
  assert.ok(next.locked);
  assert.equal(value(next), 2);
});

test("SIGKILL releases the directory lock and SQLite recovers the hot journal without losing a commit", async t => {
  const { root, file, open } = fixture(t);
  const script = `
    const { openStorage } = await import(process.argv[1]);
    const writer = await openStorage(process.argv[2], process.argv[3], true);
    writer.db.exec(process.argv[4]);
    process.on("message", () => {
      writer.verify();
      writer.db.exec("PRAGMA cache_size=1; BEGIN IMMEDIATE; UPDATE sample SET n=9; INSERT INTO sample VALUES(zeroblob(262144))");
      process.send("dirty");
    });
    process.on("disconnect", () => process.exit(1));
    process.send("committed");
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, MODULE, root, BOARD, SEED], {
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let stdout = "", stderr = "";
  child.stdout!.on("data", chunk => { stdout += chunk; });
  child.stderr!.on("data", chunk => { stderr += chunk; });
  const exit = once(child, "exit");
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); });
  const ready = () => Promise.race([once(child, "message"), exit]);
  assert.equal((await ready())[0], "committed", stderr);
  const reader = await open();
  assert.equal(reader.locked, false);
  assert.equal(value(reader), 1);
  await reader.close();
  const dirty = ready();
  child.send("spill");
  assert.equal((await dirty)[0], "dirty", stderr);
  assert.ok(lstatSync(file + "-journal").size > 0);
  assert.ok(child.kill("SIGKILL"));
  assert.deepEqual(await exit, [null, "SIGKILL"]);
  assert.equal(stdout, "");
  const recovered = await open();
  assert.ok(recovered.locked);
  assert.equal(value(recovered), 1);
  assert.equal(recovered.db.prepare("SELECT count(*) AS n FROM sample").get()?.n, 1);
  assert.equal(existsSync(file + "-journal"), false);
});

test("no symlink, hard link or unsafe SQLite sidecar can redirect an open", async t => {
  const { base, root, teams, dir, file, open } = fixture(t);
  const other = join(base, "other");
  mkdirSync(other, { mode: 0o700 });
  symlinkSync(other, root);
  await assert.rejects(open(true), /UNSAFE/);
  await assert.rejects(openStorage(join(root, "nested", "home"), BOARD, true), /UNSAFE/);
  assert.deepEqual(readdirSync(other), []);
  unlinkSync(root);
  await (await open(true)).close();
  for (const path of [teams, dir, file]) {
    renameSync(path, path + ".real");
    symlinkSync(path + ".real", path);
    await assert.rejects(open(), /UNSAFE/);
    unlinkSync(path);
    renameSync(path + ".real", path);
  }
  const sentinel = join(other, "sentinel");
  writeFileSync(sentinel, "preserve", { mode: 0o600 });
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    symlinkSync(sentinel, file + suffix);
    await assert.rejects(open(), /UNSAFE/);
    unlinkSync(file + suffix);
  }
  linkSync(sentinel, file + "-journal");
  await assert.rejects(open(), /UNSAFE/);
  unlinkSync(file + "-journal");
  assert.equal(readFileSync(sentinel, "utf8"), "preserve");
  linkSync(file, file + ".link");
  await assert.rejects(open(), /UNSAFE/);
  unlinkSync(file + ".link");
  assert.ok((await open()).locked);
});

test("a legacy 0755 ShipGang home can host a private Team tree without a chmod", async t => {
  const { root, teams, dir, file, open } = fixture(t);
  mkdirSync(root);
  chmodSync(root, 0o755);
  const writer = await open(true);
  writer.db.exec(SEED);
  if (process.platform === "darwin") assert.equal(writer.db.prepare("PRAGMA fullfsync").get()?.fullfsync, 1);
  await writer.close();
  const reopened = await open();
  assert.equal(value(reopened), 1);
  for (const [path, expected] of [[root, 0o755], [teams, 0o700], [dir, 0o700], [file, 0o600]] as const) {
    assert.equal(lstatSync(path).mode & 0o777, expected);
  }
});

test("verify checks privacy and detects private replacements of the database or locked directory", async t => {
  const { root, teams, dir, file, open } = fixture(t);
  const writer = await open(true);
  for (const path of [root, teams, dir, file]) {
    chmodSync(path, path === file ? 0o644 : path === root ? 0o775 : 0o755);
    assert.throws(writer.verify, /UNSAFE/);
    await assert.rejects(open(), /UNSAFE/);
    chmodSync(path, path === file ? 0o600 : 0o700);
    writer.verify();
  }
  renameSync(file, file + ".old");
  copyFileSync(file + ".old", file);
  assert.throws(writer.verify, /CHANGED/);
  renameSync(file + ".old", file);
  writer.verify();
  renameSync(dir, dir + ".old");
  mkdirSync(dir, { mode: 0o700 });
  renameSync(join(dir + ".old", "board.sqlite"), file);
  assert.throws(writer.verify, /CHANGED/);
});

test("an existing WAL database is refused rather than converted", async t => {
  const { file, open } = fixture(t);
  const writer = await open(true);
  writer.db.exec("PRAGMA journal_mode=WAL;" + SEED);
  await writer.close();
  const original = readFileSync(file);
  await assert.rejects(open(), /DELETE journal mode/);
  assert.deepEqual(readFileSync(file), original);
});

test("corruption or truncation fails closed without repair and releases the writer lock", async t => {
  const { file, open } = fixture(t);
  const store = await open(true);
  store.db.exec(SEED);
  await store.close();
  const saved = readFileSync(file);
  for (const bad of [Buffer.alloc(0), Buffer.from("not a database"), saved.subarray(0, 512)]) {
    writeFileSync(file, bad);
    await assert.rejects(open(), bad.length ? /CORRUPT/ : /INCOMPLETE/);
    assert.deepEqual(readFileSync(file), bad);
  }
  writeFileSync(file, saved);
  const restored = await open();
  assert.ok(restored.locked);
  restored.db.exec("CREATE TABLE bad(n CHECK(n>0)); PRAGMA ignore_check_constraints=ON; INSERT INTO bad VALUES (-1)");
  await restored.close();
  await assert.rejects(open(), /CORRUPT/);
});
