import { after } from "node:test";
import { createHost } from "../src/host.ts";
import { conformance } from "./conformance.ts";
import { worker } from "./conformance-fixture.ts";
import { fakeClock, freshHome, line, memoryStore, removeHomes, serving } from "./support.ts";

after(removeHomes);

conformance("memory", async t => {
  const time = fakeClock();
  let store = memoryStore();
  const start = () => createHost({ name: "Memory", access: "member", clock: time.clock, store, abilities: ["inbox"] });
  let host = await start();
  t.after(() => host.stop());
  return {
    request: (caller, request) => host.handle(caller, request),
    advance: ms => time.advance(ms),
    async reset() {
      host.stop();
      store = memoryStore();
      host = await start();
    },
    async restart() {
      host.stop();
      host = await start();
    },
  };
}, { inbox: true });

conformance("socket", async t => {
  const home = await freshHome();
  const time = fakeClock();
  const host = await createHost({ name: "Socket", access: "open", clock: time.clock });
  const { server, stop } = await serving(host, home);
  t.after(stop);
  return {
    request: (caller, request) => caller.from === worker.from
      ? host.handle(caller, request)
      : line(server.path(), JSON.stringify({ name: caller.name, ...request })),
    advance: ms => time.advance(ms),
    wire: (_, body) => line(server.path(), body),
  };
}, { inbox: false });
