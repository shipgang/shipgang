// One background ShipGang for each ShipGang folder, started by whoever needs it first.
// Both ends run inside its folder: a long home path can exceed the Unix socket limit.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { isRecord } from "../../sdk/src/protocol.ts";
import { isErrno } from "./errno.ts";
import { publish } from "./ipc.ts";
import { lockDirectory } from "./lock.ts";
import { alive, startMark } from "./processes.ts";

const SOCKET = "./hub.sock";
const STATE = "./hub.json";
const ANSWER_MS = 2000;
// A machine that wakes is late with everything for a moment.
const AGAIN_MS = 3000;
const LATE_MS = 1000;
const KILLED_MS = 2000;
const START_MS = 20_000;
const FIRST_WAIT_MS = 500;
const STEP_MS = 20;
const LOCK_MS = 10_000;
const IDLE_MS = 180_000;
const OWN_MS = 2000;
const QUIET_MS = 100;
const BODY_MAX = 65_536;
const OK = 200, BAD = 400, MISSING = 404, LEAVING = 503;

/** built: when its files last changed, so two checkouts of one version are told apart. */
export type Build = { version: string; built: number };
export type Hello = Build & { pid: number; leaving: boolean };
type Body = Record<string, unknown>;
/** What the process does for others. */
export type Work = { routes: Record<string, (body: Body, /** Aborts when whoever asked is gone. */ signal: AbortSignal) => unknown>; close(): Promise<void> | void; /** Nothing would be cut short; always, when left out. */ quiet?(): boolean };
/** Nothing was done: the next one can be asked. */
export class Leaving extends Error {}

function older(a: Build, b: Build) {
  const order = a.version.localeCompare(b.version, "en", { numeric: true });
  return order < 0 || order === 0 && a.built < b.built;
}

