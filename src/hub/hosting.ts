// The relay this machine hosts for the others, in a process of its own since it faces the network. It runs for as long as the person's choice says.
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

const LOOK_MS = 1000;
const PAUSE_MS = 4000;
const PAUSE_MAX_MS = 60_000;
// A relay that finds its folder taken waits five seconds for the one that has it.
const PRESS_MS = 8000;
// Within the time the process gives all its parts to close.
const END_MS = 1500;
// As long as an invite for one machine lasts: the person may close Claude here and go there.
const NOBODY_MS = 600_000;
// The relay's own word for a port or a folder another one holds.
const TAKEN = 2;

type Child = ChildProcessByStdio<null, Readable, Readable>;
const run = (args: string[], env: NodeJS.ProcessEnv): Child => spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"], env });

/** Claude Code keeps an uninstalled plugin's folder for a while and marks it. An update marks the old version's too, beside one without the mark. */
function uninstalled(script: string) {
  const root = dirname(dirname(script)), marked = (dir: string) => existsSync(join(dir, ".orphaned_at"));
  if (!marked(root)) return false;
  try { return readdirSync(dirname(root), { withFileTypes: true }).every(d => !d.isDirectory() || marked(join(dirname(root), d.name))); } catch { return true; }
}

/** leave: for when its own files are gone, as after an update: the next session starts one that has them. asked: when a session last was there. */
export function hosting(folder: string, script: string, hold: () => () => void, leave: () => void, asked: () => number, start: typeof run = run) {
  let child: Child | undefined, settled: Promise<void> | undefined, release: (() => void) | undefined;
  let up = false, closed = false, pause = 0, until = 0, at = "";
  let failed: { taken: true } | { say: string } | undefined;

  const chosen = () => { try { return readFileSync(join(folder, "host"), "utf8").trim() === "on"; } catch { return false; } };
  const state = (): { port?: number; machines?: object; several?: { until: number; ended?: true } } => { try { return JSON.parse(readFileSync(join(folder, "relay.json"), "utf8")); } catch { return {}; } };
  const nobody = () => {
    const { machines = {}, several } = state();
    return Object.keys(machines).length < 2 && !(several && !several.ended && Date.now() <= several.until);
  };
  const answers = () => new Promise<boolean>(resolve => {
    const { port } = state();
    if (typeof port !== "number") return resolve(false);
    const socket = connect(port, "127.0.0.1").once("connect", () => { socket.destroy(); resolve(true); }).once("error", () => resolve(false));
  });

  const addresses = () => Object.values(networkInterfaces()).flat().map(n => n?.address).join();

  function begin(path?: string) {
    if (!existsSync(script) || !existsSync(process.execPath)) return leave();
    const it = child = start([script, "--hosted"], path ? { ...process.env, PATH: path } : process.env);
    let last = "";
    up = false;
    failed = undefined;
    settled = new Promise(resolve => {
      it.stdout.once("data", () => { up = true; pause = 0; resolve(); });
      it.stderr.on("data", part => { last = String(part).trim().split("\n").at(-1)!; });
      it.once("error", () => {}).once("close", code => {
        child = undefined;
        failed = code === 0 || code === null ? undefined : code === TAKEN ? { taken: true } : { say: last || "The relay stopped by itself." };
        pause = up || !failed ? 0 : Math.min(PAUSE_MAX_MS, pause * 2 || PAUSE_MS);
        until = Date.now() + pause;
        at = addresses();
        resolve();
      });
    });
  }

  async function look() {
    // Also while it hosts: an uninstalled plugin leaves nothing running.
    if (!existsSync(script) || uninstalled(script)) return leave();
    const on = chosen();
    if (on ? Date.now() - asked() < NOBODY_MS || !nobody() : child) release ??= hold();
    else { release?.(); release = undefined; }
    if (child || !on) return;
    // A network that came back, as after a sleep, is worth a try at once.
    if ((Date.now() >= until || addresses() !== at) && !await answers() && !child && !closed) begin();
  }
  const timer = setInterval(() => void look(), LOOK_MS);

  return {
    routes: {
      /** A press, which no pause holds up. What the start came to: nothing when a relay runs or still starts. path: where to find openssl. */
      async "/relay/host"({ path }: Record<string, unknown>) {
        if (!child) {
          if (await answers()) return;
          if (!child && !closed) begin(typeof path === "string" ? path : undefined);
        }
        await Promise.race([settled, delay(PRESS_MS, undefined, { ref: false })]);
        return failed;
      },
    },
    /** One that ends tells the other machines so first. */
    quiet: () => !child || chosen(),
    async close() {
      closed = true;
      clearInterval(timer);
      const it = child;
      if (!it) return;
      const ended = once(it, "close");
      it.kill();
      await Promise.race([ended, delay(END_MS, undefined, { ref: false })]);
      it.kill("SIGKILL");
    },
  };
}
