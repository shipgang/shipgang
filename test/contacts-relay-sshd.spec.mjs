import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { lanRelay, Machine, remote, Session } from "./contacts-fixture.mjs";

// Only in the container the Linux run builds, with an sshd of its own on 127.0.0.1:2222 and ~/.ssh/config naming
// studio (a key), stranger (a host key ssh does not know) and pw (a password only). Never the person's own hosts.
const OFF = process.env.SHIPGANG_SSHD !== "1" && "needs the test container's sshd";
const JOIN = "/home/me/.shipgang-machines/join";
const STUDIO = "/home/studio/.shipgang-machines";

test("over OpenSSH: Add writes studio's file as studio's own, BatchMode refuses an unknown host key and a password, and join reads it back", { skip: OFF }, async t => {
  const lan = await lanRelay(t);
  await lan.cli("key");
  const line = readFileSync(join(dirname(lan.state), "join"), "utf8").trim();
  const m = new Machine();
  m.realSsh = true;
  m.disk.set(JOIN, { text: line + "\n", mtime: 0, version: 1 });
  const a = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  const [studio, stranger, pw] = (await a.slash("add studio stranger pw")).split("\n");
  assert.match(studio, new RegExp("^studio: wrote ~/\\.shipgang-machines/join there \\(only that user can read it\\), for the relay at 127\\.0\\.0\\.1:\\d+\\. "
    + (process.env.SHIPGANG_SSHD_CLAUDE ? "Installed ShipGang there" : "No Claude Code there")));
  assert.match(stranger, /^stranger: ssh could not log in to stranger: Host key verification failed\. Run ssh stranger once yourself to see why\.$/);
  assert.match(pw, /^pw: ssh could not log in to pw: .*Permission denied \(publickey,password[^)]*\)\. Run ssh pw once yourself/);
  assert.equal(readFileSync(STUDIO + "/join", "utf8"), line + "\n");
  const uid = statSync("/home/studio").uid;
  assert.deepEqual([STUDIO, STUDIO + "/join"].map(p => [statSync(p).uid, (statSync(p).mode & 0o777).toString(8)]), [[uid, "700"], [uid, "600"]]);

  const laptop = new Machine().ownFolder(t);
  laptop.realSsh = true;
  const b = await new Session(laptop, { id: "b", cwd: "/work/b", remote }).start();
  assert.match(await b.slash("join studio"), /^Joining the relay at 127\.0\.0\.1:\d+ with ~\/\.shipgang-machines\/join\..*\n~\/\.shipgang-machines\/join from studio is on this machine now/s);
  await laptop.advance(8000);
  // Its own name: the machine that added studio has the file too and joined first.
  assert.equal((await laptop.joined())?.machine, "machine-2");
});
