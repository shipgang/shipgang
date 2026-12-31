import type { EngineInterface } from "claude-code";
import type { Here } from "./deliver";
import { denied, homeOf, joinRelay, relayHere } from "./relay";
import { at, failure, joined, kick, post, type Failure, type Relay } from "./relay-net";
import { PIN, PORT, PROBE_MS } from "./relay-where";

// Host here: ShipGang runs the relay itself, as a child of whichever session of this machine is open. The port is the
// lock: every session starts the relay when nothing answers there, and all but one find the port taken. The relay reads
// the choice every second and ends when it is no longer "on", so Stop hosting is that one write.

// "on": this machine hosts. "off": it did, and Stop hosting ended it.
const CHOICE = "/.shipgang-machines/host";
const STATE = "/.shipgang-machines/relay.json";
// A start that lost the port to another session's ends within a tenth of a second, and that one answers by then.
const ROUNDS = 4;
// The relay looks at the choice once a second.
const ENDS_MS = 300;
const ENDS = 10;
// A relay that cannot run here, as with no address to listen on, is started less often each time, by every terminal.
const PAUSE_MS = 4000;
const PAUSE_MAX_MS = 60_000;

/** `stopped`: hosting was stopped here, and this machine is still a member of that relay. `previous`: the relay that
 * ran here knows other machines. */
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

/** What the relay of this folder wrote at its last start. */
async function own($: EngineInterface): Promise<Own | undefined> {
  const home = await homeOf($);
  if (!home) return undefined;
  let state: { port?: unknown; pin?: unknown; admin?: unknown; machines?: Record<string, unknown> };
  try { state = JSON.parse(await $.fs.read(home + STATE)); } catch { return undefined; }
  if (!Number.isInteger(state.port) || typeof state.pin !== "string" || !PIN.test(state.pin) || typeof state.admin !== "string") return undefined;
  return { base: "https://127.0.0.1:" + state.port, pin: state.pin, admin: state.admin, machines: Object.keys(state.machines ?? {}) };
}

/** "down": nothing answers there. Any other failure: something does that is not this relay, or curl cannot tell. */
async function ask($: EngineInterface, o: Own, path: string): Promise<{ join?: string; hosted?: boolean } | Failure> {
  try {
    const r = await post($, o, path === "/hello" ? "" : o.admin, path, {}, PROBE_MS);
    return r.status === 200 ? (r.body ?? {}) as { join?: string; hosted?: boolean } : "other";
  } catch (error) { return failure(error); }
}

function start($: EngineInterface, relay: Relay) {
  const child = $.process.spawn({ argv: ["node", $.plugin.root + "/contacts/relay/relay.mjs", "--hosted", "--terminal", relay.terminal] });
  let ready!: (up: boolean) => void, stopped = false;
  relay.child = {
    stop: () => {
      stopped = true;
      void (child as AsyncGenerator<unknown, unknown>).return(undefined).catch(() => undefined);
    },
    ready: new Promise(resolve => { ready = resolve; }),
  };
  // The loop is the child's life: it ends with the relay, or with this session.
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
        // Its first words are the addresses it listens on.
        else {
          up = true;
          ready(true);
        }
      }
    } catch { said = NO_NODE; }
    relay.child = undefined;
    // 2: another relay has the port, most often this machine's own from another session.
    relay.hostSaid = stopped || code === 0 || code === null ? undefined : code === 2 ? TAKEN : said.trim().split("\n").at(-1) || "The relay stopped by itself.";
    // Another session's relay, a Stop or a relay that ran: the next start may come at once.
    const ms = up || !relay.hostSaid || code === 2 ? 0 : Math.min(PAUSE_MAX_MS, 2 * (relay.hostWait?.ms ?? PAUSE_MS / 2));
    relay.hostWait = ms ? { ms, until: await $.clock.now() + ms } : undefined;
    ready(false);
  })();
}

/** Every interactive session of a machine that hosts runs this as it asks the relay, so one of them has it running. */
export async function tend($: EngineInterface, relay: Relay) {
  if (relay.child || await choice($) !== "on") return;
  if (relay.hostWait && await $.clock.now() < relay.hostWait.until) return;
  const o = await own($);
  if (o && await ask($, o, "/hello") !== "down") return;
  start($, relay);
}

/** For the Machines page. While this machine hosts and its relay does not answer, the call starts it. */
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
    // Run by hand or as a service: an ordinary relay this machine may have joined.
    return got.hosted ? { state: "on", line: got.join } : off;
  }
  if (got !== "down") return { state: "error", say: got === "other" ? FOREIGN(at(o!.base)) : denied(got, o!.base) };
  if (!relay.child) start($, relay);
  return relay.hostSaid ? { state: "error", say: relay.hostSaid } : { state: "starting" };
}

/** One press: this machine hosts from now on, its relay runs, the machine has joined it, and `line` is what another
 * machine pastes. */
export async function hostHere($: EngineInterface, here: Here, relay: Relay): Promise<Said> {
  const home = await homeOf($);
  if (!home) return { ok: false, say: NO_HOME };
  const before = await choice($);
  try { await $.fs.write(home + CHOICE, "on\n"); } catch { return { ok: false, say: "Not hosting: the choice could not be saved in ~/.shipgang-machines." }; }
  // Left "on", every session of this machine would go on starting a relay that cannot run. Once it answered, it can,
  // and another press may have reported it running.
  let up = false;
  const no = async (say: string): Promise<Said> => {
    if (before !== "on" && !up) await $.fs.write(home + CHOICE, "off\n").catch(() => undefined);
    return { ok: false, say };
  };
  relay.hostSaid = undefined;
  let h = await hosting($, here, relay);
  // Each round waits for the start it made: for its first words, or for its end when another session's has the port.
  for (let i = 0; i < ROUNDS && (h.state === "starting" || (h.state === "error" && h.say === TAKEN)); i++) {
    await relay.child?.ready;
    h = await hosting($, here, relay);
  }
  const o = await own($);
  if (h.state === "off" && o) return no("The relay at " + at(o.base) + " was started by hand or as a service, so ShipGang does not run it. Join it with the line from node relay.mjs code.");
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
    // That code went into this machine's own join: the line for the others carries a new one.
    h = await hosting($, here, relay);
  }
  if (h.state !== "on") return no(h.state === "error" ? h.say : "The relay stopped answering. Press Host here again.");
  // This terminal asks the relay now, not at the end of the pause its last failed ask left.
  kick(relay);
  return { ok: true, line: h.line };
}

/** Ends the relay whichever session runs it, and says so once it has ended. The machines that joined keep their keys,
 * so Host here brings it back. */
export async function stopHosting($: EngineInterface, _here: Here, _relay: Relay): Promise<{ ok: boolean; say: string }> {
  const home = await homeOf($);
  if (!home) return { ok: false, say: NO_HOME };
  try { await $.fs.write(home + CHOICE, "off\n"); } catch { return { ok: false, say: "Still hosting: the choice could not be saved in ~/.shipgang-machines." }; }
  const o = await own($);
  // Only this relay's own answer means it runs on; another program on the port does not end because of the choice.
  for (let i = 0; o && typeof await ask($, o, "/hello") === "object"; i++) {
    if (i === ENDS) return { ok: false, say: "Hosting is off, but the relay at " + at(o.base) + " has not ended yet. It ends by itself as soon as it runs on." };
    await $.clock.sleep(ENDS_MS);
  }
  return { ok: true, say: "Hosting stopped. The machines that joined keep their keys, and Host here brings the same relay back." };
}
