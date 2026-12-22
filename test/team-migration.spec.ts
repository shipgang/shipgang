import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Board } from "../src/team/board.ts";
import { openStorage } from "../src/team/storage.ts";

// DDL and rows from 81e6ba1, 1b75bf0 and 81e609c, independent of the current board initializer.
const V1 = `
  CREATE TABLE meta (singleton INTEGER PRIMARY KEY CHECK(singleton=1), board TEXT NOT NULL,
    cwd TEXT NOT NULL, identity TEXT NOT NULL, epoch INTEGER NOT NULL, revision INTEGER NOT NULL) STRICT;
  CREATE TABLE tasks (id INTEGER PRIMARY KEY, state TEXT NOT NULL, data TEXT NOT NULL) STRICT;
  CREATE TABLE versions (task INTEGER REFERENCES tasks(id), revision INTEGER, data TEXT NOT NULL,
    PRIMARY KEY(task, revision)) STRICT;
  CREATE TABLE requests (actor TEXT, request TEXT, digest TEXT NOT NULL, revision INTEGER NOT NULL,
    PRIMARY KEY(actor, request)) STRICT;
  CREATE TABLE events (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL,
    id INTEGER REFERENCES tasks(id), generation INTEGER, attempt INTEGER, revision INTEGER NOT NULL,
    correlation TEXT NOT NULL, superseded INTEGER NOT NULL DEFAULT 0) STRICT;
  CREATE UNIQUE INDEX ready_generation ON events(id,generation) WHERE kind='task.ready';
  CREATE INDEX task_history ON events(id,seq);
  CREATE TABLE watches (consumer TEXT, id INTEGER REFERENCES tasks(id), PRIMARY KEY(consumer,id)) STRICT;
  CREATE TABLE inbox (consumer TEXT, seq INTEGER REFERENCES events(seq), read INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(consumer,seq)) STRICT;
  CREATE INDEX unread ON inbox(consumer,read);
  CREATE TABLE messages (seq INTEGER PRIMARY KEY REFERENCES events(seq), body TEXT NOT NULL,
    replyTo INTEGER REFERENCES messages(seq)) STRICT;
  INSERT INTO tasks VALUES
    (1,'in_review','{"id":1,"title":"Build","brief":"","criteria":"","priority":0,"owner":"","depends":[],"state":"in_review","reason":"","revision":2,"generation":1,"attempt":1,"evidence":"Build passed","missing":[],"submittedBy":"claude"}'),
    (2,'waiting','{"id":2,"title":"Verify","brief":"","criteria":"","priority":0,"owner":"","depends":[1],"state":"waiting","reason":"","revision":1,"generation":0,"attempt":0,"evidence":"","missing":[1]}');
  INSERT INTO versions VALUES
    (1,1,'{"id":1,"title":"Build","brief":"","criteria":"","priority":0,"owner":"","depends":[],"state":"ready","reason":"","revision":1,"generation":1,"attempt":0,"evidence":"","missing":[]}');
  INSERT INTO versions SELECT id,1,data FROM tasks WHERE id=2;
  INSERT INTO versions SELECT id,2,data FROM tasks WHERE id=1;
  INSERT INTO requests VALUES
    ('user','plan','1803712b1fb629b0f6332e8dbe7a9b10764166401283f8bb8819113224451903',1),
    ('claude','watch','06f0d773f825d5da981cbb6f60e311d61c161fa8db4983853e3df04ded8a9258',1),
    ('claude','submit','fc0192f0842d5b4fa0646cd1082b6d153073adf7cf9684181efc16975e41b842',2),
    ('user','message','171bc06239f840d71c4c684d665bdb0dde67322cd19b863a5b17f0c5686bc4ac',2),
    ('claude','message','b8ff1361d9a3e5c8b18b871574813d2dfa6edd4f9c297d2cce206bbe02de2bd1',2),
    ('claude','ack','1c912dd0758a1ac5ecb23b321557ae6328f2a07c847f7d9abfbb55630c6db7af',2);
  INSERT INTO events VALUES
    (1,1760000000000,'user','task.created',1,1,0,1,'plan',0),
    (2,1760000000000,'user','task.created',2,0,0,1,'plan',0),
    (3,1760000000000,'user','task.ready',1,1,0,1,'plan',1),
    (4,1760000000000,'claude','task.submitted',1,1,1,2,'submit',0),
    (5,1760000000000,'user','message.received',NULL,NULL,NULL,2,'message',0),
    (6,1760000000000,'claude','message.received',NULL,NULL,NULL,2,'message',0);
  INSERT INTO watches VALUES ('claude',2);
  INSERT INTO inbox VALUES ('user',3,0), ('user',4,0), ('claude',5,1), ('user',6,0);
  INSERT INTO messages VALUES (5,'Ready for review?',NULL), (6,'Yes',5);
  PRAGMA user_version=1;
`;

