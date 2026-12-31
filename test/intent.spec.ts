import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { consumeIntent, issueIntent } from "../src/mcp/intent.ts";
import { PANEL_MODE_EXIT } from "../plugin/shared/helper-exit.ts";

const action = { session: "test", revision: "version:1", request: "request-1", message: "reject" };

test("one-use intents reject replay, changed answers, expired and unsafe files", t => {
  const home = mkdtempSync(join(tmpdir(), "intent-"));
  const before = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (before) process.env.HOME = before;
    else delete process.env.HOME;
    rmSync(home, { recursive: true, force: true });
  });
  const dir = join(home, ".shipgang-panel");
  const payload = JSON.stringify({ op: "close", session: "test", revision: "version:1" });
  const managed = issueIntent({ payload });
  assert.equal(consumeIntent({ ...action, message: payload }, managed), false);
  assert.equal(consumeIntent({ payload: payload.replace("close", "stop") }, managed), false);
  assert.equal(consumeIntent({ payload }, managed), true);
  assert.equal(consumeIntent({ payload }, managed), false);
  const nonce = issueIntent(action);
  assert.equal(consumeIntent({ ...action, message: "allow" }, nonce), false);
  assert.equal(consumeIntent(action, nonce), true);
  assert.equal(consumeIntent(action, nonce), false);
  const expired = issueIntent(action);
  const later = Date.now() + 60_000;
  const clock = t.mock.method(Date, "now", () => later);
  assert.equal(consumeIntent(action, expired), false);
  clock.mock.restore();
  const forged = issueIntent(action);
  const target = join(dir, readdirSync(dir)[0]);
  chmodSync(target, 0o644);
  assert.equal(consumeIntent(action, forged), false);
  unlinkSync(target);
  const other = join(home, "other");
  writeFileSync(other, "", { mode: 0o600 });
  symlinkSync(other, target);
  assert.equal(consumeIntent(action, forged), false);
  chmodSync(dir, 0o755);
  assert.throws(() => issueIntent(action), /private/);
});

test("the pane helper exits with the code the pane explains when the pane folder is not private", t => {
  const home = mkdtempSync(join(tmpdir(), "intent-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, ".shipgang-panel"), { mode: 0o755 });
  const helper = () => spawnSync(process.execPath, [new URL("../src/intent.ts", import.meta.url).pathname],
    { input: JSON.stringify(action), encoding: "utf8", env: { ...process.env, HOME: home } });
  assert.equal(helper().status, PANEL_MODE_EXIT);
  chmodSync(join(home, ".shipgang-panel"), 0o700);
  assert.match(helper().stdout, /^[a-f0-9-]{36}\n$/);
});
