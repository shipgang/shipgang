import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHANNEL_DIR, UUID } from "../../shared/channel.ts";
import { autoConnect } from "./auto-connect.ts";
import { find } from "./find.ts";
import { createChannel, SelectionError } from "./client.ts";
import { localEpoch } from "./epoch.ts";
import { localSessions } from "./local.ts";
import { record } from "./questions.ts";
import { discover } from "./offers.ts";
import { ownerCode, RequestClosed, serve } from "./server.ts";
import { call, FRAME, pathFor, SocketPathTooLong, Unconfirmed } from "./wire.ts";

export { createChannel };
const dir = join(homedir(), CHANNEL_DIR);
export const shipgang = localSessions(dir);
// Other programs import bridge from dist/channel.mjs.
export { shipgang as bridge };
const LIFE_MS = 10_000;
const FIND_MS = 3000;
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

async function client(app: string, alias: string) {
  const channel = createChannel(app, alias);
  const request = await channel.requestPairing().catch(() => undefined);
  const next = request ? "Claude: Peers > Apps > Pair individual apps (Refresh if missing). Compare app, alias and match code before Pair. Restart the client for a fresh 5-minute request."
    : "Discovery unavailable. Enter pair in your Claude terminal.";
  send({ app, alias, match: request?.match, expires: request?.expires, pair: channel.pair,
    next: next + ' May start paid turns. Then send {"op":"session"} here.' });
  try { await exchange(channel); } finally { await request?.cancel(); }
}

async function exchange(channel: ReturnType<typeof createChannel>) {
  for await (const data of lines()) {
    if (!record(data)) { send({ error: "invalid" }); continue; }
    const { op, to, requestId, threadId, text, mode, waitMs } = data;
    try {
      if (op === "session") { send(await channel.session()); continue; }
      if (typeof requestId !== "string") { send({ error: "invalid" }); continue; }
      if (op === "ask" && typeof to === "string" && typeof threadId === "string" && typeof text === "string") {
        send(await channel.ask(to, { requestId, threadId, text, mode: mode === "work" ? mode : undefined, waitMs: waitMs as number | undefined }));
      } else if (op === "get" || op === "wait" || op === "cancel") send(await channel[op](requestId));
      else send({ error: "invalid" });
    } catch (error) { send({ error: error instanceof Unconfirmed ? "unknown" : error instanceof SelectionError ? "select_session" : "offline" }); }
  }
}

async function main([op, app, alias]: string[]) {
  if (op === "auto-connect" && app === undefined) {
    send(await autoConnect(lines()).catch(() => ({ op: "error", message: "Auto-connect unavailable. Refresh and verify the file before trying again." })));
    return;
  }
  if (op === "local-epoch") { send(await localEpoch(dir)); return; }
  if (op === "stop-local" && app && UUID.test(app)) { send(await localEpoch(dir, app)); return; }
  if (op === "discover") { send(await discover(dir)); return; }
  if (op === "client") return client(app, alias);
  if (op === "find") {
    const { value } = await lines().next();
    if (!record(value) || typeof value.root !== "string" || typeof value.query !== "string") throw new Error("Invalid input");
    send(await find(value.root, value.query, Date.now() + FIND_MS, typeof value.after === "string" ? value.after : undefined));
    return;
  }
  if (op !== "serve" && op !== "control") throw new Error("Invalid command");
  const first = await lines().next();
  const input = first.value;
  if (!record(input) || typeof input.key !== "string" || !UUID.test(input.key)) throw new Error("Invalid input");
  if (op === "control" && typeof input.identity === "string") {
    send(await call(pathFor(dir, ownerCode(input.key)), input.identity, input.key, input.data));
    return;
  }
  if (op !== "serve") throw new Error("Invalid command");
  const cli = fileURLToPath(new URL("../skills/relay-message/scripts/message.mjs", import.meta.url));
  const server = await serve(dir, cli, input).catch(error => {
    if (error instanceof RequestClosed) send({ error: "expired" });
    throw error;
  });
  let stopped = false;
  const shutdown = () => {
    if (stopped) return;
    stopped = true;
    void server.close().then(() => process.exit(0), () => process.exit(1));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  process.stdout.on("error", shutdown);
  const parent = process.ppid;
  setInterval(() => {
    if (process.ppid !== parent || !process.stdout.write("\n")) shutdown();
    else void server.check();
  }, LIFE_MS).unref();
  send({ identity: server.identity });
}

if (process.argv[1] && process.argv[1] !== "-" && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof SocketPathTooLong ? error.message : "Channel unavailable. Check pairing and the private home.");
    process.exitCode = 1;
  });
}
