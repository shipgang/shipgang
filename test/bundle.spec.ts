// The plugin runs plugin/dist/server.mjs, not src: check the bundle is current and works over MCP (fake agent, no tokens).
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, rmSync, mkdtempSync, symlinkSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MIN_CLAUDE_CODE } from "../src/mcp/host-gate.ts";
// @ts-expect-error plain JS build script
import { bundle, bundleBoard, bundleLive, bundleMessage } from "../scripts/build.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const server = join(root, "plugin/dist/server.mjs");
const cleanEnv = () => {
  const env = { ...process.env } as Record<string, string>;
  delete env.SHIPGANG_CHILD;
  delete env.GROK_SESSION_ID;
  return env;
};

function issue(home: string, action: Record<string, unknown>) {
  const result = spawnSync(process.execPath, [join(root, "plugin/dist/intent.mjs")], {
    env: { HOME: home }, input: JSON.stringify(action), encoding: "utf8", timeout: 3000,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test("plugin, relay, package and runtime versions agree", () => {
  const read = (name: string) => readFileSync(join(root, name), "utf8");
  const { version } = JSON.parse(read("package.json"));
  for (const path of ["plugin/.claude-plugin/plugin.json", "plugin/skills/relay-message/scripts/.claude-plugin/plugin.json"]) {
    assert.equal(JSON.parse(read(path)).version, version, path);
  }
  const listed: { name: string; version: string }[] = JSON.parse(read(".claude-plugin/marketplace.json")).plugins;
  assert.deepEqual(listed.map(p => [p.name, p.version]), [["shipgang", version]]);
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.version, version);
  assert.equal(lock.packages[""].version, version);
  for (const path of ["src/index.ts", "src/acp/link.ts", "src/hub/main.ts"]) {
    assert.ok(read(path).includes('name: "shipgang", version: "' + version + '"'), path);
  }
});

test("building a checkout with spaces from another cwd emits all executables", t => {
  const base = mkdtempSync(join(tmpdir(), "shipgang build "));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, "scripts"));
  const build = join(base, "scripts/build.mjs");
  copyFileSync(join(root, "scripts/build.mjs"), build);
  mkdirSync(join(base, "plugin"));
  for (const dir of ["src", "orca", "plugin/shared", "node_modules"]) symlinkSync(join(root, dir), join(base, dir), "dir");
  const out = join(base, "build output");
  const result = spawnSync(process.execPath, [build, out], { cwd: tmpdir(), encoding: "utf8", timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(out).sort(), ["THIRD_PARTY_NOTICES.txt", "board", "build.json", "channel.mjs", "hub.mjs", "intent.mjs", "live.mjs", "live.mjs.LICENSE.txt", "message.mjs", "orca.mjs", "relay.mjs", "relay.mjs.LICENSE.txt", "report.mjs", "server.mjs", "watch.mjs", "worker.mjs"]);
});

test("committed bundles match src (run npm run build)", async () => {
  const out = mkdtempSync(join(tmpdir(), "sg-dist-"));
  await Promise.all([bundle(out), bundleLive(join(out, "live.mjs")), bundleMessage(join(out, "message.mjs")), bundleBoard(join(out, "board"))]);
  const shipped: Record<string, string> = {
    "live.mjs": "plugin/skills/live-chat/scripts/live.mjs",
    "live.mjs.LICENSE.txt": "plugin/skills/live-chat/scripts/live.mjs.LICENSE.txt",
    "message.mjs": "plugin/skills/relay-message/scripts/message.mjs",
  };
  for (const f of readdirSync(out, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name).slice(out.length + 1))) {
    const path = shipped[f] ?? "plugin/dist/" + f;
    assert.ok(readFileSync(join(out, f)).equals(readFileSync(join(root, path))), `${path} is stale`);
  }
});
test("standalone servers do not offer pane actions", async () => {
  const mcp = new Client({ name: "standalone-test", version: "0" });
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: cleanEnv(), stderr: "ignore" }));
  try {
    const names = (await mcp.listTools()).tools.map(t => t.name);
    assert.ok(names.includes("agent_list"));
    assert.ok(!names.includes("agent_panel"));
    assert.ok(!names.includes("agent_manage"));
    const list = await mcp.callTool({ name: "agent_list", arguments: {} });
    assert.deepEqual(list.structuredContent, { sessions: [] });
  } finally { await mcp.close(); }
});

