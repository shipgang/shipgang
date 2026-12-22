import { fileURLToPath } from "node:url";
import { BODY_LIMIT, InvalidBody, relayLookup, relay } from "./messaging/relay.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { listEndpoints, registerEndpoint, unregisterEndpoint } from "./messaging/registry.ts";

const dir = join(homedir(), ".shipgang-peers");

async function input() {
  let text = "";
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  try {
    for await (const chunk of process.stdin) {
      text += decoder.decode(chunk, { stream: true });
      if (text.length > BODY_LIMIT) throw new InvalidBody("Input too long; limit: " + BODY_LIMIT + " UTF-16 units");
    }
    text += decoder.decode();
  } catch (error) {
    if (error instanceof InvalidBody) throw error;
    throw new InvalidBody("Expected UTF-8 text on stdin");
  }
  if (!text.trim()) throw new InvalidBody("Missing input");
  return text;
}

async function main([action, ...args]: string[]) {
  if (action === "list" && !args.length) {
    const items = await listEndpoints(dir);
    return items.map(({ alias, address }) => ({ alias, address }));
  }
  if (action === "register" && !args.length) {
    const { address } = await registerEndpoint(dir, JSON.parse(await input()));
    return { address };
  }
  if (action === "revoke-own" && !args.length) {
    const { sessionId, socketPath, attemptId, address } = JSON.parse(await input());
    return { removed: await unregisterEndpoint(dir, { sessionId, socketPath, attemptId, address }) };
  }
  if (action === "revoke" && !args.length) {
    return { removed: await unregisterEndpoint(dir, (await input()).trim()) };
  }
  if (action === "relay" && args.length === 2 && args[0] === "--experimental") {
    const state = await relay(dir, fileURLToPath(import.meta.url), args[1], await input());
    if (state !== "queued") process.exitCode = 1;
    return { state };
  }
  if (args.length === 1) {
    const [target] = args;
    if (action === "read" || action === "check") return relayLookup(dir, action, target);
  }
  throw new Error("Expected list or relay");
}

try {
  console.log(JSON.stringify(await main(process.argv.slice(2))));
} catch (error) {
  console.error(error instanceof InvalidBody ? error.message : process.argv[2] === "relay" && process.argv[3] !== "--experimental"
    ? "External relay is experimental and disabled by default. See the relay-message skill."
    : "ShipGang unavailable. Check the command, endpoint and private registry.");
  process.exitCode = 1;
}
