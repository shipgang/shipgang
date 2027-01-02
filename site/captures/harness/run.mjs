#!/usr/bin/env node
// Reproduces the site's terminal frames: real Claude Code with the ShipGang plugin from this checkout,
// a local stand-in for the model API and scripted ACP agents. Sample data only: an empty HOME, an invented
// project, no account. On the host it builds the capture image and reruns itself inside it with no network.
// Usage: node site/captures/harness/run.mjs [--story | --board] [--explore]   (needs Docker; by default it makes the
// checkout frames and then the demo story's; --explore stops with the pane open and leaves the box running)
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { terminalColors } from "../../scripts/terminal-colors.mjs";
import * as story from "./story.mjs";
import { parse } from "../../src/terminal/ansi.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const out = resolve(here, "../../src/captures");
const IMAGE = "shipgang-capture:2.1.354";
const explore = process.argv.includes("--explore");
const inStory = process.argv.includes("--story");
const boardOnly = process.argv.includes("--board");

if (!process.env.SHIPGANG_CAPTURE_BOX) {
  const run = (args, opts = {}) => execFileSync("docker", args, { stdio: "inherit", ...opts });
  run(["build", "-q", "-t", IMAGE, here], { stdio: ["ignore", "ignore", "inherit"] });
  mkdirSync(out, { recursive: true });
  const box = "/opt/shipgang";
  const args = [
    "--rm", "--network", "none", "--hostname", "studio", "--init", "-e", "SHIPGANG_CAPTURE_BOX=1",
    "-v", repo + ":" + box + ":ro", "-v", out + ":" + box + "/" + relative(repo, out),
    IMAGE, "node", box + "/" + relative(repo, join(here, "run.mjs")), ...process.argv.slice(2),
  ];
  run(explore ? ["run", "-d", "--name", "shipgang-capture", ...args.slice(1)] : ["run", ...args]);
  // The story is a second conversation, so it gets a fresh box and an empty Sessions list.
  if (!explore && !inStory && !boardOnly) run(["run", ...args, "--story"]);
  process.exit(0);
}

const HOME = "/home/dev";
const PROJECT = inStory ? story.PROJECT : "/work/checkout";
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

const files = inStory ? story.files : {
  "project/package.json": JSON.stringify({ name: "checkout", version: "1.4.0", private: true, scripts: { test: "vitest run" } }, null, 2) + "\n",
  "project/README.md": "# checkout\n\nThe card form and payment step of the shop.\n\n## Tests\n\nRun `npm test`.\n",
  "project/CHANGELOG.md": "# Changelog\n\n## 1.4.0\n- Saved cards on the payment step.\n",
  "project/src/card-form.ts": "export function validExpiry(month: number) {\n  return month >= 1 && month <= 13;\n}\n",
  "project/src/messages.ts": 'export const declined = "Payment failed (code 51).";\n',
  "project/src/payment-client.ts":
    "export async function pay(url: string, init: RequestInit) {\n  const response = await fetch(url, init);\n  return response.json();\n}\n",
};
// No tips and one plain verb while Claude works: Claude Code otherwise picks a playful one at random for each run.
const settings = {
  permissions: { allow: ["mcp__plugin_shipgang_shipgang"], defaultMode: "default" },
  spinnerTipsEnabled: false, spinnerVerbs: { mode: "replace", verbs: ["Working"] },
};
const KEY = "sk-ant-api03-demo-capture-key-0000000000000000";
const claudeJson = {
  hasCompletedOnboarding: true,
  customApiKeyResponses: { approved: [KEY.slice(-20)], rejected: [] },
  projects: { [PROJECT]: { hasTrustDialogAccepted: true, allowedTools: [] } },
};
// Stand-ins for the vendor CLIs, so the built-in launch profiles stay as shipped.
const shims = inStory ? story.shims : {
  grok: "question grok",
  opencode: "permission opencode",
  agy: "done agy",
};
const npx = inStory ? story.npx : { "codex-acp": "running codex" };

