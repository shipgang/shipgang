#!/usr/bin/env node
// Reproduces the site's terminal frames: real Claude Code with the ShipGang plugin from this checkout,
// a local stand-in for the model API and scripted ACP agents. Sample data only: an empty HOME, an invented
// project, no account. On the host it builds the capture image and reruns itself inside it with no network.
// Usage: node site/captures/harness/run.mjs [--explore]   (needs Docker; --explore stops after the first turn)
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { terminalColors } from "../../scripts/terminal-colors.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const out = resolve(here, "../../src/captures");
const IMAGE = "shipgang-capture:2.1.354";
const explore = process.argv.includes("--explore");

if (!process.env.SHIPGANG_CAPTURE_BOX) {
  const run = (args, opts = {}) => execFileSync("docker", args, { stdio: "inherit", ...opts });
  run(["build", "-q", "-t", IMAGE, here], { stdio: ["ignore", "ignore", "inherit"] });
  mkdirSync(out, { recursive: true });
  const box = "/opt/shipgang";
  const args = [
    "--rm", "--network", "none", "--init", "-e", "SHIPGANG_CAPTURE_BOX=1",
    "-v", repo + ":" + box + ":ro", "-v", out + ":" + box + "/" + relative(repo, out),
    IMAGE, "node", box + "/" + relative(repo, join(here, "run.mjs")), ...process.argv.slice(2),
  ];
  run(explore ? ["run", "-d", "--name", "shipgang-capture", ...args.slice(1)] : ["run", ...args]);
  process.exit(0);
}

const HOME = "/home/dev";
const PROJECT = "/work/checkout";
const SOCKET = "sgcap";
const PORT = 8790;
const COLS = 110;
const ROWS = 30;
const node = process.execPath;
const claude = execFileSync("/bin/sh", ["-c", "command -v claude"], { encoding: "utf8" }).trim();

const PROMPT =
  "Hand out the checkout fixes: OpenCode fixes the expiry month check, Grok rewords the declined-card " +
  "message, Codex adds payment retries, agy writes the changelog.";
const FIRST_TASK =
  "Read README.md. Which command does it recommend for running the tests? Quote the relevant line. " +
  "If there's no command, say so. Don't run anything or edit files.";
const TASK = "Reword the declined-card message in src/messages.ts so it tells the shopper what to do next.";

const files = {
  "checkout/package.json": JSON.stringify({ name: "checkout", version: "1.4.0", private: true, scripts: { test: "vitest run" } }, null, 2) + "\n",
  "checkout/README.md": "# checkout\n\nThe card form and payment step of the shop.\n\n## Tests\n\nRun `npm test`.\n",
  "checkout/CHANGELOG.md": "# Changelog\n\n## 1.4.0\n- Saved cards on the payment step.\n",
  "checkout/src/card-form.ts": "export function validExpiry(month: number) {\n  return month >= 1 && month <= 13;\n}\n",
  "checkout/src/messages.ts": 'export const declined = "Payment failed (code 51).";\n',
  "checkout/src/payment-client.ts":
    "export async function pay(url: string, init: RequestInit) {\n  const response = await fetch(url, init);\n  return response.json();\n}\n",
  ".claude/settings.json": JSON.stringify({ permissions: { allow: ["mcp__plugin_shipgang_shipgang"], defaultMode: "default" } }, null, 2),
};
const KEY = "sk-ant-api03-demo-capture-key-0000000000000000";
const claudeJson = {
  hasCompletedOnboarding: true,
  customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] },
  projects: { [PROJECT]: { hasTrustDialogAccepted: true, allowedTools: [] } },
};
// Stand-ins for the vendor CLIs, so the built-in launch profiles stay as shipped.
const shims = {
  grok: "question grok",
  opencode: "permission opencode",
  agy: "done agy",
};
const npx = { "codex-acp": "running codex" };

