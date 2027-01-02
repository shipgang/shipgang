import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, lstatSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openBoard } from "../board/board.ts";
import { shipgangV1 } from "../board/live.ts";
import { directory } from "../messaging/registry.ts";
import { isErrno } from "../platform/errno.ts";
import { lockDirectory } from "../platform/lock.ts";
import { serve } from "./http.ts";
import { clearRedirects, redirectPath, redeemed } from "./redirect.ts";
import { orcaPath, show, webHost } from "./orca.ts";

// Relative to the private working directory: a long home path can exceed the Unix socket limit.
const SOCKET = "./open.sock";
const STATE = "server.json";
const WAIT_MS = 3000;
const ADDRESS = /^http:\/\/127\.0\.0\.1:\d{1,5}\/#[-_a-zA-Z0-9]{43}$/;

async function reuse() {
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

async function start() {
  const home = shipgangV1();
  await mkdir(home, { recursive: true, mode: 0o700 });
  const cwd = join(home, "web");
  await directory(cwd, true);
  process.chdir(cwd);
  const lock = await lockDirectory(".", WAIT_MS);
  try {
    // A version that finds a listener takes only a launch URL. The listener owns both page and protocol.
    const running = await reuse();
    if (running) return running;
    clearRedirects(cwd);
    const page = fileURLToPath(new URL("./board/", import.meta.url));
    const control = createServer(socket => {
      socket.on("error", () => socket.destroy());
      try { socket.end(web.launch(cwd)); } catch { socket.destroy(); }
    });
    const web = await serve(page, changed => openBoard(webHost(), { changed }), () => {
      rmSync(STATE, { force: true });
      control.close();
    });
    control.listen(SOCKET);
    await once(control, "listening");
    chmodSync(SOCKET, 0o600);
    const state = { pid: process.pid, started: Math.round(performance.timeOrigin), port: web.port };
    const temp = STATE + "." + randomUUID();
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: "wx" });
    renameSync(temp, STATE);
    process.once("SIGTERM", web.close);
    process.once("SIGINT", web.close);
    return web.launch(cwd);
  } finally { await lock.close(); }
}

async function launch() {
  const binary = orcaPath(process.env);
  if (binary) process.env.SHIPGANG_ORCA = binary;
  const child = fork(fileURLToPath(import.meta.url), ["serve"], { detached: true, stdio: "ignore", execArgv: [] });
  const url = await new Promise<string>((resolve, reject) => {
    child.once("message", message => {
      if (typeof message === "string" && ADDRESS.test(message)) resolve(message);
      else reject(new Error("Invalid address"));
    });
    child.once("error", reject);
    child.once("exit", () => reject(new Error("Board unavailable")));
  });
  child.unref();
  const path = redirectPath(join(shipgangV1(), "web"), url);
  if (existsSync(path) && await show(path) && await redeemed(path)) process.stdout.write("Opened the board.");
  else process.stdout.write("Open this link once on the same machine: " + url);
}

try {
  if (process.argv[2] === "serve" && process.send) {
    process.send(await start());
    process.disconnect?.();
  } else await launch();
} catch {
  process.exit(1);
}
