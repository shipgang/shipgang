import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { teamPrompt } from "../plugin/shared/team-prompt.ts";
import type { TeamSnapshot, TeamWorker } from "../plugin/types/index.d.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MIN_CLAUDE_CODE } from "../src/mcp/host-gate.ts";

export const promptHash = (value: string) => createHash("sha256").update(value).digest().join(".");
const root = join(import.meta.dirname, "..");

export function setup(t: TestContext, skew = false) {
  const home = mkdtempSync(join(tmpdir(), "team-mcp-"));
  const cwd = mkdtempSync(join(home, "project-"));
  const clients: Client[] = [];
  const config = join(home, "test-agents.json");
  const agent = { command: process.execPath, args: [join(root, "test/fake-agent.mjs")] };
  writeFileSync(config, JSON.stringify({ agents: {
    fixture: agent,
    survivor: { ...agent, env: { FAKE_MODE: "survivor", FAKE_MARKER: join(home, "survivor") } },
    ...Object.fromEntries(["tools-mail", "tools-late", "tools-offline", "tools-drop", "tools-block", "commands", "team-question", "two-perms", "masked-permission", "slow", "crash", "excerpt", "no-stop", "secret-error"].map(mode =>
      [mode, { ...agent, env: { FAKE_MODE: mode, FAKE_ID: "dedicated-" + mode } }])),
    unbound: { ...agent, defaultSandbox: "read-only" },
    mapped: { ...agent, defaultSandbox: "read-only", sandboxEnv: "FIXTURE_PROFILE", env: { FAKE_MODE: "verify-profile" } },
    tools: { ...agent, env: { FAKE_UNIQUE_ID: "1", FAKE_MODE: "tools-mail" } },
    unique: { ...agent, env: { FAKE_UNIQUE_ID: "1", FAKE_MODE: "team-question" } },
    worker: { ...agent, env: { FAKE_ID: "worker-session-567890", FAKE_MODE: "config-select" } },
    hanging: { ...agent, env: { FAKE_ID: "worker-start", FAKE_MODE: "hang-init" } },
    refused: { ...agent, env: { FAKE_MODE: "verify-profile", FIXTURE_PROFILE: "missing" }, mode: "full" },
    broken: { ...agent, env: { FAKE_ID: "worker-fail", FAKE_MODE: "set-mode-fail" }, mode: "full" },
    remote: { url: "ws://127.0.0.1:1" },
  } }));
  t.after(async () => {
    await Promise.all(clients.map(c => c.close()));
    rmSync(home, { recursive: true, force: true });
  });
  async function connect(path?: string) {
    const client = new Client({ name: "claude-code", version: MIN_CLAUDE_CODE! });
    clients.push(client);
    const transport = new StdioClientTransport({
      command: process.execPath, args: [...(skew ? ["--import", join(root, "test/elapsed-clock.mjs")] : []), join(root, "plugin/dist/server.mjs"), "--panel"], cwd: home,
      env: { HOME: home, SHIPGANG_HOME: home, SHIPGANG_CONFIG: config, ...(path && { PATH: path }) }, stderr: "ignore",
    });
    await client.connect(transport);
    await client.listTools();
    const call = async (name: string, args: object, refused = false) => {
      const result = await client.callTool({ name, arguments: { ...args } });
      const text = (result.content as { text: string }[])[0].text;
      assert.equal(!!result.isError, refused, name + ": " + text.slice(0, 200));
      return refused ? text : JSON.parse(text);
    };
    const sign = (action: object, prefix = "team-v1:") => {
      const payload = JSON.stringify(action);
      const issued = spawnSync(process.execPath, [join(root, "plugin/dist/intent.mjs")], {
        env: { HOME: home }, input: JSON.stringify({ payload: prefix + payload }), encoding: "utf8", timeout: 3000,
      });
      assert.equal(issued.status, 0, issued.stderr);
      return { payload, intent: issued.stdout.trim() };
    };
    const control = (action: object, refused = false) => call("team_control", sign(action), refused);
    const ref = async () => {
      const { board, epoch, revision } = (await call("team_view", { tab: "board" })).current;
      return { board, epoch, revision };
    };
    return { call, control, ref, sign, client, transport };
  }
  return { connect, cwd, home };
}

export async function prepared(t: TestContext, agent: string, skew = false) {
  const { connect, cwd, home } = setup(t, skew);
  const a = await connect();
  await a.control({ op: "create", board: "work", cwd });
  const page = (id = 1): Promise<TeamSnapshot> => a.call("team_view", { tab: "board", id });
  const { pool } = await a.call("team_view", { tab: "workers" });
  const { instance } = await a.control({ op: "start_worker", agent, launch: pool.launch, ...await a.ref(), ...(agent.startsWith("tools-") && { mcp: true }) });
  const mutate = async (action: object, refused = false) => a.call("team_change", { ...await a.ref(), requestId: randomUUID(), action }, refused);
  await mutate({ op: "plan", tasks: [
    { title: "Label only", owner: agent, brief: "Read src only. No edits.\n  Second line.", criteria: "Cite tests" },
    { title: "Child", depends: [1], brief: "not yet" }, { title: "Other task", brief: "test" },
  ] });
  const row = (p: TeamSnapshot) => p.pool!.rows.find(w => w.instance === instance)!;
  const until = (state: TeamWorker["state"]) => t.waitFor(async () => {
    const p = await page();
    assert.equal(row(p)?.state, state, JSON.stringify(row(p)));
    return p;
  }, { interval: 40, timeout: 7000 });
  const idle = await until("idle");
  assert.equal(row(idle).offer, undefined);
  await mutate({ op: "assign", id: 1, instance: randomUUID() }, true);
  const assignment = { ...await a.ref(), requestId: randomUUID(), action: { op: "assign", id: 1, instance } };
  await a.call("team_change", assignment);
  const review = async () => {
    const p = await page();
    assert.equal(p.tasks[0].assignee, instance);
    assert.ok(row(p).offer && row(p).policy);
    return { ...await a.ref(), op: "dispatch", id: 1, instance, offer: row(p).offer, promptHash: promptHash(teamPrompt(p.tasks[0], p.current!.cwd, row(p).mcp && row(p).mcp !== "unsupported" ? row(p).offer : undefined)),
      generation: p.tasks[0].generation, taskRevision: p.tasks[0].revision };
  };
  const run = async () => {
    const { promptId } = await a.control(await review());
    assert.ok(promptId);
    return { id: 1, instance, promptId };
  };
  return { ...a, connect, instance, cwd, home, assignment, page, row, until, mutate, review, run };
}
