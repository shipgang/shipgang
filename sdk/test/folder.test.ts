// The folder a receiver works in: said on this machine's socket, and never taken from a relay.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { Directory } from "../src/directory.ts";
import { openGang } from "../src/gang.ts";
import { createHost } from "../src/host.ts";
import type { RelayLink } from "../src/relay-link.ts";
import { Collector } from "../src/receive.ts";
import { MachineRoutes } from "../src/routes.ts";
import { freshHome, removeHomes, serving, viaHost } from "./support.ts";

after(removeHomes);

test("a contact on this machine has the folder its receiver works in; a relay contact never has one", async () => {
  await assert.rejects(createHost({ name: "shop", access: "open", folder: "work/shop" }), RangeError);
  const home = await freshHome();
  const host = await createHost({ name: "shop", access: "open", folder: "/work/shop" });
  const { stop } = await serving(host, home);
  const collector = new Collector(viaHost(host, { from: "self", name: "shop" }), "shop", () => "yes");
  await collector.start();
  const app = await openGang({ name: "app", join: false, onPair: () => {} }, home);
  try {
    assert.deepEqual((await app.list()).map(c => [c.name, c.folder]), [["shop", "/work/shop"]]);
    const far = { id: "b".repeat(32), name: "relay", patienceMs: 0, call: async () => ({ contacts: [{ address: "x", name: "shop@laptop", scope: "one", abilities: [], folder: "/work/shop" }] }) };
    const relay = { route: async () => far, where: undefined, machine: undefined } as unknown as RelayLink;
    const { contacts } = await new Directory(new MachineRoutes("app", home, () => {}), relay).list();
    assert.deepEqual(contacts.map(c => [c.name, c.folder]), [["shop", "/work/shop"], ["shop@laptop", undefined]]);
  } finally {
    await app.close();
    await collector.close();
    await stop();
  }
});