function setup() {
  for (const [path, body] of Object.entries(files)) {
    const at = path.startsWith("checkout/") ? join(PROJECT, path.slice("checkout/".length)) : join(HOME, path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, body);
  }
  writeFileSync(join(HOME, ".claude.json"), JSON.stringify(claudeJson, null, 2));
  const bin = join(HOME, ".capture-bin");
  mkdirSync(bin);
  const agent = join(here, "agent.mjs");
  const script = (name, body) => {
    writeFileSync(join(bin, name), "#!/bin/sh\n" + body);
    chmodSync(join(bin, name), 0o755);
  };
  for (const [name, args] of Object.entries(shims))
    script(name, '[ "$1" = "--version" ] && { echo "' + name + ' 1.0.0 (capture stand-in)"; exit 0; }\nexec "' + node + '" "' + agent + '" ' + args + "\n");
  script(
    "npx",
    'case "$*" in\n' +
      Object.entries(npx).map(([k, v]) => "  *" + k + '*) exec "' + node + '" "' + agent + '" ' + v + " ;;\n").join("") +
      'esac\necho "npx is not available in captures" >&2\nexit 1\n',
  );
  const env = [
    "HOME=" + HOME, "USER=dev", "LOGNAME=dev", "SHELL=/bin/bash", "TERM=xterm-256color", "COLORTERM=truecolor",
    "LANG=C.UTF-8", "TZ=UTC", "PATH=" + bin + ":" + dirname(node) + ":/usr/local/bin:/usr/bin:/bin", "ANTHROPIC_API_KEY=" + KEY,
    "ANTHROPIC_BASE_URL=http://127.0.0.1:" + PORT, "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1", "DISABLE_AUTOUPDATER=1",
    "DISABLE_TELEMETRY=1", "DISABLE_ERROR_REPORTING=1",
  ];
  const q = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
  script("launch", "cd " + q(PROJECT) + "\nexec /usr/bin/env -i " + env.map(q).join(" ") + " " + q(claude) + " --plugin-dir " + q(repo) + "\n");
  return join(bin, "launch");
}

