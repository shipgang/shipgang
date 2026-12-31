import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { AutoResult } from "../plugin/shared/auto-connect.ts";

test("installed Auto-connect accepts one reviewed edit, never a caller's path or a batch", t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "shipgang setup "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home");
  let root = join(dir, "plugin");
  const command = "dist/channel.mjs", live = "skills/live-chat/scripts/live.mjs";
  for (const path of [command, live]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(join(import.meta.dirname, "../plugin", path), join(root, path));
  }
  const target = join(home, ".gemini", "config", "AGENTS.md");
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const original = "# Private fixture instructions\n";
  writeFileSync(target, original, { mode: 0o600 });
  const run = (...requests: object[]): AutoResult => {
    const result = spawnSync(process.execPath, [join(root, command), "auto-connect"], {
      cwd: dir, env: { HOME: home }, encoding: "utf8", timeout: 3000,
      input: requests.map(value => JSON.stringify(value)).join("\n"),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /Private fixture/);
    return JSON.parse(result.stdout);
  };
  const selection = { cli: "agy", action: "enable" };
  const view = run({ op: "preview", ...selection });
  assert.equal(view.op, "preview");
  assert.equal(view.path, target);
  assert.ok(view.added.includes(join(root, live)));
  assert.match(view.added, /Antigravity \(agy\) CLI/);
  const apply = { op: "apply", ...selection, token: view.token };
  assert.equal(run({ ...apply, path: join(dir, "elsewhere") }).op, "error");
  assert.equal(run(apply, { op: "list" }).op, "error");
  assert.equal(readFileSync(target, "utf8"), original);
  assert.equal(run(apply).op, "applied");
  assert.equal(readFileSync(target, "utf8"), view.added + original);

  const moved = join(dir, "next version");
  renameSync(root, moved);
  root = moved;
  const list = run({ op: "list" });
  assert.equal(list.op, "list");
  assert.equal(list.rows.find(row => row.cli === selection.cli)?.state, "outdated");
  const update = { cli: selection.cli, action: "update" };
  const replacement = run({ op: "preview", ...update });
  assert.equal(replacement.op, "preview");
  assert.equal(replacement.removed, view.added);
  assert.ok(replacement.added.includes(join(moved, live)));
  assert.equal(readFileSync(target, "utf8"), view.added + original);
  assert.equal(run({ op: "apply", ...update, token: replacement.token }).op, "applied");
  assert.equal(readFileSync(target, "utf8"), replacement.added + original);
});
