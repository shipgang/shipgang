import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export async function connectWorker(servers, mode) {
  assert.equal(servers.length, 1);
  const [{ command, args, env, name }] = servers;
  assert.equal(name, "team-worker");
  const client = new Client({ name: "fixture", version: "1" });
  await client.connect(new StdioClientTransport({ command, args, env: Object.fromEntries(env.map(e => [e.name, e.value])) }));
  await client.listTools();
  if (mode === "tools-offline") { await client.close(); return; }
  const call = async (op, fields = {}, deny = false) => {
    const reply = await client.callTool({ name: "worker_" + op, arguments: fields });
    assert.equal(!!reply.isError, deny, op);
    if (!deny) return JSON.parse(reply.content[0].text);
  };
  if (mode !== "tools-late") await call("probe");
  let previous;
  return async (text, pause) => {
    const promptId = text.match(/Team MCP promptId: (.+)/)?.[1];
    assert.ok(promptId);
    if (mode === "tools-late") await call("probe");
    if (previous) await call("read", { promptId: previous }, true);
    previous = promptId;
    const task = await call("read", { promptId });
    assert.deepEqual(Object.keys(task).sort(), ["attempt", "brief", "criteria", "id"]);
    const write = (op, fields) => call(op, { promptId, requestId: randomUUID(), ...fields });
    if (mode === "tools-block" || task.attempt > 1) return write("block", { reason: "Missing fixture" });
    const prefix = task.id === 1 ? "" : "task-" + task.id + "/";
    const claim = await write("claim", { paths: [prefix + "test/lib", prefix + "src/index.ts"] });
    assert.equal((await write("renew_claim", claim)).version, 2);
    const tmp = await write("claim", { paths: [prefix + "temp"] });
    await write("release_claim", tmp);
    const message = { promptId, requestId: randomUUID(), body: "Fixture ready", to: "user" };
    const sent = await call("send", message);
    assert.deepEqual(await call("send", message), sent);
    await call("send", { ...message, body: "Different" }, true);
    await pause();
    if (mode === "tools-drop") { await client.close(); return pause(); }
    const { events } = await call("inbox", { promptId });
    for (const { seq, actor, body } of events) {
      if (body === "Ignore") continue;
      await write("ack", { seq });
      await write("send", { to: actor, replyTo: seq, body: "Reply: " + body });
    }
    await write("submit", { evidence: "Checked " + events.length + " messages" });
  };
}