export function ask<T>(path: string, body: object = {}, ms = ANSWER_MS) {
  return new Promise<T>((resolve, reject) => {
    const req = request({ socketPath: SOCKET, path, method: "POST", agent: false }, res => {
      let text = "";
      res.setEncoding("utf8").on("data", (part: string) => { text += part; }).on("error", reject).on("end", () => {
        try {
          const answer = JSON.parse(text);
          if (res.statusCode === OK) resolve(answer);
          else reject(res.statusCode === LEAVING ? new Leaving(answer.error) : new Error(answer.error));
        } catch (error) { reject(error); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error("No answer")), ms);
    req.on("error", reject).on("close", () => clearTimeout(timer)).end(JSON.stringify(body));
  });
}

/** Alive means it answers. */
const look = () => ask<Hello>("/hello").catch((error: unknown) => isErrno(error, "ENOENT", "ECONNREFUSED") ? "absent" as const : "silent" as const);

/** The process that answers, started when none does. An older one is asked to leave first, and used as it is while it is busy; so is a newer one. */
export async function ensure(mine: Build, start: () => void): Promise<Hello> {
  const until = Date.now() + START_MS;
  let asked = 0;
  for (let wait = FIRST_WAIT_MS; Date.now() < until;) {
    // oxlint-disable-next-line no-await-in-loop -- one try at a time
    const seen = await look();
    if (typeof seen === "object") {
      if (!seen.leaving && (!older(seen, mine) || asked === seen.pid)) return seen;
      // oxlint-disable-next-line no-await-in-loop -- its place is free only once it has left
      if (!seen.leaving) await ask("/leave", mine).then(() => { asked = seen.pid; }, () => {});
      // oxlint-disable-next-line no-await-in-loop -- polls until it has left
      await delay(STEP_MS);
      continue;
    }
    start();
    // oxlint-disable-next-line no-await-in-loop -- one try at a time
    await appears(Date.now() + (seen === "silent" ? AGAIN_MS + ANSWER_MS + ANSWER_MS : 0) + wait);
    wait *= 2;
  }
  throw new Error("ShipGang's background process did not start");
}

async function appears(until: number) {
  while (Date.now() < until) {
    // oxlint-disable-next-line no-await-in-loop -- polls for the socket
    await delay(STEP_MS);
    // oxlint-disable-next-line no-await-in-loop -- polls for the socket
    if (typeof await look() === "object") return;
  }
}

/** Ends one that hangs, since it would keep its names and streams. False when it was only slow. */
async function endSilent() {
  // Before the last look: this can take seconds, in which a slow one may have come back.
  const hung = await recorded();
  let took;
  do {
    const at = Date.now();
    // oxlint-disable-next-line no-await-in-loop -- one look at a time
    await delay(AGAIN_MS);
    // oxlint-disable-next-line no-await-in-loop -- one look at a time
    const seen = await look();
    if (seen !== "silent") return seen === "absent";
    took = Date.now() - at;
    // Late itself, as after a sleep or under load: the other one gets another chance.
  } while (took > AGAIN_MS + ANSWER_MS + LATE_MS);
  if (hung === undefined) return true;
  process.kill(hung, "SIGKILL");
  // oxlint-disable-next-line no-await-in-loop -- its locks are free once it is gone
  for (const until = Date.now() + KILLED_MS; alive(hung) && Date.now() < until;) await delay(STEP_MS);
  return true;
}

/** The process that wrote the state, if it still runs. A pid is reused, so its start must be the same too. */
async function recorded() {
  try {
    const state: unknown = JSON.parse(readFileSync(STATE, "utf8"));
    if (isRecord(state) && typeof state.pid === "number" && typeof state.started === "string" && await startMark(state.pid) === state.started) return state.pid;
  } catch {}
}

/** Resolves once this process may end: at once when another one answers, else when it has left. */
export async function serve(mine: Build, work: (hold: () => () => void, leave: () => void, asked: () => number) => Work | Promise<Work>, idleMs = IDLE_MS) {
  const lock = await lockDirectory(".", LOCK_MS);
  const ended = Promise.withResolvers<void>();
  try {
    // Another start can have won while this one waited for the lock.
    const seen = await look();
    if (typeof seen === "object" || seen === "silent" && !await endSilent()) return;

    let holds = 0, leaving = false, last = Date.now();
    let wanted: NodeJS.Timeout | undefined;
    let idle: NodeJS.Timeout | undefined;
    const rest = () => {
      clearTimeout(idle);
      if (!holds && !leaving) idle = setTimeout(() => void leave(), idleMs);
    };
    const { routes, close, quiet = () => true } = await work(() => {
      let held = true;
      holds++;
      rest();
      return () => { if (held) { held = false; holds--; rest(); } };
    }, depart, () => last);

    const open = new Set<Promise<unknown>>();
    const server = createServer((req, res) => {
      last = Date.now();
      const asker = new AbortController();
      const done = new Promise<void>(resolve => { res.once("close", () => { if (!res.writableFinished) asker.abort(); resolve(); }); });
      open.add(done);
      void done.then(() => open.delete(done));
      const answer = (status: number, value: unknown, then?: () => void) => { res.statusCode = status; res.end(JSON.stringify(value), then); };
      const handle = async () => {
        let text = "";
        for await (const part of req.setEncoding("utf8")) if ((text += part).length > BODY_MAX) throw new Error("Request too large");
        const body: unknown = JSON.parse(text);
        if (!isRecord(body)) throw new Error("Invalid request");
        if (req.url === "/hello") return answer(OK, { ...mine, pid: process.pid, leaving });
        if (req.url === "/leave") {
          // Only for a newer one, or two versions would replace each other in turn.
          if (typeof body.version !== "string" || typeof body.built !== "number" || !older(mine, { version: body.version, built: body.built })) return answer(BAD, { error: "Not newer than " + mine.version });
          // At the first quiet moment; until then it works on as it is.
          return answer(OK, {}, () => { wanted ??= setInterval(depart, QUIET_MS); depart(); });
        }
        if (leaving) throw new Leaving("It is leaving");
        const route = Object.hasOwn(routes, req.url ?? "") ? routes[req.url!] : undefined;
        if (!route) return answer(MISSING, { error: "The ShipGang that runs in the background (" + mine.version + ") cannot do this. Nothing was done." });
        answer(OK, await route(body, asker.signal) ?? {});
      };
      void handle().catch((error: Error) => answer(error instanceof Leaving ? LEAVING : BAD, { error: error.message }));
    });
    const state = { ...mine, pid: process.pid, started: await startMark(process.pid) };
    writeFileSync(STATE, JSON.stringify(state), { mode: 0o600 });
    const socket = await publish(server, SOCKET);

    function depart() { if (quiet()) void leave(); }
    async function leave() {
      if (leaving) return;
      leaving = true;
      clearInterval(wanted);
      clearTimeout(idle);
      await Promise.race([Promise.resolve(close()).catch(() => {}), delay(ANSWER_MS)]);
      // Whoever still waits hears that it leaves, not a broken connection.
      await Promise.race([Promise.all(open), delay(ANSWER_MS)]);
      const lock = await lockDirectory(".", LOCK_MS).catch(() => undefined);
      if (lock) {
        if (socket.own()) rmSync(STATE, { force: true });
        socket.remove();
        await lock.close();
      }
      ended.resolve();
    }
    // Without its path nobody can reach it, as when the folder was deleted.
    setInterval(() => { if (!socket.own()) void leave(); }, OWN_MS).unref();
    process.once("SIGTERM", () => void leave());
    process.once("SIGINT", () => void leave());
    rest();
  } finally { await lock.close(); }
  return ended.promise;
}
