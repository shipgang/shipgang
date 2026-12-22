import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, test, type TestContext } from "node:test";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";
import type { AgentSpec } from "../src/config.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "sg-process-")));
after(() => rmSync(root, { recursive: true, force: true }));
const cwd = join(root, "project");
const bin = join(root, "bin");
const report = join(root, "report.json");
mkdirSync(cwd);
mkdirSync(bin);
process.env.SHIPGANG_HOME = root;
process.env.SHIPGANG_CONFIG = join(root, "absent.json");
process.env.SHIPGANG_START_TIMEOUT_MS = "2000";
const { Session } = await import("../src/session.ts");
const { loadAgents, TRANSCRIPT_DIR } = await import("../src/config.ts");

// Only absolute paths to these stubs are executed, never the real CLIs.
const stub = String.raw`#!${process.execPath}
const { writeFileSync } = require("node:fs");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { once } = require("node:events");
let promptId;
createInterface({ input: process.stdin }).on("line", async line => {
  const { id, method, params, result: reply } = JSON.parse(line);
  if (process.env.LATE) {
    if (method === "session/prompt") { promptId = id; return; }
    if (method === "session/cancel") {
      console.log(JSON.stringify({ jsonrpc: "2.0", id: 100, method: "session/request_permission",
        params: { sessionId: params.sessionId, toolCall: { toolCallId: "late", title: "late permission" }, options: [] } }));
      return;
    }
    if (id === 100 && !method) {
      console.log(JSON.stringify({ jsonrpc: "2.0", id: promptId, result: { stopReason: reply.outcome.outcome } }));
      return;
    }
  }
  let result = {};
  if (method === "initialize") result = { protocolVersion: 1, agentCapabilities: {} };
  if (method === "session/new") {
    if (process.env.BLOCK) {
      process.stdin.pause();
      setTimeout(() => process.exit(1), 12000);
    }
    if (process.env.IGNORE_TERM) process.on("SIGTERM", () => {});
    if (process.env.FORK) {
      const worker = spawn(process.execPath, ["-e",
        'process.on("SIGTERM", () => {}); setTimeout(() => process.exit(), 8000); process.send("ready");'],
        { stdio: ["ignore", "inherit", "inherit", "ipc"] });
      await once(worker, "message");
    }
    const { HOME, PATH, XAI_API_KEY, CODEX_HOME, OPENAI_API_KEY, SHIPGANG_CHILD, GROK_SANDBOX, FAKE_MODE } = process.env;
    writeFileSync(process.env.REPORT, JSON.stringify({
      pid: process.pid, cwd: process.cwd(), sessionCwd: params.cwd, keys: Object.keys(process.env),
      HOME, PATH, XAI_API_KEY, CODEX_HOME, OPENAI_API_KEY, SHIPGANG_CHILD, GROK_SANDBOX, FAKE_MODE,
    }));
    result = { sessionId: process.env.FAKE_ID ?? "fake-abcd1234" };
  }
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
`;
for (const name of ["npx", "grok", "fake", "opencode"]) writeFileSync(join(bin, name), stub, { mode: 0o700 });

function session(t: TestContext, command: string, env: Record<string, string> = {}, agent = command, inheritEnv?: string[]) {
  const base: AgentSpec = loadAgents()[command === "npx" && agent !== "pi" ? "codex" : agent] ?? {};
  const s = new Session(agent, {
    ...base, inheritEnv, command: join(bin, command), env: { ...base.env, REPORT: report, ...env },
  }, cwd, base.defaultSandbox);
  t.after(() => s.close());
  return s;
}

function mockEnv(t: TestContext, vars: Record<string, string>) {
  for (const [key, value] of Object.entries(vars)) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }
}

const readReport = () => JSON.parse(readFileSync(report, "utf8"));