const tmux = (...args) => execFileSync("tmux", ["-L", SOCKET, ...args], { encoding: "utf8" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const screen = (target = "cap") => tmux("capture-pane", "-p", "-t", target);
const hex = (s) => [...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0"));

async function waitFor(test, what, ms = 60_000, target = "cap") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const s = screen(target);
    if (test(s)) return s;
    await sleep(300);
  }
  throw new Error("timed out waiting for " + what + "\n" + screen(target));
}
const has = (...labels) => (s) => labels.every((l) => s.includes(l));

function find(s, label, { minX = 0, line } = {}) {
  const rows = s.split("\n");
  for (let y = 0; y < rows.length; y++) {
    if (line && !rows[y].includes(line)) continue;
    const text = rows[y];
    let from = 0;
    let at;
    while ((at = text.indexOf(label, from)) >= 0) {
      const x = [...text.slice(0, at)].length;
      if (x >= minX) return { x: x + 1, y: y + 1 };
      from = at + 1;
    }
  }
  return undefined;
}

// SGR mouse events go in as raw bytes; send-keys -l does not reach the app as a click.
async function mouse(code, x, y, end = "M") {
  tmux("send-keys", "-t", "cap", "-H", ...hex("\x1b[<" + code + ";" + x + ";" + y + end));
  await sleep(100);
}
// Hover first and look again: a hover can re-render the pane and move the target.
async function click(label, opts = {}) {
  const locate = () => {
    const s = screen();
    const at = find(s, label, { minX: dock(s).x, ...opts });
    if (!at) throw new Error("not on screen: " + label + "\n" + s);
    return at;
  };
  let at = locate();
  await mouse(35, at.x + 1, at.y);
  await sleep(400);
  at = locate();
  await mouse(0, at.x + 1, at.y);
  await mouse(0, at.x + 1, at.y, "m");
  await sleep(opts.wait ?? 1500);
}
// Park the pointer in the chat so no row shows its hover marker.
const unhover = () => mouse(35, 2, 2);
const keys = async (...k) => (tmux("send-keys", "-t", "cap", ...k), sleep(600));
const type = async (text) => (tmux("send-keys", "-t", "cap", "-l", text), sleep(600));

// The pane's columns right of the chat divider, down to Claude Code's prompt rule.
function dock(s) {
  const lines = s.split("\n");
  const divider = [...lines[0]].indexOf("│");
  if (divider < 0) return { x: 0, width: 0, rows: 0 };
  const cols = Number(tmux("display-message", "-p", "-t", "cap", "#{pane_width}").trim());
  return { x: divider + 1, width: cols - divider - 1, rows: lines.findIndex((l) => l.startsWith("────")) };
}

const captured = {};
// from: start at the first line holding this text, so Claude Code's banner stays out; last: start at its last
// such line; until: stop before the first line matching it (the model line of the detailed transcript).
function save(name, target = "cap", { from, last, until } = {}) {
  let ansi = tmux("capture-pane", "-e", "-N", "-p", "-t", target).replace(/\n+$/, "");
  let plain = screen(target);
  let [cols, rows] = tmux("display-message", "-p", "-t", target, "#{pane_width} #{pane_height}").trim().split(" ").map(Number);
  if (from) {
    const top = plain.split("\n")[last ? "findLastIndex" : "findIndex"]((l) => l.includes(from));
    if (top < 0) throw new Error(name + ": no line with " + from);
    ansi = ansi.split("\n").slice(top).join("\n");
    plain = plain.split("\n").slice(top).join("\n");
    rows -= top;
  }
  if (until) {
    const end = plain.split("\n").findIndex((l) => until.test(l));
    if (end < 0) throw new Error(name + ": no line matching " + until);
    const keep = (text) => text.split("\n").slice(0, end).join("\n").replace(/\n+$/, "");
    ansi = keep(ansi);
    plain = keep(plain);
    rows = plain.split("\n").length;
  }
  const d = dock(plain);
  captured[name] = { cols, rows, ...(target === "cap" && d.width && d.width < cols ? { dock: d } : {}) };
  writeFileSync(join(out, name + ".ansi"), ansi + "\n");
  process.stdout.write("captured " + name + " " + cols + "x" + rows + "\n");
}

const launch = setup();
mkdirSync(out, { recursive: true });
try { execFileSync("tmux", ["-L", SOCKET, "kill-server"], { stdio: "ignore" }); } catch {}
const model = spawn(node, [join(here, "model.mjs"), String(PORT)], { env: { ...process.env, CAPTURE_CWD: PROJECT }, stdio: "ignore" });
try {
  tmux("new-session", "-d", "-s", "cap", "-x", String(COLS), "-y", String(ROWS), launch);
  await waitFor(has("❯ ", "manual mode"), "the prompt");
  await type(PROMPT);
  await keys("Enter");
  await waitFor(has("waiting agents in /shipgang"), "the delegation turn", 120_000);
  if (!explore) save("delegate", "cap", { from: "❯ Hand out" });
  await type("/shipgang");
  await keys("Enter");
  await waitFor(has("Recent & active", "! Permission", "? Question"), "the Sessions list");
  if (explore) {
    process.stdout.write("ready\n");
    await new Promise(() => {});
  }
  await frames();
  writeFileSync(join(out, "frames.json"), JSON.stringify(captured, null, 2) + "\n");
  writeFileSync(join(out, "colors.css"), terminalColors(out));
} finally {
  try { execFileSync("tmux", ["-L", SOCKET, "kill-server"], { stdio: "ignore" }); } catch {}
  model.kill();
}

async function frames() {
  await unhover();
  await sleep(800);
  save("sessions");

  // Narrower than the dock layout, so the result reads at a larger size.
  tmux("resize-window", "-t", "cap", "-x", "80", "-y", "40");
  await sleep(1500);
  await keys("C-o");
  await waitFor(has("Showing detailed transcript", "transcript:", "agent_send"), "the expanded tool calls");
  // The frame ends before the transcript's model line: no frame names a model.
  save("chat-result", "cap", { from: "agent_send (MCP)", last: true, until: /\d:\d\d [AP]M claude-/ });
  // For narrow screens, at 48 columns: only the result, since Claude Code squeezes the call's arguments into a
  // three-column strip at this width. The model line may wrap here, so stop at its time.
  tmux("resize-window", "-t", "cap", "-x", "48", "-y", "60");
  await sleep(2000);
  await waitFor(has("Showing detailed transcript", "Added a 1.4.1 entry"), "the transcript at 48 columns");
  save("chat-result-narrow", "cap", { from: "status: done (end_turn)", last: true, until: /\d:\d\d [AP]M/ });
  for (let i = 0; i < 5 && screen().includes("Showing detailed transcript"); i++) {
    await keys("C-o");
    await sleep(1000);
  }
  tmux("resize-window", "-t", "cap", "-x", String(COLS), "-y", String(ROWS));
  await waitFor((s) => s.split("\n")[0].includes("│") && s.includes("Recent & active"), "the docked pane again");

  await click("Board");
  await waitFor(has("No board open"), "the Board tab");
  await unhover();
  save("board");
  await click("Sessions");

  await click("Retry payment client");
  await waitFor(has("Profile · agent-full-access", "→ Run npm test"), "the running session");
  await unhover();
  save("session-running");
  await click("Back");

  await click("Review ›");
  await waitFor(has("One call only. No rule saved."), "the permission request");
  await click("Review", { line: "Reject" });
  await waitFor(has("Allow once"), "the permission review");
  await unhover();
  save("permission-review");
  await click("Back");

  // The same review where the site shows it. The tool input row holds dock - 5 cells and ShipGang cuts it at that
  // cell, not at a space. An expanded pane gets about 44% of the terminal: 64 columns at 146 fit the whole input
  // on one row; 50 columns at 114, for phones, cut it right after "npm test ".
  await click("Expand", { line: "Map" });
  for (const [cols, width, name, sign] of [
    [146, 64, "permission-review-wide", '{"command":"npm test -- card-form"}'],
    [114, 50, "permission-review-phone", '-- card-form"}'],
  ]) {
    tmux("resize-window", "-t", "cap", "-x", String(cols), "-y", String(ROWS));
    await waitFor((s) => dock(s).width === width && s.includes("Recent & active"), `the expanded pane at ${width} columns`);
    await click("Review ›");
    await waitFor(has("One call only. No rule saved."), `the permission request at ${width} columns`);
    await click("Review", { line: "Reject" });
    await waitFor(has("Allow once", sign), `the permission review at ${width} columns`);
    await unhover();
    save(name);
    await click("Back");
  }
  tmux("resize-window", "-t", "cap", "-x", String(COLS), "-y", String(ROWS));
  await waitFor((s) => dock(s).width === 48 || s.includes("Compact"), "the pane at 110 columns");
  await click("Compact", { line: "Map" });
  await waitFor((s) => dock(s).width === 48 && s.includes("Expand"), "the compact pane again");

  await click("New agent");
  await click("Task:");
  await type(TASK);
  await keys("Escape");
  await click("Send as written");
  await click("Review", { line: "Cancel" });
  await waitFor(has("Review task", "May cost money", "Send to grok"), "the New agent review");
  await unhover();
  save("new-agent-review");
  await click("Edit", { line: "Send to grok" });
  await click("Cancel");

  await click("New agent");
  await click("codex", { line: "● grok" });
  await click("Advanced");
  await click("read-only");
  await click("Send as written");
  await click("Advanced");
  await click("Task:");
  await type(FIRST_TASK);
  await keys("Escape");
  await click("Review", { line: "Cancel" });
  await click("Show full task");
  await waitFor(has("Review task", "Access · read-only", "Collapse task", "Send to codex"), "the codex review");
  await unhover();
  save("first-task-review");
  await click("Edit", { line: "Send to codex" });
  await click("Cancel");

  await click("Expand", { line: "Map" });
  await click("New agent");
  await waitFor(has("Hide CLIs", "Advanced ▾"), "the expanded New agent form");
  await unhover();
  save("new-agent");
  await click("Cancel");
  await click("Compact");

  tmux("new-session", "-d", "-s", "watch", "-x", "80", "-y", "32",
    "cd '" + PROJECT + "' && exec /usr/bin/env -i HOME='" + HOME + "' TERM=xterm-256color LANG=C.UTF-8 TZ=UTC '" + node + "' '" + join(repo, "dist/watch.mjs") + "' -agy-");
  await waitFor(has("end_turn", "+ ## 1.4.1"), "the watch view", 15_000, "watch");
  save("watch", "watch");

  tmux("new-session", "-d", "-s", "watch-narrow", "-x", "48", "-y", "40",
    "cd '" + PROJECT + "' && exec /usr/bin/env -i HOME='" + HOME + "' TERM=xterm-256color LANG=C.UTF-8 TZ=UTC '" + node + "' '" + join(repo, "dist/watch.mjs") + "' -agy-");
  await waitFor(has("end_turn", "1.4.1"), "the narrow watch view", 15_000, "watch-narrow");
  save("watch-narrow", "watch-narrow");
}
