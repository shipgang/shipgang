// Opt-in, outside npm test: Codex ACP and the Codex CLI against a scripted local Responses server, offline in a
// container; only inference is scripted. Stage app/ (this checkout with plugin/dist/ and node_modules/) and
// adapter/node_modules (@agentclientprotocol/codex-acp 2.13.0 and @openai/codex 0.172.0, linux-arm64), then run from the
// staging directory:
//   tar -cf - app/package.json app/plugin/.claude-plugin/plugin.json app/plugin/shared app/src/mcp/host-gate.ts \
//     app/test/team-fixture.ts app/test/team-codex.ts app/plugin/dist app/node_modules adapter/node_modules |
//     docker run --pull=never --rm --init -i --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges \
//       --user=1000:1000 --tmpfs /tmp:rw,exec,nosuid,nodev,size=1100m,mode=1777 -e HOME=/tmp/empty -e npm_config_offline=true \
//       node:22.18.0-bookworm-slim sh -ec 'cd /tmp; mkdir empty; tar -xf -; cd app; node test/team-codex.ts --offline-container'
// Pass the flag to the file, not to node --test. --init reaps the Codex processes that exit.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { teamPrompt } from "../plugin/shared/team-prompt.ts";
import { promptHash, setup } from "./team-fixture.ts";

const adapter = "/tmp/adapter/node_modules";
const executable = adapter + "/@openai/codex-linux-arm64/vendor/aarch64-unknown-linux-musl/bin/codex";
const brief = "Only use Team tools. No shell, delegation or filesystem edits.";
const finished = "Loopback fixture complete";
const marker = "private receipt";
const evidence = "Verified delivery";

function checkContainer() {
  assert.equal(process.platform, "linux");
  assert.equal(process.arch, "arm64");
  assert.ok(process.argv.includes("--offline-container"));
  assert.deepEqual(readdirSync("/tmp/empty"), []);
  assert.equal(process.getuid!(), 1000);
  assert.equal(process.env.HOME, "/tmp/empty");
  assert.match(readFileSync("/proc/self/mounts", "utf8"), /^tmpfs \/tmp tmpfs /m);
  assert.ok(Object.values(networkInterfaces()).flat().every(address => address?.internal));
  assert.equal(JSON.parse(readFileSync(adapter + "/@agentclientprotocol/codex-acp/package.json", "utf8")).version, "2.13.0");
  assert.equal(JSON.parse(readFileSync(adapter + "/@openai/codex/package.json", "utf8")).version, "0.172.0");
}

function response(index: number, item: object) {
  const id = "resp_" + index;
  return [
    { type: "response.created", response: { id } },
    { type: "response.output_item.done", item },
    { type: "response.completed", response: { id, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } } },
  ].map(event => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n").join("");
}

