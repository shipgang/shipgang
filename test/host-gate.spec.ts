// A Claude Code too old to load the pane hooks must not offer pane-only tools to the model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MIN_CLAUDE_CODE, PANE_ONLY, paneAllowed } from "../src/mcp/host-gate.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the minimum comes from the plugin's engines range", () => {
  const { engines } = JSON.parse(readFileSync(join(root, ".claude-plugin/plugin.json"), "utf8"));
  assert.equal(">=" + MIN_CLAUDE_CODE, engines["claude-code"]);
  const [major, minor, patch] = MIN_CLAUDE_CODE!.split(".").map(Number);
  assert.equal(paneAllowed({ name: "claude-code", version: MIN_CLAUDE_CODE }), true);
  assert.equal(paneAllowed({ name: "claude-code", version: `${major}.${minor}.${patch! - 1}` }), false);
  assert.equal(paneAllowed({ name: "claude-code", version: `${major}.${minor! + 1}.0` }), true);
  for (const client of [undefined, {}, { name: "claude-code" }, { name: "claude-code", version: "latest" }, { name: "other", version: "99.0.0" }]) {
    assert.equal(paneAllowed(client), false, JSON.stringify(client));
  }
});

async function connect(info: { name: string; version: string }) {
  const client = new Client(info);
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [join(root, "dist/server.mjs"), "--panel"], env: { PATH: process.env.PATH ?? "" }, stderr: "ignore",
  }));
  return { client, names: (await client.listTools()).tools.map(tool => tool.name) };
}

test("an older Claude Code or another client can neither list nor call pane tools", async () => {
  for (const info of [{ name: "claude-code", version: "2.1.322" }, { name: "claude-code", version: "unknown" }, { name: "inspector", version: "1.0.0" }]) {
    const { client, names } = await connect(info);
    try {
      assert.ok(names.includes("agent_list"), info.name);
      for (const name of PANE_ONLY) assert.ok(!names.includes(name), name + " offered to " + JSON.stringify(info));
      const call = await client.callTool({ name: "agent_panel", arguments: { session: "x", revision: "x", message: "x" } });
      assert.equal(call.isError, true);
      assert.match((call.content as { text: string }[])[0]!.text, /agent_panel disabled/);
    } finally { await client.close(); }
  }
});

test("a supported Claude Code gets the pane tools and no notice", async () => {
  const { client, names } = await connect({ name: "claude-code", version: MIN_CLAUDE_CODE! });
  try {
    for (const name of PANE_ONLY) assert.ok(names.includes(name), name);
  } finally { await client.close(); }
});

test("a client that lists tools before initialized sees pane tools only once a supported host is confirmed", async t => {
  for (const [version, allowed] of [[MIN_CLAUDE_CODE!, true], ["2.1.322", false]] as const) {
    const server = spawn(process.execPath, [join(root, "dist/server.mjs"), "--panel"], { env: { PATH: process.env.PATH ?? "" }, stdio: ["pipe", "pipe", "ignore"] });
    t.after(() => server.kill());
    const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
    const send = (message: object) => server.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    const next = async () => JSON.parse(String((await lines.next()).value));
    const paneTools = async (id: number) => {
      send({ id, method: "tools/list" });
      return (await next()).result.tools.filter((tool: { name: string }) => PANE_ONLY.has(tool.name)).length;
    };
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version } } });
    await next();
    assert.equal(await paneTools(2), 0);
    send({ method: "notifications/initialized" });
    if (allowed) assert.equal((await next()).method, "notifications/tools/list_changed");
    assert.equal(await paneTools(3), allowed ? PANE_ONLY.size : 0, version);
    server.stdin.end();
    await once(server, "exit");
  }
});