const V2 = `
  CREATE TABLE consumers (consumer TEXT PRIMARY KEY, version INTEGER NOT NULL, cursor INTEGER NOT NULL) STRICT;
  CREATE TABLE subscriptions (topic TEXT, consumer TEXT REFERENCES consumers(consumer), PRIMARY KEY(topic,consumer)) STRICT;
  INSERT INTO consumers VALUES ('user',0,0), ('claude',1,5);
  INSERT INTO subscriptions VALUES ('task.ready','user'), ('task.done','claude');
  INSERT INTO requests VALUES
    ('claude','subscribe','8125e4ecc2202d0f95257db266cc5779966dd881f75e7265f419e1404ad1db63',2),
    ('claude','checkpoint','5d056f68db511d27dd91c7dd71bfc92deceb0bb668332b3968d22881925c3980',2);
  PRAGMA user_version=2;
`;

const V3 = `
  CREATE TABLE attempts (task INTEGER REFERENCES tasks(id), attempt INTEGER, instance TEXT NOT NULL,
    prompt TEXT NOT NULL, run TEXT NOT NULL, outcome TEXT NOT NULL, result TEXT,
    PRIMARY KEY(task, attempt), UNIQUE(instance, prompt)) STRICT;
  CREATE UNIQUE INDEX active_worker ON attempts(instance) WHERE outcome IN ('running','unknown');
  INSERT INTO tasks VALUES
    (3,'running','{"id":3,"title":"Audit","brief":"Check logs","criteria":"","priority":0,"owner":"","depends":[],"state":"running","reason":"","revision":5,"generation":2,"attempt":1,"evidence":"","missing":[],"assignee":"21111111-1111-4111-8111-111111111111"}');
  INSERT INTO versions VALUES
    (3,3,'{"id":3,"title":"Audit","brief":"Check logs","criteria":"","priority":0,"owner":"","depends":[],"state":"ready","reason":"","revision":3,"generation":1,"attempt":0,"evidence":"","missing":[]}'),
    (3,4,'{"id":3,"title":"Audit","brief":"Check logs","criteria":"","priority":0,"owner":"","depends":[],"state":"ready","reason":"","revision":4,"generation":2,"attempt":0,"evidence":"","missing":[],"assignee":"21111111-1111-4111-8111-111111111111"}');
  INSERT INTO versions SELECT id,5,data FROM tasks WHERE id=3;
  INSERT INTO requests VALUES
    ('claude','plan','16a0893f9f9d59b7ec7ec9d6068fe20af4fc53a329e7e78497594f9b23e13d22',3),
    ('user','assign','6d9d5ac81220f547a25d7331723bd2ccb05f67e73c383b4d0d11d48ca6c3d374',4);
  INSERT INTO events VALUES
    (7,1760000000000,'claude','task.created',3,1,0,3,'plan',0),
    (8,1760000000000,'claude','task.ready',3,1,0,3,'plan',1),
    (9,1760000000000,'user','task.assigned',3,2,0,4,'assign',0),
    (10,1760000000000,'user','task.ready',3,2,0,4,'assign',1),
    (11,1760000000000,'user','task.started',3,2,1,5,'31111111-1111-4111-8111-111111111111',0);
  INSERT INTO inbox VALUES ('user',8,0), ('user',10,0);
  INSERT INTO attempts VALUES
    (3,1,'21111111-1111-4111-8111-111111111111','31111111-1111-4111-8111-111111111111','{"id":3,"instance":"21111111-1111-4111-8111-111111111111","epoch":1,"generation":2,"attempt":1,"promptId":"31111111-1111-4111-8111-111111111111","agent":"local","policy":"ask","sandbox":"read-only","model":"test","transcript":"/trial/log","deadline":1760000060000}','running',NULL);
  PRAGMA user_version=3;
`;

type Legacy = 1 | 2 | 3;

function snapshot(db: DatabaseSync) {
  const schema = db.prepare("SELECT type,name,sql FROM sqlite_schema ORDER BY name").all();
  const tables = schema.filter(row => row.type === "table");
  const rows = Object.fromEntries(tables.map(({ name }) =>
    [String(name), db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()]));
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  return { format: db.prepare("PRAGMA user_version").get()?.user_version, schema, rows };
}

async function setup(t: TestContext, format: Legacy, fail = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sg-migration-")));
  const boards: Board[] = [];
  t.after(async () => {
    for (const board of boards) await board.close();
    rmSync(root, { recursive: true, force: true });
  });
  const open = async () => {
    const board = await Board.open(root, "trial", root, false);
    boards.push(board);
    return board;
  };
  const inspect = async () => {
    const storage = await openStorage(root, "trial", false);
    try { return snapshot(storage.db); }
    finally { await storage.close(); }
  };
  const storage = await openStorage(root, "trial", true);
  try {
    const { db } = storage;
    const { dev, ino } = statSync(root, { bigint: true });
    db.exec("BEGIN;" + [V1, V2, V3].slice(0, format).join(""));
    db.prepare("INSERT INTO meta VALUES(1,'trial',?,?,1,?)").run(root, dev + ":" + ino, format === 3 ? 5 : 2);
    // Fail after schema stamping, attempt recovery and the epoch update, not during DDL.
    if (fail) db.exec(`CREATE TRIGGER fail BEFORE INSERT ON events WHEN NEW.kind='board.takeover'
      BEGIN SELECT raise(ABORT,'takeover failed'); END;`);
    db.exec("COMMIT");
    const original = snapshot(db);
    assert.equal(original.format, format);
    return { open, inspect, original };
  } finally { await storage.close(); }
}

