// A receiver in its own process for the live tests: a host that only records who asked, on a real socket.
import { readFile, writeFile } from "node:fs/promises";
import { serve, type Pairings } from "../src/local-server.ts";
import { checkRequest, DEFAULT_LIMITS, errorBody, ShipGangError, type Access } from "../src/protocol.ts";
import type { Host } from "../src/host.ts";

const [home = "", name = "", access = "open", storePath] = process.argv.slice(2);
const tell = (message: object) => process.send?.(message);
const unused = () => {
  throw new Error("not used by the socket tests");
};
const mode: Access = access === "pair" ? "pair" : "open";
const hello = () => ({ versions: [1], name, abilities: [], access: mode, limits: DEFAULT_LIMITS });

const host: Host = {
  limits: DEFAULT_LIMITS, hello, list: unused, send: unused, status: unused, cancel: unused, receive: unused, claim: unused,
  shown: unused, release: unused, finish: unused, close: unused, stop: () => {},
  withdraw: async from => void tell({ withdrawn: from }),
  async handle(caller, value) {
    try {
      const request = checkRequest(value, DEFAULT_LIMITS);
      tell({ op: request.op, from: caller.from, name: caller.name });
      if (request.op === "hello") return hello();
      if (request.op === "list") return { contacts: [{ address: "self", name, scope: "one", abilities: [] }] };
      return { id: "x", revision: 1, state: "open", shown: "no", deadline: Date.now() + 60_000 };
    } catch (e) {
      if (e instanceof ShipGangError) return errorBody(e);
      throw e;
    }
  },
};

let answer: ((allowed: boolean) => void) | undefined;
process.on("message", (message: { allow?: boolean }) => answer?.(message.allow === true));

const pairings = storePath === undefined ? undefined : {
  load: async (): Promise<Pairings | undefined> => JSON.parse(await readFile(storePath, "utf8").catch(() => "null")) ?? undefined,
  async save(saved: Pairings) {
    await writeFile(storePath, JSON.stringify(saved));
    tell({ saved });
  },
};

const server = await serve({
  host, home, ...pairings && { pairings },
  approve: ({ name: asker, code, signal }) => new Promise(resolve => {
    answer = resolve;
    signal.addEventListener("abort", () => tell({ aborted: true }), { once: true });
    tell({ approve: { name: asker, code } });
  }),
});
tell({ ready: { receiver: server.receiver, path: server.path() } });
process.on("SIGTERM", () => void server.close().then(() => process.exit(0)));
