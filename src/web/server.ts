import { lstatSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { join } from "node:path";
import { openBoard } from "../board/board.ts";
import { claudeAgents } from "../board/claude.ts";
import { orca } from "../channel/orca-roster.ts";
import { directory } from "../messaging/registry.ts";
import { isErrno } from "../platform/errno.ts";
import { publish } from "../platform/ipc.ts";
import { Leaving } from "../platform/hub.ts";
import { lockDirectory } from "../platform/lock.ts";
import { type readPage, serve } from "./http.ts";
import { webHost } from "./orca.ts";
import { clearRedirects } from "./redirect.ts";

// From the background process's own folder beside it: a long home path can exceed the Unix socket limit.
const SOCKET = "../web/open.sock";
const WAIT_MS = 3000;
const ADDRESS = /^http:\/\/127\.0\.0\.1:\d{1,5}\/#[-_a-zA-Z0-9]{43}$/;

/** A board of ShipGang 0.8 or older that still runs: it answers with an address, then leaves when its last page closes. */
async function older() {
  const stat = lstatSync(SOCKET, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isSocket() || stat.uid !== process.geteuid!()) throw new Error("Unexpected board socket");
  const socket = connect(SOCKET);
  socket.setTimeout(WAIT_MS, () => socket.destroy(new Error("No answer")));
  try {
    let url = "";
    for await (const chunk of socket) url += chunk;
    if (!ADDRESS.test(url)) throw new Error("Incompatible board server");
    return url;
  } catch (error) {
    if (!isErrno(error, "ECONNREFUSED", "ENOENT")) throw error;
    if (isErrno(error, "ECONNREFUSED")) unlinkSync(SOCKET);
  }
}

/** The board's server. hold keeps the process for as long as a page is open. */
export async function boardServer(home: string, page: ReturnType<typeof readPage>, hold: () => () => void, idleMs?: number) {
  const folder = join(home, "web");
  const state = join(folder, "server.json");
  await directory(folder, true);
  let web: Awaited<ReturnType<typeof serve>> | undefined;
  let socket: Awaited<ReturnType<typeof publish>> | undefined;
  // Whoever opened the board last says where its programs are.
  let env: NodeJS.ProcessEnv = {};
  const locked = async <T>(act: () => T | Promise<T>) => {
    const lock = await lockDirectory(folder, WAIT_MS);
    try { return await act(); } finally { await lock.close(); }
  };
  const unpublish = (mine = socket) => locked(() => mine?.remove()).catch(() => {});

  async function start() {
    const release = hold();
    let control: Server | undefined;
    try {
      web = await serve(page, changed => openBoard(webHost(args => orca(args, env)), { home, changed, claude: () => claudeAgents(env) }), () => {
        web = undefined;
        control?.close();
        rmSync(state, { force: true });
        // One that leaves has the lock already.
        if (!left) void unpublish();
        release();
      }, idleMs);
    } catch (error) { release(); throw error; }
    clearRedirects(folder);
    writeFileSync(state, JSON.stringify({ pid: process.pid, started: Math.round(performance.timeOrigin) }), { mode: 0o600 });
    // A session of 0.8 opens the board here: it reads an address and nothing else.
    control = createServer(asker => {
      asker.on("error", () => asker.destroy());
      try { asker.end(web!.launch(folder)); } catch { asker.destroy(); }
    });
    socket = await publish(control, SOCKET);
    return web;
  }

  let left = false;
  return {
    open: (from: NodeJS.ProcessEnv) => locked(async () => {
      if (left) throw new Leaving("It is leaving");
      env = from;
      const url = web?.launch(folder) ?? await older() ?? (await start()).launch(folder);
      // It began to leave meanwhile, and the address with it.
      if (left) throw new Leaving("It is leaving");
      return url;
    }),
    async close() {
      left = true;
      await locked(() => {
        web?.close();
        socket?.remove();
      });
    },
  };
}
