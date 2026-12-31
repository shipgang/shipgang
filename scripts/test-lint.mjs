import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const oxlint = fileURLToPath(new URL("bin/oxlint", import.meta.resolve("oxlint/package.json")));
const imports = join(import.meta.dirname, "lint-imports.mjs");
const root = mkdtempSync(join(tmpdir(), "lint-"));

function fixture(file, text) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function check(script, expected = {}) {
  const args = script === oxlint ? [".", "--format", "unix"] : [];
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [script, ...args], {
    cwd: root, encoding: "utf8",
  });
  if (error) throw error;
  const output = stdout + stderr;
  assert.equal(status, Object.keys(expected).length ? 1 : 0, output);
  const errors = output.replaceAll("\\", "/").split("\n")
    .filter(line => script !== oxlint || line.includes("[Error/"));
  for (const [file, rule] of Object.entries(expected)) {
    assert(errors.some(line => line.includes(file) && line.includes(rule)),
      "Missing " + rule + " for " + file + "\n" + output);
  }
}

const lines = n => "// excluded\n/* block\n   comment */\n\n" + "tick();\n".repeat(n);
const limits = {
  "src/a.ts": 300, "plugin/hooks/pane.tsx": 400,
  "test/helper.ts": 800, "plugin/tests/pane.test.ts": 800, "src/a.spec.ts": 800,
};

try {
  copyFileSync(new URL("../.oxlintrc.json", import.meta.url), join(root, ".oxlintrc.json"));
  for (const [file, limit] of Object.entries(limits)) fixture(file, lines(limit));
  fixture("plugin/types/index.d.ts", "export type Row = string;");
  fixture("plugin/hooks/state.ts", 'import type { Row } from "../types"; export type State = Row[];');
  fixture("plugin/hooks/register.tsx", 'import "claude-code"; import "./state.ts"; import "../contacts/hooks/lock.ts";');
  fixture("plugin/contacts/hooks/lock.ts", 'import "claude-code"; export const TOOL = "x";');
  fixture("plugin/tests/host.test.ts", 'import "claude-code/testing"; import "../hooks/register.tsx";');
  fixture("src/config.ts", 'import "node:fs"; export const timeout = 15_000;');
  fixture("node_modules/@agentclientprotocol/sdk/index.js", "export {};");
  fixture("node_modules/@modelcontextprotocol/sdk/server/mcp.js", "export {};");
  fixture("src/acp/link.ts", 'import "@agentclientprotocol/sdk"; import { timeout } from "../config.ts"; setTimeout(work, timeout);');
  fixture("src/session.ts", 'import "./acp/link.ts";');
  fixture("src/mcp/server.ts", 'import "@modelcontextprotocol/sdk/server/mcp.js"; import "../session.ts";');
  fixture("src/index.ts", 'import "./mcp/server.ts";');
  fixture("src/watch.ts", 'import "./config.ts";');
  fixture("src/messaging/native.ts", 'import "node:net"; read(arr[42], 0o600, -1);');
  fixture("src/message.ts", 'import "./messaging/native.ts";');
  fixture("test/example.spec.ts", 'import "../src/session.ts"; setTimeout(work, 5000);');
  fixture("src/timer.test.ts", "setTimeout(work, 5000);");
  fixture("plugin/skills/relay-message/scripts/message.mjs", 'import "./not-source.js";');
  check(oxlint);
  check(imports);

  for (const [file, limit] of Object.entries(limits)) fixture(file, lines(limit + 1));
  fixture("src/dupe.ts", 'import { readFile } from "node:fs"; import { writeFile } from "node:fs"; readFile(writeFile);');
  fixture("src/timer.ts", "setTimeout(work, 15_000);");
  fixture("src/cap.ts", "data.slice(0, 500);");
  fixture("plugin/hooks/clock.ts", "run({ timeout: 5000 });");
  check(oxlint, {
    ...Object.fromEntries(Object.keys(limits).map(file => [file, "max-lines"])),
    "src/dupe.ts": "no-duplicate-imports",
    "src/timer.ts": "no-magic-numbers",
    "src/cap.ts": "no-magic-numbers",
    "plugin/hooks/clock.ts": "no-magic-numbers",
  });

  const violations = {
    "plugin/shared/io.ts": ['import "node:fs";', "portable-only"],
    "plugin/shared/up.ts": ['import "../hooks/state.ts";', "shared -> hooks"],
    "src/config.ts": ['import "./a.ts";', "config -> domain"],
    "src/transcript.ts": ['import "@modelcontextprotocol/sdk/server/mcp.js";', "no-transport"],
    "src/turns/up.ts": ['export * from "../mcp/server.ts";', "domain -> mcp"],
    "src/team/sdk.ts": ['import "@modelcontextprotocol/sdk/server/mcp.js";', "no-transport"],
    "src/team/agent.ts": ['import "../acp/link.ts";', "team -> domain"],
    "src/team/server.ts": ['import "../mcp/server.ts";', "team -> mcp"],
    "src/messaging/up.ts": ['await import("../acp/link.ts");', "messaging -> domain"],
    "src/messaging/ui.ts": ['import "../../plugin/hooks/state.ts";', "messaging -> hooks"],
    "src/messaging/sdk.ts": ['import "@agentclientprotocol/sdk";', "no-acp"],
    "src/mcp/up.ts": ['import "../message.ts";', "mcp -> entry"],
    "src/watch.ts": ['import "./index.ts";', "entry -> entry"],
    "plugin/hooks/up.ts": ['import type { X } from "../../src/session.ts";', "hooks -> domain"],
    "plugin/contacts/hooks/up.ts": ['import "../../hooks/state.ts";', "contacts -> hooks"],
    "plugin/tests/up.test.ts": ['import "../../src/config.ts";', "tests -> config"],
    "plugin/hooks/value.ts": ['import "../types";', "contract-runtime"],
    "plugin/types/runtime.ts": ['import "node:fs";', "contract-runtime"],
    "src/missing.ts": ['import "./missing-file.ts";', "unresolved"],
    "plugin/tests/missing.test.ts": ['import "claude-code/typo";', "unresolved"],
    "src/loop.ts": ['import "./cycle.ts";', "cycle:"],
    "src/cycle.ts": ['await import("./loop.ts");', "cycle:"],
    "src/first.ts": ['import type { B } from "./second.ts"; export type A = B[];', "cycle:"],
    "src/second.ts": ['import type { A } from "./first.ts"; export type B = A[];', "cycle:"],
  };
  const expected = {};
  for (const [file, [source, rule]] of Object.entries(violations)) {
    fixture(file, source);
    expected[file] = rule;
  }
  check(imports, expected);
  console.log("Lint fixtures passed: valid boundaries and expected rejections.");
} finally {
  rmSync(root, { recursive: true, force: true });
}
