// Opt-in, outside npm test, macOS: the installed Grok CLI with a throwaway profile and a scripted loopback
// chat-completions server, no upstream. It sends one synthetic task, so run it only with a trusted local CLI and account:
//   node test/team-grok-stop.ts --local-loopback
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { teamPrompt } from "../plugin/shared/team-prompt.ts";
import type { TeamSnapshot } from "../plugin/types/index.d.ts";
import { promptHash, setup } from "./team-fixture.ts";

const model = "gpt-5.4-nano";
const probe = "team-worker__worker_probe";

function stream(index: number, name: string, args: object) {
  const call = { index: 0, id: "call_" + index, type: "function", function: { name, arguments: JSON.stringify(args) } };
  const chunk = (delta: object, finish_reason: string | null) => "data: " + JSON.stringify({
    id: "chatcmpl-" + index, object: "chat.completion.chunk", model, created: Math.floor(Date.now() / 1000),
    choices: [{ index: 0, delta, finish_reason }],
  }) + "\n\n";
  return chunk({ role: "assistant", tool_calls: [call] }, null) + chunk({}, "tool_calls") + "data: [DONE]\n\n";
}

test("Grok read-only · discover Team probe and Stop at permission without approval", { timeout: 120_000 }, async t => {
  assert.ok(process.platform === "darwin" && process.argv.length === 3 && process.argv[2] === "--local-loopback",
    "Requires macOS, local Grok and explicit --local-loopback");
  const { connect, home, cwd } = setup(t);
  const profile = join(home, ".grok"), key = randomUUID();
  const brief = "Stop fixture " + randomUUID() + ". Discover only the Team worker_probe, request it once, no other actions.";
  let promptId = "", calls = 0;
  const server = createServer(async (req, res) => {
    try {
      if (!promptId || req.method !== "POST" || req.url !== "/v1/chat/completions" || req.headers.authorization !== "Bearer " + key) {
        res.writeHead(403).end();
        return;
      }
      let raw = "";
      req.setEncoding("utf8");
      for await (const part of req) {
        raw += part;
        if (raw.length > 350_000) throw new Error();
      }
      const data = JSON.parse(raw);
      const offered = (name: string) => data.tools?.some((s: { function?: { name: string } }) => s.function?.name === name);
      // Auxiliary requests and other integrations must never receive a scripted tool call.
      if (data.model !== model || data.stream !== true || !raw.includes(brief) || !raw.includes("Team MCP promptId: " + promptId)
        || !offered("search_tool") || !offered("use_tool")) throw new Error();
      const last = data.messages.at(-1);
      let body: string;
      if (!calls) body = stream(1, "search_tool", { query: "worker_probe" });
      else if (calls === 1 && last?.role === "tool" && last.tool_call_id === "call_1" && JSON.stringify(last.content).includes(probe)) {
        body = stream(2, "use_tool", { tool_name: probe, tool_input: {} });
      } else throw new Error();
      calls++;
      res.writeHead(200, { "content-type": "text/event-stream" }).end(body);
    } catch { res.writeHead(400).end(); }
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  mkdirSync(profile);
  writeFileSync(join(profile, "config.toml"), [
    '[models]', 'default = "' + model + '"', '[model."' + model + '"]', 'model = "' + model + '"', 'name = "' + model + '"',
    'base_url = "http://127.0.0.1:' + addr.port + '/v1"', 'env_key = "FIXTURE_API_KEY"',
    'api_backend = "chat_completions"', 'context_window = 128000',
  ].join("\n"));
  const env = { HOME: homedir(), GROK_HOME: profile, TMPDIR: home, FIXTURE_API_KEY: key };
  writeFileSync(join(home, "test-agents.json"), JSON.stringify({ agents: { grok: { env, defaultSandbox: "read-only" } } }));
  const a = await connect();
  await a.control({ op: "create", board: "smoke", cwd });
  const pool = async () => (await a.call("team_view", { tab: "workers" })).pool;
  const { instance } = await a.control({ ...await a.ref(), op: "start_worker", agent: "grok", launch: (await pool()).launch, mcp: true });
  const readyBy = Date.now() + 40_000;
  while ((await pool()).rows[0]?.state === "starting" && Date.now() < readyBy) await delay(250);
  const started = (await pool()).rows[0];
  if (started.state === "failed") await a.control({ ...await a.ref(), op: "close_worker", instance });
  assert.equal(started.state, "idle", started.reason ?? "Grok worker not idle");
  const change = async (action: object) => a.call("team_change", { ...await a.ref(), requestId: randomUUID(), action });
  await change({ op: "plan", tasks: [{ title: "Permission Stop", brief }] });
  await change({ op: "assign", id: 1, instance });
  const detail = (): Promise<TeamSnapshot> => a.call("team_view", { tab: "board", id: 1 });
  const page = await detail(), task = page.tasks[0], worker = page.pool!.rows[0];
  assert.ok(worker.state === "idle" && worker.agent === "grok" && worker.instance === instance && worker.model === model);
  assert.ok(worker.sandbox === "read-only" && worker.offer && worker.policy && worker.mcp === "pending");
  assert.ok(task.brief === brief && task.assignee === instance);
  promptId = worker.offer;
  const binding = { id: 1, instance, promptId };
  const sent = await a.control({ ...await a.ref(), op: "dispatch", id: 1, instance, offer: promptId,
    promptHash: promptHash(teamPrompt(task, page.current!.cwd, promptId)), generation: task.generation, taskRevision: task.revision });
  assert.equal(sent.promptId, promptId);
  const until = Date.now() + 45_000;
  let p = await detail();
  while (!p.pool!.rows[0].pending && p.tasks[0].state === "running" && Date.now() < until) {
    await delay(200);
    p = await detail();
  }
  const atStop = p.pool!.rows[0], callsAtStop = calls;
  if (p.tasks[0].state === "running") await a.control({ ...await a.ref(), ...binding, op: "stop_run" });
  const stoppedBy = Date.now() + 15_000;
  while (p.tasks[0].state === "running" && Date.now() < stoppedBy) {
    await delay(150);
    p = await detail();
  }
  if (p.tasks[0].state !== "running") await a.control({ ...await a.ref(), op: "close_worker", instance });
  assert.equal(calls, 2);
  assert.equal(callsAtStop, 2);
  assert.equal(atStop.state, "needs_input");
  assert.equal(atStop.mcp, "pending");
  assert.equal(atStop.pending?.kind, "permission");
  assert.equal(atStop.promptId, promptId);
  assert.equal(p.run?.result?.stop, "cancelled");
  assert.equal(p.run?.promptId, promptId);
  assert.equal(p.tasks[0].attempt, 1);
  assert.equal(p.tasks[0].state, "cancelled");
  assert.equal(p.pool!.rows[0].state, "quarantined");
  assert.equal((await pool()).rows.length, 0);
  assert.equal(readdirSync(cwd).length, 0);
});
