import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { shipgangV1 } from "../board/live.ts";
import { directory } from "../messaging/registry.ts";
import { CHANNEL_DIR } from "../../plugin/shared/channel.ts";
import { ask, ensure, Leaving, serve } from "../platform/hub.ts";
import { readPage } from "../web/http.ts";
import { orcaPath, show } from "../web/orca.ts";
import { redirectPath, redeemed } from "../web/redirect.ts";
import { boardServer } from "../web/server.ts";
import { hosting } from "./hosting.ts";
import { listeners } from "./listeners.ts";

const HUB = { name: "shipgang", version: "0.9.0" };
const here = (name: string) => fileURLToPath(new URL(name, import.meta.url));
// Beside this file, not in it: the same source must build the same file.
const mine = { version: HUB.version, built: Number(JSON.parse(readFileSync(here("./build.json"), "utf8")).built) };
const OPEN_MS = 8000;
const SOCKET_MAX = 100;
// What Claude's and Orca's programs need from the session that asks. Nothing else of it reaches the background.
const PASSED = ["HOME", "USER", "LOGNAME", "LANG", "SHELL", "TMPDIR", "PATH", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "SHIPGANG_ORCA", "ORCA_TERMINAL_HANDLE"];
const passed = (from: Record<string, unknown>) => Object.fromEntries(PASSED.flatMap(k => typeof from[k] === "string" ? [[k, from[k]]] : []));

function start() {
  // Detached: Claude Code ends its servers' other children with them.
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "serve"], {
    detached: true, stdio: "ignore", cwd: "/", env: { HOME: homedir(), SHIPGANG_HOME: dirname(shipgangV1()) },
  });
  child.on("error", () => {});
  child.unref();
}

async function web(home: string) {
  const binary = orcaPath(process.env);
  if (binary) process.env.SHIPGANG_ORCA = binary;
  const open = async () => {
    await ensure(mine, start);
    return ask<{ url: string }>("/board", { env: passed(process.env) }, OPEN_MS);
  };
  const { url } = await open().catch((error: unknown) => {
    if (error instanceof Leaving) return open();
    throw error;
  });
  const path = redirectPath(join(home, "web"), url);
  if (existsSync(path) && await show(path) && await redeemed(path)) process.stdout.write("Opened the board.");
  else process.stdout.write("Open this link once on the same machine: " + url);
}

try {
  const home = shipgangV1();
  const folder = join(home, "hub");
  await mkdir(home, { recursive: true, mode: 0o700 });
  await directory(folder, true);
  process.chdir(folder);
  if (process.argv[2] === "serve") {
    const page = readPage(here("./board/"));
    await serve(mine, async (hold, leave, asked) => {
      const board = await boardServer(home, page, hold);
      const local = listeners(join(homedir(), CHANNEL_DIR), hold);
      const relay = hosting(join(homedir(), ".shipgang-machines"), here("./relay.mjs"), hold, leave, asked);
      return {
        routes: { ...local.routes, ...relay.routes, "/board": async ({ env }) => ({ url: await board.open(passed(env as Record<string, unknown>)) }) },
        quiet: () => local.quiet() && relay.quiet(),
        close: async () => { await Promise.all([board.close(), local.close(), relay.close()]); },
      };
    });
    process.exit(0);
  }
  if (process.argv[2] === "web") await web(home);
  // For a session's hooks, which reach the socket by its whole path.
  if (process.argv[2] === "start") {
    const socket = join(folder, "hub.sock");
    if (Buffer.byteLength(socket) > SOCKET_MAX) process.stdout.write(JSON.stringify({ error: `Private socket path exceeds ${SOCKET_MAX} bytes. Use a shorter home directory.` }));
    else { await ensure(mine, start); process.stdout.write(JSON.stringify({ socket })); }
  }
} catch {
  process.exit(1);
}
