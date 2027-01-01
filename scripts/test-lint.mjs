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
  for (const [file, rules] of Object.entries(expected)) {
    for (const rule of [rules].flat()) {
      assert(errors.some(line => line.includes(file) && line.includes(rule)),
        "Missing " + rule + " for " + file + "\n" + output);
    }
  }
}

const lines = n => "// excluded\n/* block\n   comment */\n\n" + "void 0;\n".repeat(n);
const limits = {
  "src/a.ts": 500, "plugin/hooks/pane.tsx": 500, "scripts/a.mjs": 500,
  "sdk/src/limit.ts": 500, "sdk/test/helper.mjs": 800,
  "test/helper.ts": 800, "plugin/tests/pane.test.ts": 800, "src/a.spec.ts": 800,
};

try {
  copyFileSync(new URL("../.oxlintrc.json", import.meta.url), join(root, ".oxlintrc.json"));
  for (const path of ["sdk/.oxlintrc.json", "scripts/oxlint-comments.mjs"]) {
    fixture(path, "");
    copyFileSync(new URL("../" + path, import.meta.url), join(root, path));
  }
  for (const [file, limit] of Object.entries(limits)) fixture(file, lines(limit));
  fixture("plugin/contacts/long.mjs",
    "/* oxlint-disable max-lines -- Scheduled for replacement. */\n" + lines(501));
  fixture("plugin/contacts/hooks/comments.tsx", [
    "/** An immutable snapshot; clients must fetch again after reconnecting. */",
    "export const snapshot = {};",
    "// @ts-expect-error Host types do not describe this testing stub.",
    "snapshot.test();",
    "// TODO: https://example.org/issues/1",
    "",
    "// TODO(#12): investigate timing.",
    "",
    "// TODO(#123): remove this fallback after the host is updated.",
    "",
    "// ___proto___ is a literal storage key, not an inherited property.",
    "",
    "// See #42.",
    "",
    "// A full write is necessary because the watcher ignores appends.",
    "snapshot.write();",
    "/* @license Example fixture",
    " * Terms line one",
    " * Terms line two",
    " * Terms line three",
    " */",
  ].join("\n"));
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
  fixture("src/index.ts", 'import "./mcp/server.ts"; import "../sdk/src/index.ts";');
  fixture("sdk/src/index.ts", 'import "node:net"; export * from "./error.ts";');
  fixture("sdk/src/error.ts", "export class ShipGangError extends Error {}");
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
  fixture("sdk/src/comments.cjs", [
    "// ----- Setup -----",
    "",
    "// Arrange",
    "",
    "// setUp();",
    "",
    "// The pending count.",
    "const pendingCount = 0;",
    "",
    "/** @param {number} count */",
    "function useCount(count) { return count; }",
    "",
    "/** @returns */",
    "function result() { return useCount(pendingCount); }",
    "",
    "// See #123.",
    "",
    "// todo: investigate",
    "",
    "// @ts-expect-error",
    "result();",
    "",
    "/* oxlint-disable max-lines */",
    "",
    "/* One line",
    " * Two lines",
    " * Three lines",
    " * Four lines */",
    "",
    "// return choice",
    "",
    "// const answer = result()",
  ].join("\n"));
  check(oxlint, {
    "sdk/src/comments.cjs": [
      "Delete the divider", "Delete the test step label", "comments.cjs:5:1: Delete the commented-out code",
      "repeats the name", "Declare the type", "empty JSDoc tag", "bare issue number",
      "Link the issue", "comments.cjs:20:1: Add the reason", "comments.cjs:23:1: Add the reason",
      "Cut the comment to three lines", "comments.cjs:30:1: Delete the commented-out code",
      "comments.cjs:32:1: Delete the commented-out code",
    ],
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
    "plugin/hooks/sdk.ts": ['import "../../sdk/src/index.ts";', "hooks -> sdk"],
    "sdk/src/up.ts": ['import "../../src/config.ts";', "sdk -> config"],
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
