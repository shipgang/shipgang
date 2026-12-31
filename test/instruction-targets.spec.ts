import assert from "node:assert/strict";
import { chmod, link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { autoCLIs, type AutoCLI, type InstructionTarget } from "../plugin/shared/auto-connect.ts";
import { instructionTargets } from "../src/channel/instruction-targets.ts";

const defaults: Record<AutoCLI, string> = {
  agy: ".gemini/config/AGENTS.md", codex: ".codex/AGENTS.md", grok: ".grok/AGENTS.md",
  muse: ".config/muse/AGENTS.md", opencode: ".config/opencode/AGENTS.md", claude: ".claude/rules/shipgang/live-chat.md",
};

const folder = (dir: string) => mkdir(dir, { recursive: true, mode: 0o700 });

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(await realpath(tmpdir()), "cli-home-"));
  t.after(() => rm(home, { force: true, recursive: true }));
  const path = (file: string) => join(home, file);
  async function put(file: string, body = "private fixture") {
    await folder(dirname(path(file)));
    await writeFile(path(file), body, { mode: 0o600 });
  }
  return { home, path, put, list: (env: NodeJS.ProcessEnv = {}) => instructionTargets(home, env) };
}

function blocked(rows: InstructionTarget[], cli: AutoCLI, reason: RegExp) {
  const row = rows.find(r => r.cli === cli)!;
  assert.ok(!("path" in row));
  assert.match(row.reason, reason);
}

test("ordered absolute defaults, stable discovery and no provisioning", async t => {
  const { home, path, list } = await fixture(t);
  const rows = await list();
  assert.deepEqual(rows.map(r => r.cli), autoCLIs);
  for (const row of rows) {
    assert.equal(row.path, path(defaults[row.cli]));
    assert.ok(row.name && row.activation && !("reason" in row));
  }
  assert.deepEqual(await list({ HOME: home, XDG_CONFIG_HOME: path(".config"), GROK_HOME: path(".grok"),
    CODEX_HOME: path(".codex"), CLAUDE_CONFIG_DIR: path(".claude") }), rows);
  assert.deepEqual(await readdir(home), []);
});

test("refuse selectors without exposing or following their values", async t => {
  const { list } = await fixture(t);
  for (const [selector, cli] of [
    ["GEMINI_HOME", "agy"], ["ANTIGRAVITY_GEMINI_DIR", "agy"], ["CODEX_HOME", "codex"],
    ["GROK_HOME", "grok"], ["GROK_CONFIG_PATH", "grok"], ["GROK_CONFIG", "grok"],
    ["XDG_CONFIG_HOME", "muse"], ["XDG_CONFIG_HOME", "opencode"], ["OPENCODE_CONFIG", "opencode"],
    ["OPENCODE_CONFIG_CONTENT", "opencode"], ["OPENCODE_CONFIG_DIR", "opencode"], ["CLAUDE_CONFIG_DIR", "claude"],
  ] as const) {
    const rows = await list({ [selector]: "../private-value" });
    blocked(rows, cli, new RegExp(selector));
    assert.doesNotMatch(JSON.stringify(rows), /private-value/);
    assert.ok(rows.find(r => r.cli === (cli === "grok" ? "agy" : "grok"))?.path);
  }
  blocked(await list({ CODEX_HOME: "/other" }), "muse", /fallback/);
});

test("Codex override (even empty) and Muse native fallback stay untouched", async t => {
  const { path, list, put } = await fixture(t);
  await put(".codex/AGENTS.override.md", "");
  await put(".config/muse/CLAUDE.md");
  const rows = await list();
  blocked(rows, "codex", /AGENTS\.override/);
  blocked(rows, "muse", /muse\/CLAUDE/);
  assert.deepEqual(await readdir(path(".codex")), ["AGENTS.override.md"]);
  assert.equal(await readFile(path(".config/muse/CLAUDE.md"), "utf8"), "private fixture");
  assert.doesNotMatch(JSON.stringify(rows), /private fixture/);
});

test("creation must not displace foreign rules; existing native files retain priority", async t => {
  const { path, list, put } = await fixture(t);
  await put(defaults.codex);
  blocked(await list(), "muse", /codex\/AGENTS/);
  await put(".claude/CLAUDE.md");
  const rows = await list();
  for (const cli of ["muse", "opencode"] as const) blocked(rows, cli, /claude\/CLAUDE/);
  assert.equal(rows.find(r => r.cli === "claude")?.path, path(defaults.claude));
  await put(defaults.muse);
  await put(defaults.opencode);
  const native = await list();
  for (const row of native) assert.equal(row.path, path(defaults[row.cli]));
});

test("unsafe ancestors, link aliases, non-files and dangling fallbacks fail closed per CLI", async t => {
  const { home, path, put, list } = await fixture(t);
  await put("private");
  await folder(dirname(path(defaults.agy)));
  await link(path("private"), path(defaults.agy));
  await symlink(home, path(".grok"));
  await folder(path(".codex"));
  await symlink(path("missing"), path(".codex/AGENTS.override.md"));
  await folder(path(".claude"));
  await symlink(path("missing"), path(".claude/CLAUDE.md"));
  const rows = await list();
  for (const cli of ["agy", "codex", "grok", "muse", "opencode"] as const) blocked(rows, cli, /Unsafe/);
  assert.equal(rows.find(r => r.cli === "claude")?.path, path(defaults.claude));
  await folder(path(defaults.claude));
  blocked(await list(), "claude", /Unsafe/);
  await put(defaults.opencode);
  await chmod(path(".config"), 0o777);
  blocked(await list(), "opencode", /Unsafe/);
});

test("invalid, mismatched or unsafe home cannot yield any address", async t => {
  const { home, path } = await fixture(t);
  await symlink(home, path("alias"));
  for (const input of ["", ".", "/", path("alias"), home + "/../other", home + "\n"]) {
    const rows = await instructionTargets(input, {});
    assert.equal(rows.length, autoCLIs.length);
    assert.ok(rows.every(r => r.reason && !r.path));
  }
  assert.ok((await instructionTargets(home, { HOME: path("other") })).every(r => r.reason && !r.path));
  await chmod(home, 0o777);
  assert.ok((await instructionTargets(home, {})).every(r => r.reason && !r.path));
});
