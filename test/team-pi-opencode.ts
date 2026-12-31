// Opt-in, outside npm test: Pi (pi-acp 0.0.36 with pi-coding-agent 1.10.0) and OpenCode 2.5.1 against a scripted local
// chat-completions server, offline in a container. Use the test/team-codex.ts tar command (including host-gate.ts and
// plugin.json), replacing team-codex.ts with team-pi-opencode.ts. Use an 1800 MiB /tmp tmpfs and replace adapter/ with
// bin/ holding linux-arm64 node and opencode executables, and pin2/ holding an npm cache warmed with
//   npm exec --yes --ignore-scripts --package=pi-acp@0.0.36 --package=@earendil-works/pi-coding-agent@1.10.0 -- /usr/bin/true
// Inside, with PATH=/tmp/bin:/usr/local/bin:/usr/bin:/bin, run node test/team-pi-opencode.ts --offline-container in /tmp/app.
import type { AgentRow, Manager } from "../plugin/types/index.d.ts";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { teamPrompt } from "../plugin/shared/team-prompt.ts";
import { promptHash, setup } from "./team-fixture.ts";

const done = "Loopback completed";
function stream(res: ServerResponse, model: string, code?: string) {
  const id = "call_" + randomUUID();
  const delta = code ? { tool_calls: [{ index: 0, id, type: "function", function: { name: "execute", arguments: JSON.stringify({ code }) } }] } : { content: done };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const choice of [{ delta: { role: "assistant", ...delta }, finish_reason: null }, { delta: {}, finish_reason: code ? "tool_calls" : "stop" }]) {
    res.write("data: " + JSON.stringify({ id, model, object: "chat.completion.chunk", created: 1, choices: [{ index: 0, ...choice }] }) + "\n\n");
  }
  res.end("data: [DONE]\n\n");
}

function configure(home: string, url: string) {
  const pi = home + "/.pi/agent";
  const oc = home + "/.config/opencode";
  mkdirSync(pi, { recursive: true });
  mkdirSync(oc, { recursive: true });
  const save = (name: string, data: object) => writeFileSync(name, JSON.stringify(data));
  save(pi + "/models.json", { providers: { fixture: { baseUrl: url, api: "openai-completions", apiKey: "fake",
    models: ["first", "second"].map(id => ({ id, reasoning: true })) } } });
  save(pi + "/settings.json", { defaultProvider: "fixture", defaultModel: "first" });
  const model = { capabilities: { tools: true, input: ["text"], output: ["text"] }, cost: { input: 0, output: 0 },
    limit: { context: 100000, output: 10000 }, variants: [{ id: "low" }, { id: "high" }] };
  save(oc + "/opencode.json", { update: "disable", model: "fixture/first", providers: { fixture: {
    name: "Fixture", package: "aisdk:@ai-sdk/openai-compatible", settings: { baseURL: url, apiKey: "fake" },
    models: { first: { ...model, name: "First" }, second: { ...model, name: "Second" } },
  } } });
  save(home + "/models.json", {});
  save(home + "/test-agents.json", { agents: {
    pi: { env: { PI_OFFLINE: "1", npm_config_cache: "/tmp/pin2", npm_config_offline: "true" } },
    opencode: { env: { OPENCODE_MODELS_PATH: home + "/models.json", OPENCODE_DISABLE_MODELS_FETCH: "1" } },
  } });
}

