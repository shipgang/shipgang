import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHANNEL_DIR, UUID } from "../../plugin/shared/channel.ts";
import { autoConnect } from "./auto-connect.ts";
import { find } from "./find.ts";
import { localEpoch } from "./epoch.ts";
import { defaultMachineName } from "../../sdk/src/machine-name.ts";
import { isRecord } from "../../sdk/src/protocol.ts";
import { heldNames, holdName, takenNames } from "./holders.ts";
import { ownerCode, serve } from "./receiver.ts";
import { secret } from "./secret.ts";
import { relay } from "../messaging/relay.ts";
import { call, FRAME, pathFor, SocketPathTooLong } from "./wire.ts";

const dir = join(homedir(), CHANNEL_DIR);
const LIFE_MS = 10_000;
const FIND_MS = 3000;
const MAX_HELD = 64;
// Longer than a store edit takes; a hook that hangs cannot keep the name.
const HOLD_MS = 10_000;
const PARENT_MS = 250;
const CLI = fileURLToPath(new URL("../skills/relay-message/scripts/message.mjs", import.meta.url));
const send = (data: unknown) => process.stdout.write(JSON.stringify(data) + "\n");

function parse(line: string) {
  try { return JSON.parse(line); } catch { return null; }
}

async function* lines() {
  let partial = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    const pieces = (partial + chunk).split("\n");
    partial = pieces.pop()!;
    if (partial.length > FRAME) throw new Error("Oversize");
    for (const line of pieces) {
      if (line.length > FRAME) throw new Error("Oversize");
      yield parse(line);
    }
  }
  if (partial) yield parse(partial);
}

async function main([op, app]: string[]) {
  if (op === "auto-connect" && app === undefined) {
    send(await autoConnect(lines()).catch(() => ({ op: "error", message: "Auto-connect unavailable. Refresh and verify the file before trying again." })));
    return;
  }
  if (op === "machine-name") { process.stdout.write(await defaultMachineName()); return; }
  if (op === "local-epoch") { send(await localEpoch(dir)); return; }
  if (op === "stop-local" && app && UUID.test(app)) { send(await localEpoch(dir, app)); return; }
  if (op === "secret") { send(await secret((await lines().next()).value)); return; }
  if (op === "find") {
    const { value } = await lines().next();
    if (!isRecord(value) || typeof value.root !== "string" || typeof value.query !== "string") throw new Error("Invalid input");
    send(await find(value.root, value.query, Date.now() + FIND_MS));
    return;
  }
  if (op === "held" || op === "taken") {
    const { value } = await lines().next();
    if (!isRecord(value) || typeof value.project !== "string" || !Array.isArray(value.names)
      || !value.names.every((n: unknown) => typeof n === "string") || value.names.length > MAX_HELD) throw new Error("Invalid input");
    send(op === "held" ? { held: await heldNames(dir, value.project, value.names) } : { taken: await takenNames(dir, value.project, value.names) });
    return;
  }
  if (op === "hold") {
    const { value } = await lines().next();
    if (!isRecord(value) || typeof value.project !== "string" || typeof value.name !== "string") throw new Error("Invalid input");
    const lock = await holdName(dir, value.project, value.name);
    send({ held: !!lock });
    if (!lock) return;
    const parent = process.ppid, until = Date.now() + HOLD_MS;
    await new Promise<void>(resolve => {
      const timer = setInterval(() => { if (process.ppid !== parent || Date.now() > until) { clearInterval(timer); resolve(); } }, PARENT_MS);
    });
    await lock.close();
    return;
  }
  if (op === "wake") {
    const { value } = await lines().next();
    if (!isRecord(value) || typeof value.address !== "string" || typeof value.text !== "string") throw new Error("Invalid input");
    send({ state: await relay(dir, CLI, value.address, value.text, true) });
    return;
  }
  // serve and control, to the end of this function: remove after 0.9.0. Sessions of 0.8 still open may call this file.
  if (op !== "serve" && op !== "control") throw new Error("Invalid command");
  const first = await lines().next();
  const input = first.value;
  if (!isRecord(input) || typeof input.key !== "string" || !UUID.test(input.key)) throw new Error("Invalid input");
  if (op === "control" && typeof input.identity === "string") {
    send(await call(pathFor(dir, ownerCode(input.key)), input.identity, input.key, input.data));
    return;
  }
  if (op !== "serve") throw new Error("Invalid command");
  let told: boolean | undefined;
  // The identity line comes first; a name taken before it is in that line.
  const server = await serve(dir, (address, text) => relay(dir, CLI, address, text, true), input, event => { if (told) send(event); });
  let stopped = false;
  const shutdown = () => {
    if (stopped) return;
    stopped = true;
    void server.close().then(() => process.exit(0), () => process.exit(1));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  process.stdout.on("error", shutdown);
  void server.ended.then(shutdown);
  const parent = process.ppid;
  setInterval(() => {
    if (process.ppid !== parent || !process.stdout.write("\n")) shutdown();
    else void server.check();
  }, LIFE_MS).unref();
  send({ identity: server.identity, locked: server.locked, name: server.name, receiver: server.receiver });
  told = true;
}

if (process.argv[1] && process.argv[1] !== "-" && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof SocketPathTooLong ? error.message : "Channel unavailable. Check pairing and the private home.");
    process.exitCode = 1;
  });
}
