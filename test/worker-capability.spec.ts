import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { TeamRun, WorkerCall, WorkerOp } from "../types/index.d.ts";
import { openChannel, type WorkerChannel } from "../src/mcp/worker-channel.ts";
// @ts-expect-error plain JS build script
import { bundle } from "../scripts/build.mjs";

const out = mkdtempSync(join(tmpdir(), "worker cap "));
const worker = join(out, "worker.mjs");
before(() => bundle(out));
after(() => rmSync(out, { recursive: true, force: true }));

function run(): TeamRun {
  return { id: 1, epoch: 1, instance: randomUUID(), attempt: 1, generation: 1, promptId: randomUUID(),
    agent: "fake", policy: "ask", deadline: Date.now() + 60_000, transcript: "fake" };
}
function launch(server: WorkerChannel["server"]) {
  const env: Record<string, string> = Object.fromEntries(server.env.map(({ name, value }) => [name, value]));
  env.SHIPGANG_CHILD = "1";
  assert.equal(server.args.length, 1);
  assert.ok(server.args[0].endsWith("/worker.ts"));
  return { command: server.command, args: [worker], env };
}
async function setup(t: TestContext) {
  const channel = await openChannel();
  t.after(() => channel.close());
  const spec = launch(channel.server);
  return { channel, spec, path: spec.env.SHIPGANG_WORKER_SOCKET, secret: spec.env.SHIPGANG_WORKER_TOKEN };
}
async function start(t: TestContext, spec: ReturnType<typeof launch>) {
  const client = new Client({ name: "offline-worker", version: "0" });
  const transport = new StdioClientTransport({ ...spec, stderr: "pipe" });
  let stderr = "";
  transport.stderr!.on("data", chunk => { stderr += chunk; });
  const gone = Promise.withResolvers<void>();
  client.onclose = gone.resolve;
  t.after(async () => { await client.close(); assert.equal(stderr, ""); });
  await client.connect(transport);
  const call = (op: string, args: Record<string, unknown> = {}) => client.callTool({ name: "worker_" + op, arguments: args });
  return { client, call, gone: gone.promise };
}
async function refused(spec: ReturnType<typeof launch>) {
  const child = spawn(spec.command, spec.args, { env: spec.env, timeout: 4000 });
  let data = "";
  for (const pipe of [child.stdout, child.stderr]) pipe.on("data", chunk => { data += chunk; });
  assert.deepEqual(await once(child, "close"), [0, null]);
  assert.equal(data, "");
}

test("bundle only exposes worker tools; authentication, listTools and pre-probe bind grant no authority", async t => {
  const { channel, spec, path, secret } = await setup(t);
  assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.ok(statSync(path).isSocket());
  assert.ok(secret && !JSON.stringify(channel.server.args).includes(secret));
  const bad = { ...spec.env, SHIPGANG_WORKER_TOKEN: "Bearer " + "a".repeat(64) };
  await refused({ ...spec, env: bad });
  await refused({ ...spec, env: { ...spec.env, SHIPGANG_WORKER_IDENTITY: "stale" } });
  const { client, call, gone } = await start(t, spec);
  assert.ok(!existsSync(dirname(path)));
  await refused(spec);
  const expected = ["ack", "block", "claim", "inbox", "probe", "read", "release_claim", "renew_claim", "send", "submit"];
  assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), expected.map(name => "worker_" + name));
  assert.equal(channel.status(), "pending");
  const task = run(), args = { promptId: task.promptId };
  const calls: WorkerCall[] = [];
  const handle = (c: WorkerCall) => { calls.push(c); return c.action; };
  channel.bind(task, handle);
  assert.equal((await call("read", args)).isError, true);
  assert.equal((await call("probe", { actor: "team" })).isError, true);
  assert.equal(channel.status(), "pending");
  assert.ok(!(await call("probe")).isError);
  assert.equal(channel.status(), "available");
  assert.equal((await call("read", args)).isError, true);
  assert.deepEqual(calls, []);
  channel.bind(task, handle);
  const actions: WorkerOp[] = [
    { op: "read" }, { op: "inbox", after: 0 }, { op: "ack", seq: 1 },
    { op: "send", body: "Reply\nĐã kiểm tra", to: "user", replyTo: 1 },
    { op: "send", body: "Done", to: "claude" }, { op: "block", reason: "Dependency" },
    { op: "claim", paths: ["app", "lib/new.ts"] }, { op: "renew_claim", claim: 2, version: 1 },
    { op: "release_claim", claim: 2, version: 2 }, { op: "submit", evidence: "test results" },
  ];
  for (const action of actions) {
    const requestId = randomUUID();
    const { op, ...fields } = action;
    const reply = await call(op, { ...args, requestId, ...fields });
    const [content] = reply.content as { type: string; text: string }[];
    assert.equal(content.type, "text");
    assert.deepEqual(JSON.parse(content.text), action);
    assert.deepEqual(calls.pop(), { action, requestId });
  }
  await channel.close();
  await gone;
  assert.equal(channel.status(), "unsupported");
  assert.ok(!existsSync(dirname(path)));
});