function setup() {
  for (const [path, body] of Object.entries(files)) {
    const at = join(PROJECT, path.slice("project/".length));
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, body);
  }
  mkdirSync(join(HOME, ".claude"), { recursive: true });
  writeFileSync(join(HOME, ".claude/settings.json"), JSON.stringify(settings, null, 2));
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
  // The capture box has only loopback. Keep the hosted relay inside it too.
  if (!inStory) script("node", 'if [ "$2" = "--hosted" ]; then set -- "$@" --listen 127.0.0.1; export CONTACTS_RELAY_HOLD_MS=400; fi\nexec "' + node + '" "$@"\n');
  const env = [
    "HOME=" + HOME, "USER=dev", "LOGNAME=dev", "SHELL=/bin/bash", "TERM=xterm-256color", "COLORTERM=truecolor",
    "LANG=C.UTF-8", "TZ=UTC", "PATH=" + bin + ":" + dirname(node) + ":/usr/local/bin:/usr/bin:/bin", "ANTHROPIC_API_KEY=" + KEY,
    "ANTHROPIC_BASE_URL=http://127.0.0.1:" + PORT, "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1", "DISABLE_AUTOUPDATER=1",
    "DISABLE_TELEMETRY=1", "DISABLE_ERROR_REPORTING=1",
  ];
  const q = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
  script("launch", "cd " + q(PROJECT) + "\nexec /usr/bin/env -i " + env.map(q).join(" ") + " " + q(claude) + " --plugin-dir " + q(join(repo, "plugin")) + "\n");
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
// One row of the pane holding every label.
const paneRow = (...labels) => (s) => s.split("\n").some((l) => { const row = [...l].slice(dock(s).x).join(""); return labels.every((x) => row.includes(x)); });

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

