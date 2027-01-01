// The host writes versioned types only when an interactive session loads the plugin.
// Use a throwaway config and an unreachable API for headless CI.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const types = join(root, "plugin/.claude-plugin/types");
const files = ["claude-code", "claude-code-tools", "claude-code-mcp"].map(name => join(types, name, "index.d.ts"));
assert.equal(process.argv.length, 2, "Usage: node scripts/ci-host-types.mjs");
assert(["linux", "darwin"].includes(process.platform), "Linux and macOS only. Elsewhere, open `claude --plugin-dir plugin` once to write the types.");
assert(!existsSync(types), `${types} exists; remove it to generate it again`);

const config = mkdtempSync(join(tmpdir(), "sg-host-types-"));
const key = "sk-ant-api03-placeholder-" + "0".repeat(24);
writeFileSync(join(config, ".claude.json"), JSON.stringify({
  hasCompletedOnboarding: true,
  customApiKeyResponses: { approved: [key.slice(-20)], rejected: [] },
  projects: { [root]: { hasTrustDialogAccepted: true } },
}));
const command = ["claude", "--plugin-dir", "plugin"];
// util-linux and BSD script(1) take the command differently.
const args = process.platform === "linux" ? ["-qfec", command.join(" "), "/dev/null"] : ["-q", "/dev/null", ...command];
const session = spawn("script", args, {
  cwd: root, stdio: "ignore",
  env: { ...process.env, CLAUDE_CONFIG_DIR: config, ANTHROPIC_API_KEY: key, ANTHROPIC_BASE_URL: "http://127.0.0.1:9" },
});
let exited = false;
const ended = new Promise(resolve => session.once("close", () => { exited = true; resolve(undefined); }));
const size = () => files.concat(join(types, "tsconfig.json")).map(f => (existsSync(f) ? statSync(f).size : 0));
try {
  const deadline = Date.now() + 120_000;
  let last = "";
  for (;;) {
    assert(!exited, "Claude Code exited before writing the host types");
    assert(Date.now() < deadline, "Claude Code wrote no host types within 120 s");
    const now = size();
    if (now.every(n => n > 0) && now.join() === last) break;
    last = now.join();
    await sleep(1000);
  }
} finally {
  session.kill("SIGTERM");
  await ended;
  rmSync(config, { recursive: true, force: true });
}
const header = readFileSync(files[0], "utf8").split("\n", 1)[0];
const version = process.env.CLAUDE_VERSION;
if (version) assert.equal(header, `// Written by Claude Code ${version}.`, "CLI and host types must match");
console.log(header.replace(/^\/\/ /, ""));
