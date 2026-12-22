import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { openConversations, terminalSessions } from "../src/channel/running.ts";

const tty = (pid: number, name = "/dev/ttys001", cmd = "agy") => "p" + pid + "\0c" + cmd + "\0\nf0\0n" + name + "\0\n";

function fixture(t: TestContext) {
  const profile = mkdtempSync(join(realpathSync("/tmp"), "cli-meta-"));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const presence = join(profile, "presence");
  mkdirSync(presence);
  mkdirSync(join(profile, "annotations"));
  const annotation = (id: string) => join(profile, "annotations", id + ".pbtxt");
  const field = (pid: number, id: string, cmd = "agy") => "p" + pid + "\0c" + cmd + "\0\nf10\0n" + join(presence, id + ".lock") + "\0\n";
  return { profile, presence, annotation, field };
}

test("native terminals: held marker only, rename observed by UUID, duplicate names and close", async t => {
  const { profile, presence, field, annotation } = fixture(t);
  const a = randomUUID(), b = randomUUID(), closed = randomUUID();
  writeFileSync(join(presence, closed + ".lock"), "");
  writeFileSync(annotation(closed), 'title:"old history"');
  const fields = field(50, a) + field(50, a) + field(55, b);
  const terms = tty(50) + tty(55, "/dev/pts/1");
  const held = openConversations(fields, presence);
  const name = 'Review "one" · kiểm thử';
  for (const id of [a, b]) writeFileSync(annotation(id), "title:" + JSON.stringify(name));
  assert.deepEqual(await terminalSessions(profile, held, terms), [a, b].map(id => ({ cli: "agy", id, name })));
  writeFileSync(annotation(b), 'title: "updated"\n');
  assert.deepEqual(await terminalSessions(profile, held, tty(55)), [{ id: b, cli: "agy", name: "updated" }]);
  assert.deepEqual(await terminalSessions(profile, new Map(), terms), []);
});

test("native terminals: no headless workers, similar commands or forged file fields", async t => {
  const { profile, presence, field } = fixture(t);
  const id = randomUUID();
  assert.equal(openConversations(field(77, id, "agy-helper"), presence).size, 0);
  assert.equal(openConversations(field(77, "invalid\nn" + join(presence, id)), presence).size, 0);
  assert.equal(openConversations(field(77, "../" + id), presence).size, 0);
  for (const ps of [tty(77, "pipe"), tty(77, "/dev/null"), tty(77, "/dev/pts/1", "other"), tty(78)]) {
    assert.deepEqual(await terminalSessions(profile, openConversations(field(77, id), presence), ps), []);
  }
});

test("native terminals: unsafe, incomplete and oversized titles do not leak into the UI", async t => {
  const { profile, field, annotation, presence } = fixture(t);
  const id = randomUUID();
  const check = async () => assert.deepEqual(await terminalSessions(profile, openConversations(field(22, id), presence), tty(22)),
    [{ cli: "agy", id, name: "Untitled" }]);
  await check();
  for (const text of ['title:"partial', 'title:"line\\nname"', 'title:"hide\\u202e"', 'title:"x"' + " ".repeat(9000), 'title:"Bearer synthetic-placeholder"']) {
    writeFileSync(annotation(id), text);
    await check();
  }
  unlinkSync(annotation(id));
  writeFileSync(join(profile, "private"), 'title:"private"');
  symlinkSync(join(profile, "private"), annotation(id));
  await check();
});