test("npx starts outside the project, passes the actual ACP cwd and inherits only its own login", async t => {
  const secrets = {
    CLAUDE_CODE_MESSAGING_TOKEN: "session-secret", CLAUDE_CODE_MESSAGING_SOCKET: "socket",
    CLAUDE_CODE_OAUTH_TOKEN: "token", ANTHROPIC_API_KEY: "token", GROK_AGENT_SECRET: "token",
    GITHUB_TOKEN: "token", CUSTOM_SECRET: "token", NPM_CONFIG_USERCONFIG: "project", NODE_OPTIONS: "--no-warnings",
  };
  mockEnv(t, {
    ...secrets, HOME: root, PATH: `.:relative::${cwd}/node_modules/.bin/:${bin}`,
    XAI_API_KEY: "grok-only", OPENAI_API_KEY: "codex-only", CODEX_HOME: root,
  });
  const s = session(t, "npx", { FAKE_MODE: "configured", SHIPGANG_CHILD: "0" });
  await s.start();
  const r = readReport();
  assert.equal(r.cwd, "/");
  assert.equal(r.sessionCwd, cwd);
  assert.equal(r.HOME, root);
  assert.equal(r.PATH, bin);
  assert.equal(r.CODEX_HOME, root);
  assert.equal(r.OPENAI_API_KEY, "codex-only");
  assert.equal(r.XAI_API_KEY, undefined);
  assert.equal(r.SHIPGANG_CHILD, "1");
  assert.equal(r.FAKE_MODE, "configured");
  for (const key of [...Object.keys(secrets), "SHIPGANG_HOME", "SHIPGANG_CONFIG"]) assert.ok(!r.keys.includes(key), key);
});

test("Pi and OpenCode keep workspace routing without inheriting other providers' keys", async t => {
  const secrets = { OPENAI_API_KEY: "codex-only", CODEX_HOME: root, ANTHROPIC_API_KEY: "other", XAI_API_KEY: "grok-only" };
  mockEnv(t, secrets);
  for (const agent of ["pi", "opencode"]) {
    const s = session(t, agent === "pi" ? "npx" : agent, {}, agent);
    await s.start();
    const r = readReport();
    assert.equal(r.sessionCwd, cwd);
    assert.equal(r.cwd, agent === "pi" ? "/" : cwd);
    for (const name of Object.keys(secrets)) assert.ok(!r.keys.includes(name));
  }
});

test("only selected proxy, CA and SSH variables can be inherited by a stdio agent", async t => {
  const selected = ["HTTPS_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS", "SSH_AUTH_SOCK"];
  mockEnv(t, { ...Object.fromEntries(selected.map(key => [key, "test-only"])), HTTP_PROXY: "other", GITHUB_TOKEN: "other" });
  await session(t, "fake").start();
  for (const name of selected) assert.ok(!readReport().keys.includes(name));
  await session(t, "fake", {}, "fake", selected).start();
  const { keys } = readReport();
  for (const name of selected) assert.ok(keys.includes(name), name);
  for (const name of ["HTTP_PROXY", "GITHUB_TOKEN"]) assert.ok(!keys.includes(name));
  for (const name of ["CLAUDE_CODE_MESSAGING_TOKEN", "OPENAI_API_KEY", "NODE_OPTIONS", "PATH", "*"]) {
    await assert.rejects(session(t, "fake", {}, "fake", [name]).start(), /inheritEnv/);
  }
});

test("direct agents retain their launch cwd, login, explicit env and selected sandbox", async t => {
  mockEnv(t, { HOME: root, XAI_API_KEY: "grok-only", OPENAI_API_KEY: "codex-only", CODEX_HOME: root });
  await session(t, "grok", { GROK_SANDBOX: "override", CLAUDE_CODE_MESSAGING_TOKEN: "blocked" }).start();
  const r = readReport();
  assert.equal(r.cwd, cwd);
  assert.equal(r.sessionCwd, cwd);
  assert.equal(r.XAI_API_KEY, "grok-only");
  assert.equal(r.OPENAI_API_KEY, undefined);
  assert.equal(r.CODEX_HOME, undefined);
  assert.equal(r.GROK_SANDBOX, "workspace");
  assert.ok(r.keys.includes("GROK_CLAUDE_MCPS_ENABLED"));
  assert.ok(!r.keys.includes("CLAUDE_CODE_MESSAGING_TOKEN"));
});