test("bundled server drives an agent over MCP", async () => {
  const home = mkdtempSync(join(tmpdir(), "sg-bundle-"));
  const cwd = mkdtempSync(join(home, "workspace-"));
  symlinkSync(home, join(cwd, "alias"));
  const config = join(home, "agents.json");
  writeFileSync(config, JSON.stringify({ agents: { fake: { command: process.execPath, args: [join(root, "test/fake-agent.mjs")], env: { FAKE_ID: "fake-session-unsafe/suffix" } } } }));
  const mcp = new Client({ name: "claude-code", version: MIN_CLAUDE_CODE! });
  await mcp.connect(new StdioClientTransport({
    command: process.execPath, args: [server, "--panel"],
    env: { ...cleanEnv(), HOME: home, SHIPGANG_HOME: home, SHIPGANG_CONFIG: config }, stderr: "ignore",
  }));
  try {
    const call = async (name: string, args: Record<string, unknown>) => ((await mcp.callTool({ name, arguments: args })) as any).content[0].text as string;
    const panel = (await mcp.listTools()).tools.find(tool => tool.name === "agent_panel");
    assert.equal((panel?.inputSchema.properties?.message as { maxLength: number } | undefined)?.maxLength, 16_384);
    const list = () => mcp.callTool({ name: "agent_list", arguments: {} });
    for (const path of ["/", home, join(cwd, "alias"), cwd + "/.."]) {
      assert.match(await call("agent_new", { agent: "fake", cwd: path }), /project directory/);
    }
    const opened = await call("agent_new", { agent: "fake", cwd });
    const session = opened.match(/^session: (\S+)/m)![1];
    const watch = opened.match(/node '?(.+watch\.mjs)'? /)![1];
    assert.equal(watch, join(root, "plugin/dist/watch.mjs"));
    assert.ok(existsSync(watch));
    const r = await call("agent_send", { session, text: "go", label: "Test retry logic", wait_ms: 5000 });
    assert.match(r, /status: done/);
    assert.match(r, /Hello\ndone/);
    const result = await list();
    assert.match((result.content as any)[0].text, /fake · done/);
    const seconds = (result.structuredContent as { sessions: { seconds: number }[] }).sessions[0].seconds;
    assert.ok(Number.isInteger(seconds) && seconds >= 0);
    assert.deepEqual(result.structuredContent, { panelProtocol: "intent-v1", sessions: [{
      id: session, agent: "fake", cwd, sandbox: "none", transcript: opened.match(/transcript: (.+)/)![1],
      origin: "claude", canSend: true, label: "Test retry logic", status: "done", seconds, stop: "end_turn", current: "", recent: ["✓ Execute `npm test`"],
    }] });
    const inspect = async () => {
      const result = await mcp.callTool({ name: "agent_list", arguments: { detail: session } });
      return (result.structuredContent as { sessions: { revision: string; response: string }[] }).sessions[0];
    };
    const { revision, response } = await inspect();
    assert.equal(response, "Hello\ndone");
    const action = { session, revision, message: "from pane" };
    const submit = (args: Record<string, unknown>) => mcp.callTool({ name: "agent_panel", arguments: args });
    assert.equal((await submit(action)).isError, true);
    const intent = issue(home, action);
    const dir = join(home, ".shipgang-panel");
    const names = readdirSync(dir);
    assert.equal(names.length, 1);
    assert.equal(readFileSync(join(dir, names[0])).length, 0);
    const signed = { ...action, intent };
    for (const wrong of [{ message: "wrong" }, { revision: "wrong" }, { session: "wrong" }, { request: "wrong" }]) {
      assert.equal((await submit({ ...signed, ...wrong })).isError, true);
    }
    assert.equal((await inspect()).revision, revision);
    const pair = await Promise.all([submit(signed), submit(signed)]);
    assert.equal(pair.filter(x => !x.isError).length, 1);
    assert.deepEqual(readdirSync(dir), []);
    assert.equal((await submit({ ...action, intent: issue(home, action) })).isError, true);
    const user = await call("agent_wait", { session, wait_ms: 5000 });
    assert.match(user, /User turn/);
    assert.doesNotMatch(user, /Hello/);
    assert.equal((await inspect()).response, "Hello\ndone");
    const short = opened.match(/watch\.mjs ([0-9a-f]{8})\)/)![1];
    assert.match(await call("agent_close", { session: short }), /closed fake-session-unsafe\/suffix/);
    assert.deepEqual((await list()).structuredContent, { panelProtocol: "intent-v1", sessions: [] });
  } finally {
    await mcp.close();
  }
});

test("bundled server stands down inside an agent session", () => {
  for (const v of ["SHIPGANG_CHILD", "GROK_SESSION_ID"]) {
    const r = spawnSync(process.execPath, [server], { env: { ...cleanEnv(), [v]: "1" }, input: "", encoding: "utf8", timeout: 10_000 });
    assert.equal(r.status, 0);
    assert.match(r.stderr, /not serving/);
  }
});