for (const format of [1, 2, 3] as const) {
  test(`v${format} → v4 requires explicit consent and preserves the historical board`, async t => {
    const { open, inspect, original } = await setup(t, format);
    const pending = await open();
    const before = pending.status("user");
    assert.equal(before.mode, "pending");
    assert.equal(before.upgradeRequired, true);
    const rules = { version: 1, cursor: 5, topics: ["task.done"] };
    assert.deepEqual(pending.view({ tab: "rules" }, "claude").rules, format === 1 ? undefined : rules);
    assert.equal(pending.view({ tab: "board", id: 1 }, "user").run, undefined);
    const run = format === 3 ? JSON.parse(String(original.rows.attempts[0].run)) : undefined;
    if (format === 3) {
      const interrupted = pending.view({ tab: "board", id: 3 }, "user");
      assert.equal(interrupted.tasks[0].state, "running");
      assert.deepEqual(interrupted.run, run);
    }
    assert.throws(() => pending.confirm(before), /SCHEMA/);
    assert.deepEqual(pending.status("user"), before);
    await pending.close();
    assert.deepEqual(await inspect(), original);

    const board = await open();
    board.confirm(before, true);
    const after = board.status("user");
    assert.equal(after.mode, "owner");
    assert.equal(after.upgradeRequired, undefined);
    assert.equal(after.epoch, before.epoch + 1);
    assert.equal(after.revision, before.revision + 1);
    assert.equal(after.latest, before.latest + (format === 3 ? 2 : 1));
    assert.deepEqual(board.view({ tab: "claims" }, "user").claims, []);
    assert.deepEqual(board.view({ tab: "rules" }, "user").rules, { version: 0, cursor: 0, topics: ["task.ready"] });
    const page = board.view({ tab: "board" }, "claude");
    assert.deepEqual(page.rules, format === 1 ? { version: 0, cursor: 0, topics: [] } : rules);
    assert.deepEqual(page.watches, [2]);
    assert.equal(page.tasks[0].evidence, "Build passed");
    assert.deepEqual(page.tasks[1].missing, [1]);
    assert.deepEqual(board.lookup({ ...before, kind: "message", requestId: "message" }), { found: true, seq: 5 });
    assert.equal(board.view({ tab: "inbox" }, "claude").events[0].read, true);
    const reply = board.view({ tab: "inbox" }, "user").events.find(e => e.seq === 6);
    assert.equal(reply?.body, "Yes");
    assert.equal(reply?.replyTo, 5);
    if (format === 3) {
      const recovered = board.view({ tab: "board", id: 3 }, "user");
      assert.equal(recovered.tasks[0].state, "unknown");
      assert.equal(recovered.tasks[0].revision, after.revision);
      assert.deepEqual(recovered.run, run);
      assert.equal(board.view({ tab: "inbox" }, "user").events[0].kind, "task.unknown");
    }
    await board.close();

    const { format: version, rows } = await inspect();
    assert.equal(version, 4);
    for (const name of ["claims", "worker_mail", "worker_proposals", "worker_receipts"]) {
      assert.deepEqual(rows[name], [], name);
    }
    for (const name of ["messages", "requests", "watches"]) assert.deepEqual(rows[name], original.rows[name], name);
    assert.equal(rows.tasks.length, original.rows.tasks.length);
    assert.deepEqual(rows.tasks.slice(0, 2), original.rows.tasks.slice(0, 2));
    for (const name of ["versions", "inbox"]) {
      assert.equal(rows[name].length, original.rows[name].length + (format === 3 ? 1 : 0), name);
      assert.deepEqual(rows[name].slice(0, original.rows[name].length), original.rows[name], name);
    }
    assert.deepEqual(rows.events.slice(0, before.latest), original.rows.events);
    assert.deepEqual(rows.events.slice(before.latest).map(e => e.kind),
      format === 3 ? ["task.unknown", "board.takeover"] : ["board.takeover"]);
    if (format === 3) {
      assert.deepEqual(rows.attempts.map(row => ({ ...row })), [{ ...original.rows.attempts[0], outcome: "unknown" }]);
      assert.equal(rows.tasks[2].state, "unknown");
      assert.equal(rows.events[before.latest].correlation, run.promptId);
      assert.equal(rows.versions.at(-1)?.data, rows.tasks[2].data);
    } else assert.deepEqual(rows.attempts, []);
  });

  test(`v${format} → v4 late takeover failure rolls back schema, epoch, feed and recovery`, async t => {
    const { open, inspect, original } = await setup(t, format, true);
    const board = await open();
    const before = board.status("user");
    assert.throws(() => board.confirm(before, true), /takeover failed/);
    assert.deepEqual(board.status("user"), before);
    if (format === 3) assert.equal(board.view({ tab: "board", id: 3 }, "user").tasks[0].state, "running");
    await board.close();
    assert.deepEqual(await inspect(), original);
  });
}
