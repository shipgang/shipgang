import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { AgentRow } from "../plugin/types/index.d.ts";
import { MIN_CLAUDE_CODE } from "../src/mcp/host-gate.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const workers = 12;
const rounds = 12;

test("12 simultaneous ACP sessions: 144 pane sends, 144 concurrent replays, no output theft", async t => {
  const home = mkdtempSync(join(tmpdir(), "sg-load-"));
  const client = new Client({ name: "claude-code", version: MIN_CLAUDE_CODE! });
  t.after(async () => {
    await client.close();
    rmSync(home, { recursive: true, force: true });
  });
  const cwd = mkdtempSync(join(home, "workspace-"));
  const config = join(home, "agents.json");
  writeFileSync(config, JSON.stringify({ agents: { echo: {
    command: process.execPath, args: [join(root, "test/fake-agent.mjs")], env: { FAKE_MODE: "commands", FAKE_UNIQUE_ID: "1" },
  } } }));
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [join(root, "plugin/dist/server.mjs"), "--panel"], cwd: home,
    env: { HOME: home, SHIPGANG_HOME: home, SHIPGANG_CONFIG: config }, stderr: "ignore",
  }));
  await client.listTools();
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
  async function list(detail?: string) {
    const result = await call("agent_list", { detail });
    return (result.structuredContent as { sessions: AgentRow[] }).sessions;
  }
  const inspect = async (session: string) => (await list(session)).find(row => row.id === session)!;
  const results = await Promise.allSettled(Array.from({ length: workers }, async (_, i) => {
    const start = await call("agent_new", { agent: "echo", cwd });
    assert.ok(!start.isError);
    const session = (start.content as { text: string }[])[0].text.match(/^session: (.+)$/m)![1];
    try {
      for (let n = 0; n < rounds; n++) {
        const { revision } = await inspect(session);
        const message = "worker " + i + " round " + n;
        const action = { session, revision, message };
        const ticket = spawnSync(process.execPath, [join(root, "plugin/dist/intent.mjs")], {
          env: { HOME: home }, input: JSON.stringify(action), encoding: "utf8", timeout: 3000,
        });
        assert.equal(ticket.status, 0, ticket.stderr);
        const submit = () => call("agent_panel", { ...action, intent: ticket.stdout.trim() });
        const attempts = await Promise.all([submit(), submit()]);
        assert.equal(attempts.filter(a => a.isError).length, 1);
        const normal = await call("agent_wait", { session, wait_ms: 5000 });
        assert.ok(!normal.isError && !JSON.stringify(normal.content).includes(message));
        const after = await inspect(session);
        assert.equal(after.status, "done");
        assert.equal(after.response, message);
      }
    } finally { assert.ok(!(await call("agent_close", { session })).isError); }
  }));
  for (const result of results) if (result.status === "rejected") throw result.reason;
  assert.equal((await list()).length, 0);
  assert.equal(readdirSync(join(home, "transcripts")).length, workers);
  assert.deepEqual(readdirSync(join(home, ".shipgang-panel")), []);
});