test("rejects authority fields, invalid bodies, paths, requests and unbounded or sensitive replies", async t => {
  const { channel, spec, secret } = await setup(t);
  const { call } = await start(t, spec);
  await call("probe");
  const task = run();
  const common = { promptId: task.promptId, requestId: randomUUID() };
  let calls = 0;
  channel.bind(task, () => { if (++calls === 1) throw new Error(secret); return "x".repeat(200_000); });
  const invalid: [string, Record<string, unknown>][] = [
    ["read", { actor: "user" }], ["read", { board: "other" }], ["read", { instance: task.instance }],
    ["read", { op: "approve" }], ["inbox", { after: -1 }], ["inbox", { after: 2 ** 53 }],
    ["submit", { evidence: "   " }], ["submit", { evidence: "x".repeat(4097) }],
    ["submit", { evidence: "x​" }], ["submit", { evidence: "x\x1b" }], ["submit", { evidence: secret }],
    ["ack", { seq: 1.1 }], ["ack", { seq: 1, requestId: "not-a-uuid" }], ["block", { reason: "a\nb" }],
    ["send", { to: "team", body: "x" }], ["send", { to: "user", body: "x", replyTo: 0 }],
    ["claim", { paths: ["../x"] }], ["claim", { paths: ["/x"] }], ["claim", { paths: Array(17).fill("file") }],
    ["renew_claim", { claim: 0, version: 1 }], ["release_claim", { claim: 1, version: 0 }],
  ];
  for (const [name, input] of invalid) {
    const reply = await call(name, { ...common, ...input });
    assert.equal(reply.isError, true, name);
    assert.ok(!JSON.stringify(reply).includes(secret));
  }
  assert.equal((await call("read")).isError, true);
  assert.equal((await call("ack", { promptId: task.promptId, seq: 1 })).isError, true);
  assert.equal(calls, 0);
  for (let i = 0; i < 2; i++) {
    const reply = await call("read", common);
    assert.equal(reply.isError, true);
    assert.ok(!JSON.stringify(reply).includes(secret));
  }
  assert.equal(calls, 2);
});

test("pins instance and owner epoch; revoke drops late responses and never remaps old requests", async t => {
  const { channel, spec } = await setup(t);
  const { call } = await start(t, spec);
  await call("probe");
  const task = run();
  const entered = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<string>();
  channel.bind(task, () => { entered.resolve(); return delayed.promise; });
  const old = call("read", { promptId: task.promptId });
  await entered.promise;
  const next = { ...task, attempt: 2, promptId: randomUUID() };
  let count = 0;
  const handle = () => ++count;
  assert.throws(() => channel.bind(next, handle), /STALE/);
  channel.revoke();
  for (const patch of [{ epoch: 2 }, { instance: randomUUID() }, { promptId: task.promptId }, { attempt: 1 }, { deadline: Date.now() }]) {
    assert.throws(() => channel.bind({ ...next, ...patch }, handle), /STALE/);
  }
  channel.bind(next, handle);
  delayed.resolve("sensitive old data");
  assert.equal((await old).isError, true);
  for (const promptId of [task.promptId, randomUUID()]) assert.equal((await call("read", { promptId })).isError, true);
  assert.equal(count, 0);
  assert.ok(!(await call("read", { promptId: next.promptId })).isError);
  t.mock.method(Date, "now", () => next.deadline);
  assert.equal((await call("read", { promptId: next.promptId })).isError, true);
  assert.equal(count, 1);
});

