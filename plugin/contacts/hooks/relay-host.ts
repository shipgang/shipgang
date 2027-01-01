import type { EngineInterface } from "claude-code";
import type { Here } from "./deliver";
import { denied, homeOf, joinRelay, relayHere } from "./relay";
import { at, failure, HELLO, joined, kick, post, v1, type Failure, type Relay } from "./relay-net";
import { PIN, PORT, PROBE_MS } from "./relay-where";

// The port is the lock: only one session can host, and the relay watches the shared Stop choice.

const CHOICE = "/.shipgang-machines/host";
const STATE = "/.shipgang-machines/relay.json";
const ROUNDS = 4;
// Give the relay’s one-second host-choice poll time to observe Stop.
const ENDS_MS = 300;
const ENDS = 10;
const PAUSE_MS = 4000;
const PAUSE_MAX_MS = 60_000;

export type Hosting =
  | { state: "off"; stopped: boolean; previous: boolean }
  | { state: "starting" }
  | { state: "on"; line: string }
  | { state: "error"; say: string };
export type Said = { ok: true; line: string } | { ok: false; say: string };
type Own = { base: string; pin: string; admin: string; machines: string[] };

const NO_HOME = "This session has no home folder to keep the relay's files in.";
const NO_NODE = "ShipGang starts the relay with Node.js, and this session finds no node to run.";
const TAKEN = "Another program has port " + PORT + " of this machine, so the relay cannot start. Stop that program, or stop hosting here.";
const FOREIGN = (where: string) => "Another program answers at " + where + ", with a key that is not this relay's. Nothing was sent to it. Stop that program, or stop hosting here.";

async function choice($: EngineInterface) {
  const home = await homeOf($);
  return home ? (await $.fs.read(home + CHOICE).catch(() => "")).trim() : "";
}

async function own($: EngineInterface): Promise<Own | undefined> {
  const home = await homeOf($);
  if (!home) return undefined;
  let state: { port?: unknown; pin?: unknown; admin?: unknown; machines?: Record<string, unknown> };
  try { state = JSON.parse(await $.fs.read(home + STATE)); } catch { return undefined; }
  if (!Number.isInteger(state.port) || typeof state.pin !== "string" || !PIN.test(state.pin) || typeof state.admin !== "string") return undefined;
  return { base: "https://127.0.0.1:" + state.port, pin: state.pin, admin: state.admin, machines: Object.keys(state.machines ?? {}) };
}

// Only “down” proves the port has no listener; other failures cannot authorize a takeover.
async function ask($: EngineInterface, o: Own, path: string): Promise<{ join?: string; hosted?: boolean } | Failure> {
  try {
    if (path === "/hello") return (await v1($, o, "", HELLO, PROBE_MS)).error ? "other" : {};
    const r = await post($, o, o.admin, path, {}, PROBE_MS);
    return r.status === 200 ? (r.body ?? {}) as { join?: string; hosted?: boolean } : "other";
  } catch (error) { return failure(error); }
}

function start($: EngineInterface, relay: Relay) {
  const child = $.process.spawn({ argv: ["node", $.plugin.root + "/dist/relay.mjs", "--hosted", "--instance", relay.terminal] });
  let ready!: (up: boolean) => void, stopped = false;
  relay.child = {
    stop: () => {
      stopped = true;
      void (child as AsyncGenerator<unknown, unknown>).return(undefined).catch(() => undefined);
    },
    ready: new Promise(resolve => { ready = resolve; }),
  };
  void (async () => {
    let said = "", code: number | null = 1, up = false;
    try {
      for (;;) {
        const piece = await child.next();
        if (piece.done) {
          code = piece.value.code;
          break;
        }
        if (piece.value.stream === "stderr") said = piece.value.text;
        // The relay announces its listening addresses on stdout.
        else {
          up = true;
          ready(true);
        }
      }
    } catch { said = NO_NODE; }
    relay.child = undefined;
    // Exit 2 is the relay’s port-in-use signal.
    relay.hostSaid = stopped || code === 0 || code === null ? undefined : code === 2 ? TAKEN : said.trim().split("\n").at(-1) || "The relay stopped by itself.";
    const ms = up || !relay.hostSaid || code === 2 ? 0 : Math.min(PAUSE_MAX_MS, 2 * (relay.hostWait?.ms ?? PAUSE_MS / 2));
    relay.hostWait = ms ? { ms, until: await $.clock.now() + ms } : undefined;
    ready(false);
  })();
}