for (const mode of ["review", "Stop", "owner disconnect"]) test("Codex ACP with a loopback Responses provider · " + mode,
  { timeout: 45_000 }, async t => {
    checkContainer();
    const { connect, home, cwd } = setup(t);
    let a: Awaited<ReturnType<typeof connect>>;
    const claims = async () => (await a.call("team_read", { tab: "claims" })).claims;
    const inbox = async () => (await a.call("team_view", { tab: "inbox", id: 1 })).events;
    const mutate = async (action: object) => a.call("team_change", { ...await a.ref(), requestId: randomUUID(), action });
    let promptId = "", requests = 0, index = 0, incoming = 0, claim = 0;
    let failure: unknown, holding = false;
    const actions = ["probe", "read", "claim", "send", "inbox", "ack", "send", "renew_claim", "release_claim", "submit"];
    const server = createServer(async (req, res) => {
      try {
        if (req.url !== "/v1/responses") { res.writeHead(404).end(); return; }
        const chunks = [];
        for await (const part of req) chunks.push(part);
        const data = JSON.parse(Buffer.concat(chunks).toString());
        const done = { id: "msg_" + ++requests, type: "message", role: "assistant", content: [{ type: "output_text", text: finished }] };
        res.setHeader("content-type", "text/event-stream");
        // Codex also makes auxiliary requests without tools, e.g. to summarize the thread.
        if (!data.tools?.some((s: { name: string }) => s.name === "mcp__team_worker")) {
          res.end(response(requests, done));
          return;
        }
        assert.ok(promptId && JSON.stringify(data.input).includes("Team MCP promptId: " + promptId));
        const outputs = data.input.filter((x: { type: string }) => x.type === "function_call_output");
        assert.equal(outputs.length, index);
        if (index) {
          const last = outputs.at(-1);
          assert.equal(last.call_id, "call_" + (index - 1));
          const result = JSON.parse(last.output.at(-1).text);
          switch (index) {
            case 1: assert.equal(result.available, true); break;
            case 2: assert.deepEqual(result, { id: 1, attempt: 1, brief, criteria: "" }); break;
            case 3:
              claim = result.claim;
              assert.equal((await claims())[0].claim, claim);
              break;
            case 4: {
              const first = (await inbox()).find((e: { seq: number }) => e.seq === result.seq);
              assert.equal(first?.body, "Fixture online");
              await a.control({ ...await a.ref(), op: "apply", requestId: randomUUID(),
                action: { op: "run_message", id: 1, promptId, replyTo: result.seq, body: marker } });
              if (mode !== "review") {
                holding = true;
                return;
              }
              break;
            }
            case 5:
              assert.equal(result.events.length, 1);
              assert.equal(result.events[0].body, marker);
              incoming = result.events[0].seq;
              break;
            case 6: assert.equal(result.seq, incoming); break;
            case 7: assert.equal((await inbox()).find((e: { seq: number }) => e.seq === result.seq)?.replyTo, incoming); break;
            case 8: assert.deepEqual(result, { claim, version: 2 }); break;
            case 9: assert.deepEqual(await claims(), []); break;
            case 10: assert.ok(result.seq > 0); break;
          }
        }
        if (index === actions.length) { res.end(response(requests, done)); return; }
        const write = { promptId, requestId: randomUUID() };
        const args = [{}, { promptId }, { ...write, paths: ["proof.txt"] }, { ...write, to: "user", body: "Fixture online" },
          { promptId }, { ...write, seq: incoming }, { ...write, to: "user", replyTo: incoming, body: "Receipt confirmed" },
          { ...write, claim, version: 1 }, { ...write, claim, version: 2 }, { ...write, evidence }][index];
        const item = { type: "function_call", call_id: "call_" + index, namespace: "mcp__team_worker",
          name: "worker_" + actions[index++], arguments: JSON.stringify(args) };
        res.end(response(requests, item));
      } catch (error) {
        failure ??= error;
        res.writeHead(400).end();
      }
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    const codex = home + "/.codex";
    mkdirSync(codex);
    writeFileSync(codex + "/config.toml", [
      'model_provider = "fixture"', 'model = "gpt-5.4"', '[model_providers.fixture]', 'name = "local fixture"',
      'base_url = "http://127.0.0.1:' + addr.port + '/v1"', 'wire_api = "responses"',
      'requires_openai_auth = false', 'supports_websockets = false',
    ].join("\n"));
    const version = execFileSync(executable, ["--version"], { env: { HOME: home, CODEX_HOME: codex }, stdio: ["ignore", "pipe", "ignore"] });
    assert.equal(version.toString().trim(), "codex-cli 0.172.0");
    writeFileSync(home + "/test-agents.json", JSON.stringify({ agents: { fixture: {
      command: adapter + "/.bin/codex-acp", mode: "agent-full-access",
      env: { CODEX_PATH: executable, CODEX_HOME: codex, MODEL_PROVIDER: "fixture", OPENAI_API_KEY: "local-fixture-only" },
    } } }));
    a = await connect();
    await a.control({ op: "create", board: "test", cwd });
    const pool = async () => (await a.call("team_view", { tab: "workers" })).pool;
    const start = async () => {
      const { instance } = await a.control({ ...await a.ref(), op: "start_worker", agent: "fixture", mcp: true, launch: (await pool()).launch });
      const readyBy = Date.now() + 12_000;
      while ((await pool()).rows[0].state === "starting" && Date.now() < readyBy) await delay(100);
      assert.equal((await pool()).rows[0].state, "idle");
      return instance;
    };
    const instance = await start();
    await mutate({ op: "plan", tasks: [{ title: "Offline adapter test", brief }] });
    await mutate({ op: "assign", id: 1, instance });
    const detail = () => a.call("team_view", { tab: "board", id: 1 });
    const { tasks: [task], pool: roster } = await detail();
    promptId = roster.rows[0].offer;
    await a.control({ ...await a.ref(), op: "dispatch", id: 1, instance, offer: promptId,
      promptHash: promptHash(teamPrompt(task, cwd, promptId)), generation: task.generation, taskRevision: task.revision });
    const until = Date.now() + 20_000;
    if (mode !== "review") {
      while (!holding && !failure && Date.now() < until) await delay(40);
      if (failure) throw failure;
      assert.ok(holding);
      assert.equal((await detail()).tasks[0].state, "running");
      if (mode === "Stop") await a.control({ ...await a.ref(), op: "stop_run", id: 1, instance, promptId });
      else {
        await a.client.close();
        a = await connect();
        await a.control({ op: "start", board: "test", cwd });
        await a.control({ op: "confirm", ...await a.ref() });
      }
    }
    let end = await detail();
    while (!failure && end.tasks[0].state === "running" && Date.now() < until) {
      await delay(80);
      end = await detail();
    }
    if (failure) throw failure;
    assert.equal(index, mode === "review" ? actions.length : 4);
    assert.equal(end.run.promptId, promptId);
    assert.deepEqual(readdirSync(cwd), []);
    const receipt = (await inbox()).find((e: { body: string }) => e.body === marker);
    if (mode !== "review") {
      if (mode === "Stop") assert.equal(end.pool.rows[0].state, "quarantined");
      else assert.deepEqual(end.pool.rows, []);
      assert.equal(end.tasks[0].state, mode === "Stop" ? "cancelled" : "unknown");
      assert.equal(receipt.undelivered, true);
      assert.equal((await claims())[0].stale, true);
    } else {
      assert.equal(receipt.delivered, true);
      assert.equal(end.tasks[0].state, "in_review");
      assert.equal(end.pool.rows[0].state, "idle");
      assert.equal(end.proposal.evidence, evidence);
      assert.equal(end.run.result.stop, "end_turn");
      assert.ok(end.run.result.text.includes(finished));
    }
    if (mode !== "owner disconnect") await a.control({ op: "close_worker", instance, ...await a.ref() });
    const replacement = await start();
    assert.notEqual(replacement, instance);
    const refused = await a.call("team_change", { ...await a.ref(), requestId: randomUUID(),
      action: { op: "run_message", id: 1, promptId, body: "too late" } }, true);
    assert.match(refused, /STALE: no worker inbox/);
    assert.equal((await detail()).tasks[0].attempt, 1);
    await a.control({ op: "close_worker", instance: replacement, ...await a.ref() });
    assert.equal((await pool()).rows.length, 0);
  });
