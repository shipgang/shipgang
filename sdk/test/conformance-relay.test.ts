// The host suite against the real relay process over HTTPS: each caller is a member of its own, as two machines are.
import { after, before } from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { request as post } from "node:https";
import { dirname, join } from "node:path";
import { joinRelay, parseJoinFile, parseJoinLine, relayCall, type RelayTarget } from "../src/relay.ts";
import { conformance } from "./conformance.ts";
import { dir, ready, startRelay } from "./relay-fixture.ts";

const stateFile = join(mkdtempSync(join(dir, "suite-")), "relay.json");
let proc = startRelay(stateFile);
let at = { host: "", port: 0, pin: "" };
async function start() {
  const { host, port, pin } = parseJoinLine(await ready(proc, stateFile));
  at = { host, port, pin };
}
before(start);
after(() => proc.kill());

// Through the join file, which joins as often as asked: a fresh pair of members for every check.
async function member(name: string): Promise<string> {
  const file = parseJoinFile(readFileSync(join(dirname(stateFile), "join"), "utf8"));
  return (await joinRelay(file, name)).key;
}

// The bytes as they are, the pin not checked, so a check can send what no client would.
function wire(key: string, body: string) {
  return new Promise<object>((resolve, reject) => {
    const req = post({ host: at.host, port: at.port, path: "/v1", method: "POST", rejectUnauthorized: false, headers: { authorization: "Bearer " + key } }, res => {
      let text = "";
      res.setEncoding("utf8").on("data", (c: string) => { text += c; }).on("end", () => resolve(JSON.parse(text) as object));
    });
    req.on("error", reject).end(body);
  });
}

conformance("relay", async t => {
  const keys = new Map([["app", await member("app")], ["worker", await member("worker")]]);
  const target = (from: string): RelayTarget => ({ ...at, key: keys.get(from) ?? "" });
  // Leaving closes a member's receivers, so the next check lists only its own.
  t.after(() => Promise.all([...keys.keys()].map(from => relayCall(target(from), { v: 1, op: "leave", name: "suite" }))));
  return {
    request: (caller, body) => relayCall(target(caller.from), { ...body, name: caller.name }),
    wire: (caller, body) => wire(target(caller.from).key, body),
    async restart() {
      const exit = new Promise(resolve => proc.once("exit", resolve));
      proc.kill();
      await exit;
      proc = startRelay(stateFile);
      await start();
    },
  };
}, { inbox: true });