const ready = () => (process.stdout.write("ready\n"), new Promise(() => {}));
const captured = {};
// Claude Code's banner tops the chat and names a model, which no frame does. With the pane docked the frame cannot
// start lower, so the chat cells above the first line holding `text` are emptied and the pane beside them is kept.
function blankChat(ansi, plain, text, cols) {
  const lines = ansi.split("\n");
  const top = plain.split("\n").findIndex((l) => l.includes(text));
  if (top < 0) throw new Error("no chat line with " + text);
  const width = dock(plain).x - 1;
  const out = lines.map((line, y) => {
    if (y >= top) return line;
    const at = line.indexOf("│");
    return "\x1b[0m" + " ".repeat(width) + (line.slice(0, at).match(/\x1b\[[0-9;:]*m/g) ?? []).join("") + line.slice(at);
  }).join("\n");
  const cells = (text) => parse(text, cols, lines.length).map((row, y) => JSON.stringify(y < top ? row.slice(width) : row));
  const before = cells(ansi), after = cells(out);
  if (before.some((row, y) => row !== after[y])) throw new Error("emptying the chat above " + text + " changed other cells");
  return out;
}

// from: start at the first line holding this text, so Claude Code's banner stays out; last: start at its last
// such line; until: stop before the first line matching it (the model line of the detailed transcript);
// chatFrom: empty the chat column above the first line holding this text.
function save(name, target = "cap", { from, last, until, chatFrom } = {}) {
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
  if (chatFrom) ansi = blankChat(ansi, plain, chatFrom, cols);
  const d = dock(plain);
  captured[name] = { cols, rows, ...(target === "cap" && d.width && d.width < cols ? { dock: d } : {}) };
  writeFileSync(join(out, name + ".ansi"), ansi + "\n");
  process.stdout.write("captured " + name + " " + cols + "x" + rows + "\n");
}

const launch = setup();
mkdirSync(out, { recursive: true });
try { execFileSync("tmux", ["-L", SOCKET, "kill-server"], { stdio: "ignore" }); } catch {}
const model = spawn(node, [join(here, "model.mjs"), String(PORT), ...(inStory ? ["story"] : [])], { env: { ...process.env, CAPTURE_CWD: PROJECT }, stdio: "ignore" });
try {
  tmux("new-session", "-d", "-s", "cap", "-x", String(COLS), "-y", String(ROWS), launch);
  await waitFor(has("❯ ", "manual mode"), "the prompt");
  if (boardOnly) { await openPane(); await boardFrame(); }
  else if (inStory) await storyFrames();
  else await checkoutFrames();
  writeFileSync(join(out, "frames.json"), JSON.stringify({ ...(inStory || boardOnly ? JSON.parse(readFileSync(join(out, "frames.json"), "utf8")) : {}), ...captured }, null, 2) + "\n");
  writeFileSync(join(out, "colors.css"), terminalColors(out));
} finally {
  try { execFileSync("tmux", ["-L", SOCKET, "kill-server"], { stdio: "ignore" }); } catch {}
  model.kill();
}


async function openPane() {
  await type("/shipgang");
  // Enter runs the entry the menu marks. A menu opened before the plugin's command exists keeps its mark on the
  // live-chat skill when the command arrives above it, so the name is typed again for a fresh menu.
  const menu = await waitFor(has("Agents, open terminals"), "the /shipgang command in the menu");
  const marked = (s) => /^\s*❯ \/shipgang\s+Agents, open terminals/m.test(s);
  if (!marked(menu)) {
    await keys("C-u");
    await type("/shipgang");
    await waitFor(marked, "the /shipgang command marked in the menu");
  }
  await keys("Enter");
  await waitFor(has("No agents yet"), "the empty Sessions list");
}

async function boardFrame() {
  await click("Board");
  await waitFor(has("Start board"), "the Board tab");
  await click("Start board");
  await waitFor(has("+ Task"), "the open board");
  await click("+ Task");
  await waitFor(has("What needs doing?"), "the task form");
  await click("What needs doing?");
  await type("Reproduce the timeout");
  await click("Scope and context");
  await type("Trigger a timeout in the payment client.");
  await click("How to check the result");
  await type("Include the failing test and exact error.");
  await click("Create task", { line: "Cancel" });
  await waitFor(has("Reproduce the timeout", "Ready", "+ Task"), "the ready task");
  await click("Reproduce the timeout");
  await waitFor(has("Run with grok", "Criteria", "exact error"), "the worker choices");
  await unhover();
  save("board", "cap", { chatFrom: "❯ /shipgang" });
}

// One full-screen frame per state of the story, in the order it happens.
async function storyFrames() {
  const steps = (c) => c.steps.filter((s) => s[0] === "tool").map((s) => "→ " + s[1]);
  const shot = (name) => save(name, "cap", { chatFrom: "❯ /shipgang" });
  await openPane();
  if (explore) await ready();
  shot("story-empty");
  // A backslash before Return starts a new line in the prompt.
  for (const [i, line] of story.PROMPT.entries()) {
    if (i) { await type("\\"); await keys("Enter"); }
    await type(line);
  }
  shot("story-typed");
  await keys("Enter");
  // The chat wraps this line, so look for its start only.
  await waitFor(has(story.INTRO.split(" ").slice(0, 3).join(" ")), "Claude's first line");
  shot("story-sent");
  for (const c of story.crew) {
    story.open("new-" + c.agent);
    await waitFor(paneRow(c.agent, "○ Idle"), c.agent + "'s session");
    shot("story-new-" + c.agent);
    story.open("send-" + c.agent);
    await waitFor((s) => s.includes(c.label) && !s.includes("○ Idle"), c.agent + " at work");
    shot("story-run-" + c.agent);
  }

  // Finishing an agent opens every gate it still waits at, in order.
  const gates = (c) => c.steps.filter((s) => s[0] === "gate").map((_, i) => c.agent + "-" + (i + 1));
  const watched = story.crew.at(-1);
  await click(watched.label);
  await waitFor(has("‹ Sessions", steps(watched)[0]), "the opened session");
  await unhover();
  shot("story-watch-1");
  // The others end while this session is open, one after another.
  for (const c of story.crew.slice(0, -1)) {
    for (const g of gates(c)) story.open(g);
    await sleep(700);
  }
  story.open(gates(watched)[0]);
  // The pane wraps the finding, so look for its first word only.
  await waitFor(has(watched.steps.findLast((s) => s[0] === "say")[1].split(" ")[0], "● Running"), "its finding");
  shot("story-watch-2");
  await click("‹ Sessions");
  await waitFor((s) => s.includes("Find terminal") && s.split("✓ Done").length === story.crew.length, "the list with one still running");
  await unhover();
  shot("story-back");
  story.open(gates(watched)[1]);
  await waitFor((s) => s.split("✓ Done").length - 1 === story.crew.length, "all of them done");
  shot("story-done-" + watched.agent);
  story.open("summary");
  // The verb is drawn at random and can hold an accent: "Sautéed".
  await waitFor((s) => /✻ \p{L}+ for /u.test(s), "the summary");
  shot("story-summary");
}

async function checkoutFrames() {
  await type(PROMPT);
  await keys("Enter");
  await waitFor(has("waiting agents in /shipgang"), "the delegation turn", 120_000);
  if (!explore) save("delegate", "cap", { from: "❯ Hand out" });
  await type("/shipgang");
  await keys("Enter");
  await waitFor(has("Permission", "Answer"), "the Sessions list");
  if (explore) await ready();
  await frames();
}

// The form keeps its draft and has no button that empties it. Ctrl+K removes one row of the box at a time.
async function clearTask() {
  await click("Task:");
  for (let i = 0; i < 12 && !screen().includes("What should the agent do?"); i++) {
    await keys("C-a");
    await keys("C-k");
  }
  await waitFor(has("What should the agent do?"), "an empty task box");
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
  await waitFor((s) => s.split("\n")[0].includes("│") && s.includes("Find terminal"), "the docked pane again");

  await boardFrame();
  await click("Sessions");

  await click("Retry payment client");
  await waitFor(has("agent-full-access", "→ Run npm test"), "the running session");
  await unhover();
  save("session-running");
  await click("‹ Sessions");

  await click("Permission ›");
  await waitFor(has("Review to allow"), "the permission request");
  await click("Review to allow");
  await waitFor(has("Allow once"), "the permission review");
  await unhover();
  save("permission-review");
  await click("‹ Sessions");

  // The same review at the two sizes the site shows it. A wider pane gets about 44% of the terminal: 64 columns at
  // 146, and 50 columns at 114 for phones.
  await click("Wider");
  for (const [cols, width, name] of [
    [146, 64, "permission-review-wide"],
    [114, 50, "permission-review-phone"],
  ]) {
    tmux("resize-window", "-t", "cap", "-x", String(cols), "-y", String(ROWS));
    await waitFor((s) => dock(s).width === width && s.includes("Find terminal"), `the wider pane at ${width} columns`);
    await click("Permission ›");
    await waitFor(has("Review to allow"), `the permission request at ${width} columns`);
    await click("Review to allow");
    await waitFor(has("Allow once"), `the permission review at ${width} columns`);
    await unhover();
    save(name);
    await click("‹ Sessions");
  }
  tmux("resize-window", "-t", "cap", "-x", String(COLS), "-y", String(ROWS));
  await waitFor((s) => dock(s).width === 48 && s.includes("Narrower"), "the pane at 110 columns");
  await click("Narrower");
  await waitFor((s) => dock(s).width === 48 && s.includes("Wider"), "the narrower pane again");

  await click("New agent");
  await click("Task:");
  await type(TASK);
  await keys("Escape");
  await click("Review before sending");
  await waitFor(has("Review task", "May cost money", "Send to grok"), "the New agent review");
  await unhover();
  save("new-agent-review");
  await click("‹ Edit", { line: "Send to grok" });

  await click("codex");
  await clearTask();
  await type(FIRST_TASK);
  await keys("Escape");
  await click("Review before sending");
  await click("read-only");
  await click("Show full task");
  await waitFor(has("Review task", "● read-only", "Collapse task", "Send to codex"), "the codex review");
  await unhover();
  save("first-task-review");
  await click("‹ Edit", { line: "Send to codex" });
  await clearTask();
  await click("‹ Sessions");

  await click("New agent");
  await waitFor(has("What should the agent do?", "Advanced ▾"), "the empty New agent form");
  await unhover();
  save("new-agent");
  await click("‹ Sessions");

  tmux("new-session", "-d", "-s", "watch", "-x", "80", "-y", "32",
    "cd '" + PROJECT + "' && exec /usr/bin/env -i HOME='" + HOME + "' TERM=xterm-256color LANG=C.UTF-8 TZ=UTC '" + node + "' '" + join(repo, "plugin/dist/watch.mjs") + "' -agy-");
  await waitFor(has("end_turn", "+ ## 1.4.1"), "the watch view", 15_000, "watch");
  save("watch", "watch");

  tmux("new-session", "-d", "-s", "watch-narrow", "-x", "48", "-y", "40",
    "cd '" + PROJECT + "' && exec /usr/bin/env -i HOME='" + HOME + "' TERM=xterm-256color LANG=C.UTF-8 TZ=UTC '" + node + "' '" + join(repo, "plugin/dist/watch.mjs") + "' -agy-");
  await waitFor(has("end_turn", "1.4.1"), "the narrow watch view", 15_000, "watch-narrow");
  save("watch-narrow", "watch-narrow");
  await machinesFrame();
}

async function machinesFrame() {
  await click("Machines");
  await waitFor(has("Host here"), "the Machines tab");
  await click("Host here");
  await waitFor(has("Stop hosting", "Works once"), "the host's first invitation");

  // The extra sessions are fixtures. Only the joined view is captured, never the invitation.
  const store = join(HOME, ".claude/plugins/store/shipgang-machines");
  for (const dir of ["alive", "unshared"]) mkdirSync(join(store, dir), { recursive: true });
  const now = Date.now();
  for (const [i, title] of ["api-dev", "notes", "db-migrate"].entries()) {
    const name = title === "notes" ? "journal" : "api";
    writeFileSync(join(store, "alive", title + ".json"), JSON.stringify({ project: name, name, title, started: now, beat: now, typed: now - i, polled: 0 }));
  }
  writeFileSync(join(store, "unshared/notes"), "");

  const invitation = execFileSync(node, [join(repo, "plugin/dist/relay.mjs"), "code"], { encoding: "utf8" });
  const { p: port, c: code, k: pin } = JSON.parse(Buffer.from(invitation.match(/\/shipgang join sg1\.(\S+)/)[1], "base64url").toString());
  const address = "127.0.0.1:" + port;
  const post = (data, key) => JSON.parse(execFileSync("curl", ["-q", "--silent", "--fail", "--insecure", "--pinnedpubkey", "sha256//" + pin,
    "--config", "-", "https://" + address + "/v1"], {
    input: (key ? 'header = "authorization: Bearer ' + key + '"\n' : "") + "data-raw = " + JSON.stringify(JSON.stringify({ v: 1, ...data })) + "\n",
    encoding: "utf8",
  }));
  const key = randomBytes(32).toString("hex");
  post({ op: "join", machine: "laptop", code, key });
  post({ op: "receive", name: "checkout", instance: "aaaaaa", abilities: [], holdMs: 0, "x-project": "checkout" }, key);
  await waitFor(s => has("3 of 4 sessions", "Add a machine", "Stop hosting")(s) && paneRow("laptop", "checkout")(s) && !s.includes("/shipgang join"), "the joined laptop");
  await unhover();
  save("machines");
}