test("bootstrap expires independently; the probe clock starts on a reviewed run, not during human review", async t => {
  const pending = await setup(t);
  const socket = connect(pending.path);
  await once(socket, "connect");
  const closed = once(socket, "close");
  socket.write("partial");
  const waiting = await setup(t);
  const { gone } = await start(t, waiting.spec);
  assert.equal(waiting.channel.status(), "pending");
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 31_000);
  assert.equal(pending.channel.status(), "unsupported");
  assert.equal(waiting.channel.status(), "pending");
  await closed;
  assert.ok(!existsSync(dirname(pending.path)));
  await refused(pending.spec);
  clock.mock.mockImplementation(() => now + 600_000);
  assert.equal(waiting.channel.status(), "pending");
  waiting.channel.onProbe(() => assert.fail("No probe"));
  waiting.channel.revoke();
  clock.mock.mockImplementation(() => now + 700_000);
  assert.equal(waiting.channel.status(), "pending");
  waiting.channel.onProbe(() => assert.fail("No probe"));
  clock.mock.mockImplementation(() => now + 761_000);
  assert.equal(waiting.channel.status(), "unsupported");
  await gone;
});

test("permission changes and an oversized pre-auth frame never consume the credential", async t => {
  const { channel, spec, path } = await setup(t);
  chmodSync(path, 0o666);
  await refused(spec);
  const socket = connect(path);
  await once(socket, "connect");
  const closed = once(socket, "close");
  socket.write("x".repeat(65_537));
  await closed;
  assert.equal(channel.status(), "pending");
  await channel.close();
  assert.ok(!existsSync(dirname(path)));
});

test("raw IPC cannot bypass validation or the single-use handshake", async t => {
  const { channel, path, secret } = await setup(t);
  const sockets = [connect(path), connect(path)];
  for (const socket of sockets) socket.on("error", () => socket.destroy());
  await Promise.all(sockets.map(s => once(s, "connect")));
  const [socket, replay] = sockets;
  const rejected = once(replay, "close");
  const ready = once(socket, "data");
  socket.write(secret + "\n");
  assert.equal(String((await ready)[0]), "ready\n");
  await rejected;
  const probed = once(socket, "data");
  socket.write(JSON.stringify({ index: 1, op: "probe" }) + "\n");
  await probed;
  assert.equal(channel.status(), "available");
  const task = run();
  let calls = 0;
  channel.bind(task, () => ++calls);
  const closed = once(socket, "close");
  socket.write(JSON.stringify({ index: 2, op: "read", promptId: task.promptId, actor: "user" }) + "\n");
  await closed;
  assert.equal(channel.status(), "unsupported");
  assert.equal(calls, 0);
});

test("oversized MCP input and stdin EOF both disconnect the worker without diagnostics", async t => {
  for (const mode of ["oversized", "eof"]) {
    const { channel, spec } = await setup(t);
    const child = spawn(spec.command, spec.args, { env: spec.env, timeout: 4000 });
    const closed = once(child, "close");
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk; });
    const initialized = once(child.stdout, "data");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "initialize", id: 1,
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } }) + "\n");
    await initialized;
    if (mode === "oversized") child.stdin.write("x".repeat(65_537));
    else child.stdin.end();
    assert.deepEqual(await closed, [0, null]);
    assert.equal(stderr, "");
    assert.equal(channel.status(), "unsupported");
  }
});

test("worker exits when the owner is killed even with MCP stdin held open", async t => {
  const url = new URL("../src/mcp/worker-channel.ts", import.meta.url);
  const script = 'import {openChannel} from ' + JSON.stringify(url.href) + '; const channel = await openChannel(); process.send(channel.server);';
  const owner = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  t.after(() => { owner.kill("SIGKILL"); });
  const [server] = await once(owner, "message");
  const spec = launch(server);
  const { call, gone } = await start(t, spec);
  assert.ok(!(await call("probe")).isError);
  const exit = once(owner, "exit");
  owner.kill("SIGKILL");
  await Promise.all([exit, gone]);
  assert.ok(!existsSync(dirname(spec.env.SHIPGANG_WORKER_SOCKET)));
  await refused(spec);
});
