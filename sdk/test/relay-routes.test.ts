// One relay at two addresses: a member that joined at one moves to the other when it goes, with nothing lost or twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, connect, type Socket } from "node:net";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { relayCall } from "../src/relay.ts";
import { freshLine, gang, line, machine, until } from "./relay-fixture.ts";

// A second address of the relay, as its Wi-Fi one would be: cut, it refuses and drops what it carried.
async function second(port: number) {
  const sockets = new Set<Socket>();
  const server = createServer(inbound => {
    const out = connect(port, "127.0.0.1");
    // Either end going closes the other, as a network does.
    for (const [s, other] of [[inbound, out], [out, inbound]] as const) { sockets.add(s); s.on("error", () => s.destroy()).on("close", () => { sockets.delete(s); other.destroy(); }); }
    inbound.pipe(out).pipe(inbound);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    port: typeof address === "object" && address ? address.port : 0,
    cut: () => { server.close(); for (const s of sockets) s.destroy(); },
  };
}
const membership = (home: string) => {
  const folder = join(home, ".shipgang", "v1", "relays");
  return JSON.parse(readFileSync(join(folder, readdirSync(folder).find(f => f.endsWith(".json")) ?? ""), "utf8")) as { host: string; port: number; key: string; routes?: string[] };
};

test("the relay tells a member where it listens, never in hello", async () => {
  const [address = "", , pin = ""] = line.split(" ");
  const [host = "", port = ""] = address.split(":");
  const hello = await relayCall({ host, port: Number(port), pin }, { v: 1, op: "hello" });
  assert.ok((hello.abilities as string[]).includes("x-routes"));
  assert.equal(hello.routes, undefined);
  const home = machine(false);
  await gang("told", home, freshLine());
  assert.deepEqual(membership(home).routes, [address], "from the join's answer; a loopback address only to a member on this machine");
  const as = { host, port: Number(port), pin, key: membership(home).key };
  assert.deepEqual(await relayCall(as, { v: 1, op: "x-routes", name: "t" }), { routes: [address] });
  const machines = (await relayCall(as, { v: 1, op: "x-machines", name: "t" })).machines as Record<string, unknown>[];
  assert.ok(machines.length > 0 && machines.every(m => m.route === undefined), "a machine on loopback came by no route the board names");
});

test("a member moves to the relay's other address under load: every notice once, and the new address is kept", async () => {
  const [address = "", code = "", pin = ""] = freshLine().split(" ");
  const port = Number(address.split(":")[1]);
  const wifi = await second(port);
  const home = machine(false);
  const seen: string[] = [];
  const service = await gang("roams", home, "127.0.0.1:" + wifi.port + " " + code + " " + pin);
  await service.receive(() => "ok", { machines: true, notice: n => void seen.push(n.text) });
  assert.deepEqual([membership(home).port, membership(home).routes], [wifi.port, [address]], "joined at the second address, told the first");
  const asker = await gang("sends", machine());
  const to = (await asker.list()).find(c => c.name.startsWith("roams@"))!.name;
  const sent: string[] = [];
  for (let i = 0; i < 40; i++) {
    if (i === 15) wifi.cut();
    const text = "n" + i;
    // oxlint-disable-next-line no-await-in-loop -- one after another, as a steady load
    await (await asker.notify(to, text)).wait();
    sent.push(text);
  }
  await until(() => seen.length >= sent.length);
  assert.deepEqual(seen.toSorted(), sent.toSorted(), "each notice shown once");
  assert.equal(membership(home).port, port, "the address that answered is the one tried first from now on");
});