export async function tend($: EngineInterface, relay: Relay) {
  if (relay.child || await choice($) !== "on") return;
  if (relay.hostWait && await $.clock.now() < relay.hostWait.until) return;
  const o = await own($);
  if (o && await ask($, o, "/hello") !== "down") return;
  start($, relay);
}

export async function hosting($: EngineInterface, _here: Here, relay: Relay): Promise<Hosting> {
  const [mark, o, j] = await Promise.all([choice($), own($), joined($).catch(() => undefined)]);
  const member = !!o && j?.pin === o.pin;
  // After Stop hosting, a relay run by hand or as a service on this folder keeps this machine connected.
  const stopped = mark === "off" && member && typeof await ask($, o!, "/hello") !== "object";
  const off: Hosting = { state: "off", stopped, previous: !!o && o.machines.some(m => !(member && m === j?.machine)) };
  if (mark !== "on") return off;
  const got = o ? await ask($, o, "/admin/line") : "down";
  if (typeof got === "object") {
    relay.hostSaid = undefined;
    if (!got.join) return { state: "error", say: FOREIGN(at(o!.base)) };
    return got.hosted ? { state: "on", line: got.join } : off;
  }
  if (got !== "down") return { state: "error", say: got === "other" ? FOREIGN(at(o!.base)) : denied(got, o!.base) };
  if (!relay.child) start($, relay);
  return relay.hostSaid ? { state: "error", say: relay.hostSaid } : { state: "starting" };
}

export async function hostHere($: EngineInterface, here: Here, relay: Relay): Promise<Said> {
  const home = await homeOf($);
  if (!home) return { ok: false, say: NO_HOME };
  const before = await choice($);
  try { await $.fs.write(home + CHOICE, "on\n"); } catch { return { ok: false, say: "Not hosting: the choice could not be saved in ~/.shipgang-machines." }; }
  // Restore the choice if startup never worked; otherwise all sessions would keep retrying.
  let up = false;
  const no = async (say: string): Promise<Said> => {
    if (before !== "on" && !up) await $.fs.write(home + CHOICE, "off\n").catch(() => undefined);
    return { ok: false, say };
  };
  relay.hostSaid = undefined;
  let h = await hosting($, here, relay);
  for (let i = 0; i < ROUNDS && (h.state === "starting" || (h.state === "error" && h.say === TAKEN)); i++) {
    await relay.child?.ready;
    h = await hosting($, here, relay);
  }
  const o = await own($);
  if (h.state === "off" && o) return no("The relay at " + at(o.base) + " was started by hand or as a service, so ShipGang does not run it. Join it with the line its code command prints: npm exec --package=@shipgang/sdk -- shipgang-relay code.");
  if (h.state !== "on") return no(h.state === "error" ? h.say : "The relay did not answer after its start. Press Host here again.");
  up = true;
  const member = async () => {
    const j = await joined($).catch(() => undefined);
    return !!j && j.pin === o?.pin && await relayHere($, j).catch(() => false);
  };
  if (o && !await member()) {
    const done = await joinRelay($, here, relay, at(o.base), /^\S+ \S+ \S+ (\S+) /.exec(h.line)?.[1] ?? "", o.pin);
    // Another session of this machine may have joined it with the same code meanwhile.
    if (!done.ok && !await member()) return no(done.say);
    // Joining this machine consumes the code, so peers need a fresh one.
    h = await hosting($, here, relay);
  }
  if (h.state !== "on") return no(h.state === "error" ? h.say : "The relay stopped answering. Press Host here again.");
  kick(relay);
  return { ok: true, line: h.line };
}

export async function stopHosting($: EngineInterface, _here: Here, _relay: Relay): Promise<{ ok: boolean; say: string }> {
  const home = await homeOf($);
  if (!home) return { ok: false, say: NO_HOME };
  try { await $.fs.write(home + CHOICE, "off\n"); } catch { return { ok: false, say: "Still hosting: the choice could not be saved in ~/.shipgang-machines." }; }
  const o = await own($);
  // Another process may reuse the port; only the pinned relay must exit.
  for (let i = 0; o && typeof await ask($, o, "/hello") === "object"; i++) {
    if (i === ENDS) return { ok: false, say: "Hosting is off, but the relay at " + at(o.base) + " has not ended yet. It ends by itself as soon as it runs on." };
    await $.clock.sleep(ENDS_MS);
  }
  return { ok: true, say: "Hosting stopped. The machines that joined keep their keys, and Host here brings the same relay back." };
}
