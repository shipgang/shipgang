import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, Socket } from "node:net";
import { after, test, type TestContext } from "node:test";
import { findReceivers } from "../src/local-client.ts";
import type { Pairings } from "../src/local-server.ts";
import { relayCall } from "../src/relay.ts";
import { ticket } from "./conformance-fixture.ts";
import { freshHome, join, lead, removeHomes, serving, setup } from "./support.ts";

after(removeHomes);

for (const how of ["timeout", "abort"]) test(how + " during TLS negotiation ends the call and the connection", { timeout: 3000 }, async t => {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const connected = once(server, "connection");
  const controller = new AbortController();
  const result = assert.rejects(relayCall({ host: "127.0.0.1", port: address.port, pin: "unused" }, { op: "hello", v: 1 },
    { signal: controller.signal, timeoutMs: how === "timeout" ? 250 : 10_000 }), { why: "stopped", sent: "no" });
  const [socket] = await connected as [Socket];
  t.after(() => { socket.destroy(); server.close(); });
  const closed = once(socket, "close");
  socket.resume();
  if (how === "abort") controller.abort();
  await result;
  await closed;
});

async function local(t: TestContext, access: "open" | "pair") {
  const home = await freshHome();
  const { host } = await setup({ access });
  let saved: Pairings | undefined;
  let fail = false;
  const { server, stop } = await serving(host, home, { approve: async () => true, pairings: {
    load: async () => saved,
    async save(value) {
      if (fail) throw new Error("disk full");
      saved = value;
    },
  } });
  t.after(stop);
  const [receiver] = (await findReceivers({ name: "app", home })).receivers;
  assert.ok(receiver);
  return { host, server, receiver, keys: () => saved?.keys, failSave: (on: boolean) => { fail = on; } };
}

test("a failed save still unpairs now and withdraws work; retry makes it durable", async t => {
  const { host, server, receiver, keys, failSave } = await local(t, "pair");
  await receiver.pair(() => {});
  const paired = keys()?.[0];
  assert.ok(paired);
  const { one: address } = await join(host, lead, "one");
  const key = ticket();
  assert.equal((await receiver.request({ op: "send", ...key, to: address, kind: "question", text: "Ready?" })).state, "open");
  failSave(true);
  await assert.rejects(server.unpair(paired.keyHash), /may work again after a restart: .*disk full/);
  assert.ok("error" in await receiver.request({ op: "list" }));
  const status = await host.handle(lead, { v: 1, op: "status", ...key });
  assert.ok("reason" in status && status.reason === "cancelled");
  assert.deepEqual(keys(), [paired]);
  await assert.rejects(server.unpair(paired.keyHash), /disk full/);
  failSave(false);
  await server.unpair(paired.keyHash);
  assert.deepEqual(keys(), []);
  await server.unpair(paired.keyHash);
  assert.ok("error" in await receiver.request({ op: "list" }));
});

test("socket error after the host received a request is not proof that nothing was sent", async t => {
  const { host, receiver } = await local(t, "open");
  const writes = t.mock.method(Socket.prototype, "write");
  let received = false;
  host.handle = async () => {
    const request = writes.mock.calls.find(c => String(c.arguments[0]).includes('"op":"list"'));
    assert.ok(request?.this instanceof Socket);
    received = true;
    request.this.destroy(new Error("connection lost"));
    return { contacts: [] };
  };
  await assert.rejects(receiver.request({ op: "list" }), { sent: "unknown" });
  assert.ok(received);
});