test("transcripts stay inside their directory, even for duplicate IDs and hostile path components", async t => {
  const name = "x/../../bad\n\u001b[1m" + "x".repeat(300);
  const a = session(t, "fake", { FAKE_ID: "x/../../" }, name);
  const b = session(t, "fake", { FAKE_ID: "x/../../" }, name);
  for (const s of [a, b]) {
    await s.start();
    assert.equal(s.id, "x/../../");
    assert.match(s.shortId, /^[a-z0-9]{8}$/);
    assert.equal(dirname(s.transcript.path), TRANSCRIPT_DIR);
    assert.match(basename(s.transcript.path), /^[a-zA-Z0-9_-]+\.log$/);
    assert.ok(basename(s.transcript.path).includes(s.shortId));
  }
  assert.notEqual(a.transcript.path, b.transcript.path);
});

test("a session ID containing controls aborts startup and releases the link", async t => {
  const s = session(t, "fake", { FAKE_ID: "bad\n\u202e" });
  await assert.rejects(s.start(), /invalid ACP session id/);
  assert.equal(s.link, null);
});

test("invalid start timeout is rejected before any subprocess is launched", async t => {
  mockEnv(t, { SHIPGANG_START_TIMEOUT_MS: "0" });
  for (const value of ["", "0", "-1", "1.5", "NaN", "Infinity", "2147483648"]) {
    process.env.SHIPGANG_START_TIMEOUT_MS = value;
    const s = session(t, "missing");
    await assert.rejects(s.start(), /SHIPGANG_START_TIMEOUT_MS/);
  }
});

test("a transcript initialization error discards the just-started agent", async t => {
  const { Transcript } = await import("../src/transcript.ts");
  t.mock.method(Transcript.prototype, "header", () => { throw new Error("cannot write transcript"); });
  const s = session(t, "fake");
  await assert.rejects(s.start(), /cannot write transcript/);
  assert.equal(s.link, null);
});

test("closing during startup cannot install a late agent link", async t => {
  const s = session(t, "fake");
  const starting = s.start();
  await s.close();
  await assert.rejects(starting, /session is closed/);
  assert.equal(s.link, null);
});

test("a permission arriving after cancellation is declined without being parked", async t => {
  const s = session(t, "fake", { LATE: "1" });
  await s.start();
  await s.send("go");
  await s.cancel();
  assert.equal((await s.wait(2000))?.stopReason, "cancelled");
  assert.equal(s.pending, null);
  assert.doesNotMatch(readFileSync(s.transcript.path, "utf8"), /late permission/);
});

for (const operation of ["cancel", "close"] as const) {
  test(operation + " stops a child that no longer reads ACP stdin", async t => {
    const s = session(t, "fake", { BLOCK: "1", IGNORE_TERM: operation === "close" ? "1" : "" });
    await s.start();
    const child = s.link!.child!;
    await s.send("x".repeat(2 ** 20));
    const exited = once(child, "exit", { signal: AbortSignal.timeout(6000) });
    await Promise.all([exited, s[operation]()]);
    assert.equal(child.signalCode, operation === "close" ? "SIGKILL" : "SIGTERM");
    assert.equal(s.link, null);
    assert.equal(s.status(), operation === "close" ? "closed" : "lost");
  });
}