for (const agent of ["pi", "opencode"]) test(agent + " offline ACP", { timeout: 60000 }, async t => {
  assert.equal(process.platform, "linux");
  assert.ok(process.argv.includes("--offline-container"));
  assert.equal(process.getuid!(), 1000);
  assert.equal(process.env.HOME, "/tmp/empty");
  assert.match(readFileSync("/proc/self/mounts", "utf8"), /^tmpfs \/tmp tmpfs /m);
  assert.ok(Object.values(networkInterfaces()).flat().every(address => address?.internal));
  const { home, cwd, connect } = setup(t);
  let promptId = "";
  const mcp = agent === "opencode";
  if (mcp) assert.equal(execFileSync("opencode", ["--version"], { encoding: "utf8" }).trim(), "opencode v2.5.1");
  let failure: unknown, step = 0;
  const server = createServer(async (req, res) => {
    try {
      if (req.url !== "/v1/chat/completions") return void res.writeHead(404).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString();
      const { model, tools, messages } = JSON.parse(body);
      if (!tools) return stream(res, model);
      assert.ok(body.includes(cwd));
      assert.equal(model, promptId ? "first" : "second");
      if (!promptId || !mcp) return stream(res, model);
      assert.ok(body.includes("Team MCP promptId: " + promptId));
      assert.ok(tools.some((item: { function: { name: string } }) => item.function.name === "execute"));
      const last = messages.at(-1);
      if (step === 0) {
        assert.equal(last.role, "user");
        step++;
        return stream(res, model, 'return await tools["team-worker"].worker_probe()');
      }
      assert.equal(last.role, "tool");
      const result = JSON.parse(last.content);
      if (step === 1) {
        assert.equal(result.available, true);
        assert.equal((await pool()).rows[0].mcp, "available");
        const call = (name: string, args: object) => 'await tools["team-worker"].worker_' + name + '(' +
          JSON.stringify({ promptId, requestId: randomUUID(), ...args }) + ')';
        step++;
        return stream(res, model, "return [" + [call("claim", { paths: ["proof.txt"] }),
          call("send", { to: "user", body: "Worker online" }), call("submit", { evidence: "Tool evidence" })].join(",") + "]");
      }
      assert.equal(step++, 2);
      assert.ok(result[0].claim > 0 && result[1].seq > 0 && result[2].seq > 0);
      stream(res, model);
    } catch (error) { failure ??= error; res.writeHead(400).end(); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  configure(home, "http://127.0.0.1:" + addr.port + "/v1");
  const a = await connect();
  const pool = async () => (await a.call("team_view", { tab: "workers" })).pool;
  const list = async (detail?: string) => {
    const result = await a.client.callTool({ name: "agent_list", arguments: { manager: "settings", detail } });
    return result.structuredContent as { sessions: AgentRow[]; manager: Manager };
  };
  const manage = (action: object) => a.call("agent_manage", a.sign(action, ""));
  const { session, instance: ordinary } = await manage({ op: "create", server: (await list()).manager.server, agent, alias: "", cwd });
  const details = async () => (await list(session)).sessions[0];
  let row = await details();
  assert.equal(row.instance, ordinary);
  if (mcp) assert.equal(row.settings!.find(s => s.id === "mode")?.writable, false);
  for (const [id, value] of [["model", "fixture/second"], [mcp ? "effort" : "thought_level", "high"]]) {
    await manage({ op: "configure", session, revision: row.revision, id, value });
    row = await details();
  }
  assert.equal(row.telemetry?.model, "fixture/second");
  assert.equal(row.telemetry?.effort, "high");
  const action = { session, revision: row.revision, message: "Ordinary fixture" };
  const intent = execFileSync(process.execPath, [import.meta.dirname + "/../plugin/dist/intent.mjs"], {
    env: { HOME: home }, input: JSON.stringify(action), encoding: "utf8",
  }).trim();
  const direct = await a.client.callTool({ name: "agent_panel", arguments: { ...action, intent } });
  assert.ok(!direct.isError);
  const limit = Date.now() + 12000;
  while ((row = await details()).status === "running" && Date.now() < limit) await delay(80);
  if (failure) throw failure;
  assert.equal(row.response?.trim(), done);
  await manage({ op: "close", session, revision: row.revision });

  await a.control({ op: "create", board: "offline", cwd });
  const start = { ...await a.ref(), op: "start_worker", agent, launch: (await pool()).launch };
  if (!mcp) assert.match(await a.control({ ...start, mcp: true }, true), /UNSUPPORTED/);
  const { instance } = await a.control({ ...start, ...(mcp && { mcp: true }) });
  const until = Date.now() + 15000;
  while ((await pool()).rows[0].state === "starting" && Date.now() < until) await delay(100);
  const worker = (await pool()).rows[0];
  assert.equal(worker.state, "idle");
  assert.equal(worker.mcp, mcp ? "pending" : undefined);
  const mutate = async (action: object) => a.call("team_change", { ...await a.ref(), requestId: randomUUID(), action });
  await mutate({ op: "plan", tasks: [{ title: "Adapter test", brief: "Team fixture only" }] });
  await mutate({ op: "assign", id: 1, instance });
  const detail = () => a.call("team_view", { tab: "board", id: 1 });
  const { tasks: [task], pool: roster } = await detail();
  promptId = roster.rows[0].offer;
  await a.control({ ...await a.ref(), op: "dispatch", id: 1, instance, offer: promptId,
    promptHash: promptHash(teamPrompt(task, cwd, mcp ? promptId : undefined)), generation: task.generation, taskRevision: task.revision });
  const deadline = Date.now() + 15000;
  let end = await detail();
  while (!failure && end.tasks[0].state === "running" && Date.now() < deadline && !end.pool.rows[0].pending) {
    await delay(100);
    end = await detail();
  }
  if (failure) throw failure;
  assert.equal(end.tasks[0].state, "in_review");
  assert.equal(end.run.result.text.trim(), done);
  assert.equal(end.run.result.stop, "end_turn");
  if (mcp) {
    assert.equal(step, 3);
    assert.equal(end.proposal.evidence, "Tool evidence");
    const inbox = await a.call("team_view", { tab: "inbox", id: 1 });
    assert.ok(inbox.events.some((e: { body: string }) => e.body === "Worker online"));
    const { claims } = await a.call("team_read", { tab: "claims" });
    assert.equal(claims[0].stale, true);
  }
  await a.control({ ...await a.ref(), op: "close_worker", instance });
  assert.deepEqual((await pool()).rows, []);
});