/** The real server on stdio, driven by raw JSON-RPC so a test can also signal it or end its input. */
async function serve(t: TestContext, agents: Record<string, AgentSpec>) {
  const config = join(mkdtempSync(join(root, "server-")), "agents.json");
  writeFileSync(config, JSON.stringify({ agents }));
  const server = spawn(process.execPath, [fileURLToPath(new URL("../src/index.ts", import.meta.url))], {
    cwd, env: { HOME: root, SHIPGANG_HOME: root, SHIPGANG_CONFIG: config },
  });
  t.after(() => { if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL"); });
  const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function request(method: string, params: object) {
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
    const line = await lines.next();
    assert.ok(!line.done, "the server closed its output");
    const response = JSON.parse(line.value);
    assert.equal(response.id, id);
    assert.ok(!response.error && !response.result.isError, JSON.stringify(response));
    return response.result;
  }
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  const call = async (name: string, args: object) => (await request("tools/call", { name, arguments: args })).content[0].text as string;
  return { server, call };
}
const fakeAgent = (env: Record<string, string>): AgentSpec => ({ command: process.execPath, args: [fileURLToPath(new URL("./fake-agent.mjs", import.meta.url))], env });

test("MCP EOF stops a blocked ACP process before exiting", async t => {
  const { server, call } = await serve(t, { fake: { command: join(bin, "fake"), env: { BLOCK: "1", REPORT: report } } });
  await call("agent_new", { agent: "fake", cwd });
  const { pid } = readReport();
  await call("agent_send", { session: "fake-abcd1234", text: "x".repeat(2 ** 20), wait_ms: 0 });
  const exited = once(server, "exit", { signal: AbortSignal.timeout(6000) });
  server.stdin.end();
  assert.deepEqual(await exited, [0, null]);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("SIGHUP stops an agent's process group before the server exits", async t => {
  const pidFile = join(root, "sleeper.pid");
  const { server, call } = await serve(t, { fake: {
    command: "/bin/sh", args: ["-c", '/bin/sleep 30 & echo $! > "$PIDFILE"; exec "$STUB"'],
    env: { PIDFILE: pidFile, STUB: join(bin, "fake"), REPORT: report },
  } });
  await call("agent_new", { agent: "fake", cwd });
  const sleeper = Number(readFileSync(pidFile, "utf8"));
  t.after(() => { try { process.kill(sleeper, "SIGKILL"); } catch { /* already gone */ } });
  const exited = once(server, "exit", { signal: AbortSignal.timeout(6000) });
  server.kill("SIGHUP");
  assert.deepEqual(await exited, [0, null]);
  // The sleeper is an orphan by now; give init a moment to reap it.
  const gone = () => {
    try { process.kill(sleeper, 0); } catch { return true; }
    // Without an init that reaps orphans (a bare container), a killed sleeper stays a zombie that still answers signal 0.
    try { return process.platform === "linux" && /\) Z /.test(readFileSync(`/proc/${sleeper}/stat`, "utf8")); } catch { return true; }
  };
  for (let i = 0; i < 40; i++) {
    if (gone()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail("the agent's background process outlived the server");
});

test("a session whose transcript cannot be written says so, and the server and other sessions carry on", async t => {
  const { server, call } = await serve(t, {
    broken: fakeAgent({ FAKE_ID: "broken-session-0001" }), other: fakeAgent({ FAKE_ID: "other-session-0002" }),
  });
  const log = (opened: string) => opened.match(/^transcript: (.+)$/m)![1];
  const broken = log(await call("agent_new", { agent: "broken", cwd }));
  const other = log(await call("agent_new", { agent: "other", cwd }));
  // A directory in the file's place fails every write of this session and of no other.
  rmSync(broken);
  mkdirSync(broken);
  const turn = await call("agent_send", { session: "broken-session-0001", text: "go", wait_ms: 5000 });
  assert.match(turn, /status: done/);
  assert.match(turn, /\(incomplete: could not be written, EISDIR\)/);
  rmSync(broken, { recursive: true });
  assert.match(await call("agent_close", { session: "broken-session-0001" }), /\(incomplete: could not be written, EISDIR\)/);
  const rest = readFileSync(broken, "utf8");
  assert.match(rest, /^\n· transcript incomplete: output was lost here \(EISDIR\)\n/);
  assert.match(rest, /· session closed\n/);
  const fine = await call("agent_send", { session: "other-session-0002", text: "go", wait_ms: 5000 });
  assert.match(fine, /status: done/);
  assert.doesNotMatch(fine, /incomplete/);
  assert.match(readFileSync(other, "utf8"), /■ end_turn/);
  assert.equal(server.exitCode, null);
});

test("a cancel the agent ignores reports a running turn and what agent_close ends, a process or only a connection", { timeout: 40_000 }, async t => {
  // An ACP server ShipGang did not start: it opens a session, then answers neither the prompt nor the cancel.
  const remote = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => { for (const socket of remote.clients) socket.terminate(); remote.close(); });
  remote.on("connection", socket => socket.on("message", data => {
    const { id, method } = JSON.parse(String(data));
    const result = method === "initialize" ? { protocolVersion: 1, agentCapabilities: {} } : method === "session/new" ? { sessionId: "remote-session-0002" } : undefined;
    if (result) socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }));
  await once(remote, "listening");
  const ignored = async (spec: AgentSpec) => {
    const { call } = await serve(t, { fake: spec });
    const session = (await call("agent_new", { agent: "fake", cwd })).match(/^session: (\S+)/m)![1];
    await call("agent_send", { session, text: "go", wait_ms: 0 });
    const result = await call("agent_cancel", { session });
    assert.match(result, /^status: running/);
    assert.match(result, /\n\(cancel sent, but the agent has not ended the turn\. It is still running: .*agent_close ends the session/);
    assert.doesNotMatch(result, /or agent_cancel/);
    assert.match(await call("agent_close", { session }), /^closed /);
    return result;
  };
  // Side by side: each waits the full time a cancel is given.
  const [local, attached] = await Promise.all([
    ignored(fakeAgent({ FAKE_MODE: "no-stop" })), ignored({ url: "ws://127.0.0.1:" + (remote.address() as AddressInfo).port }),
  ]);
  assert.match(local, /and stops the agent process\)/);
  assert.doesNotMatch(attached, /stops the agent process/);
  assert.match(attached, /ShipGang did not start this agent's server, so work there can go on/);
});

test("a relative home is refused, from SHIPGANG_HOME or HOME, and an empty SHIPGANG_HOME means the default", () => {
  const config = new URL("../src/config.ts", import.meta.url).href;
  const home = (env: Record<string, string>) => spawnSync(process.execPath,
    ["--input-type=module", "-e", `import { SHIPGANG_HOME } from ${JSON.stringify(config)}; console.log(SHIPGANG_HOME);`],
    { cwd, env, encoding: "utf8" });
  const refusals: [Record<string, string>, RegExp][] = [
    [{ HOME: root, SHIPGANG_HOME: "~/sg" }, /^\[shipgang\] SHIPGANG_HOME must be an absolute path, not "~\/sg".*\n$/],
    [{ HOME: root, SHIPGANG_HOME: "sg" }, /^\[shipgang\] SHIPGANG_HOME must be an absolute path, not "sg".*\n$/],
    [{ HOME: "rel" }, /^\[shipgang\] HOME is "rel", not an absolute path.* Set SHIPGANG_HOME to an absolute path\n$/],
    [{ HOME: "" }, /^\[shipgang\] HOME is "", not an absolute path.*\n$/],
  ];
  for (const [env, message] of refusals) {
    const refused = home(env);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, message);
  }
  assert.equal(home({ HOME: root, SHIPGANG_HOME: "" }).stdout.trim(), join(root, ".shipgang"));
  assert.equal(home({ HOME: "rel", SHIPGANG_HOME: root }).stdout.trim(), root);
});

test("a resistant leader is forcibly stopped after the grace period", async t => {
  const s = session(t, "fake", { IGNORE_TERM: "1" });
  await s.start();
  const link = s.link!;
  await Promise.all([link.kill(50), link.kill()]);
  assert.equal(link.child!.signalCode, "SIGKILL");
});

for (const reason of ["close", "unexpected leader exit"]) {
  test(`${reason} reaps a SIGTERM-resistant descendant holding the stdio pipes`, async t => {
    const s = session(t, "fake", { FORK: "yes" });
    await s.start();
    assert.equal(s.shortId, "abcd1234");
    const leader = s.link!.child!;
    const drained = once(leader.stderr!, "end", { signal: AbortSignal.timeout(3000) });
    if (reason === "close") await s.close();
    else leader.kill("SIGKILL");
    await drained;
  });
}
