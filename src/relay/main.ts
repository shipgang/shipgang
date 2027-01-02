#!/usr/bin/env node
// One relay carries messages between the machines of one owner on a LAN or a tailnet.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import type { RelayState } from "./members.ts";
import { NoAnswer, ShipGangError } from "../../sdk/src/protocol.ts";
import { kindOf, relayCall } from "../../sdk/src/relay.ts";
import { addresses, answered, hostPort, PORT, pinOf } from "./net.ts";
import { serve, type Options } from "./server.ts";

type Relay = Awaited<ReturnType<typeof serve>>;
import { load } from "./store.ts";

// As it was started: shipgang-relay from the SDK's package, node relay.mjs for the file itself.
const started = basename(process.argv[1] ?? "relay.mjs");
const cli = /\.[cm]?js$/.test(started) ? "node " + started : started;
const usage = `Usage:
  ${cli} [--port ${PORT}] [--listen ADDRESS]... [--state FILE]   run the relay
  ${cli} code [--state FILE]             a new join code and the line to type on another machine
  ${cli} list [--state FILE]             the joined machines
  ${cli} remove MACHINE [--state FILE]   its key stops working
  ${cli} key [new | off] [--state FILE]  the join file every machine gets a copy of; new replaces its key, off deletes it`;

const MAX_PORT = 65_535;
// Removing a machine ends its open questions first.
const ADMIN_MS = 10_000;
const SECOND = 1000;
const MINUTE_CHARS = 16;
const NAME_WIDTH = 20;
// A relay that holds the folder but never answers, as a stopped one, leaves the session that hosts waiting this long.
const HOLDER_MS = 5000;
const COMMANDS = ["start", "code", "list", "remove", "key", "help"] as const;
type Command = typeof COMMANDS[number];
function parse(argv: string[]): Options & { command: Command; rest: string[] } {
  const { values: v, positionals: [first = "start", ...rest] } = parseArgs({ args: argv, allowPositionals: true, options: {
    port: { type: "string", default: String(PORT) }, listen: { type: "string", multiple: true, default: [] },
    state: { type: "string", default: join(homedir(), ".shipgang-machines", "relay.json") },
    // As ShipGang's background process starts it on the machine that chose to host; not for a shell.
    // instance: only a session of 0.8 that hosts says it. Remove after 0.9.0, with all it does here.
    hosted: { type: "boolean", default: false }, instance: { type: "string" }, help: { type: "boolean", short: "h", default: false } } });
  const port = /^\d+$/.test(v.port) ? Number(v.port) : NaN;
  if (!(port <= MAX_PORT)) throw new Error("The port is a number from 0 to " + MAX_PORT + ", not " + v.port + ".");
  const command = COMMANDS.find(c => c === first);
  if (!command) throw new Error("Unknown command '" + first + "'.");
  return { command: v.help ? "help" : command, rest, cli, port, listen: v.listen, state: v.state, hosted: v.hosted, ...v.instance === undefined ? {} : { instance: v.instance } };
}

async function admin(o: ReturnType<typeof parse>) {
  const state = load<RelayState | undefined>(o.state, () => undefined);
  if (!state?.port) throw new Error("No relay has run with " + o.state);
  const pin = pinOf(readFileSync(join(dirname(o.state), "relay.crt")));
  const body = o.command === "remove" ? { machine: o.rest[0] } : o.command === "key" ? { op: o.rest[0] } : {};
  const answer = await relayCall({ host: "127.0.0.1", port: state.port, pin, key: state.admin }, body, { path: "/admin/" + o.command, timeoutMs: ADMIN_MS })
    .catch((error: Error) => {
      if (error instanceof NoAnswer && error.why === "other") throw new Error("Another key answers on port " + state.port + ": not this folder's relay. Nothing was sent.");
      throw error instanceof ShipGangError && !(error instanceof NoAnswer) ? error : new Error("The relay is not running on this machine (port " + state.port + ").");
    }) as { say?: string; join?: string; machines?: { machine: string; joined: number; seen?: number; terminals: number }[] };
  if (o.command === "code") return answer.say + "\nOn another machine, in Claude Code: " + answer.join;
  if (o.command !== "list") return answer.say ?? "";
  const machines = answer.machines ?? [];
  if (!machines.length) return "No machine has joined.";
  return machines.map(m => [m.machine.padEnd(NAME_WIDTH), "joined " + new Date(m.joined).toISOString().slice(0, MINUTE_CHARS).replace("T", " "),
    m.seen ? "seen " + Math.round((Date.now() - m.seen) / SECOND) + " s ago" : "not seen", m.terminals + " open"].join("  ")).join("\n");
}

async function start(o: Options) {
  // Before anything is awaited: a session killed while the relay starts would leave it orphaned already.
  const parent = process.ppid;
  const r = await serve(o).catch(async (error: NodeJS.ErrnoException) => {
    console.error(error.code === "ELOCKED" ? error.message : "The relay could not listen: " + error.message);
    // Two sessions that host can start one each at once: the second ends only once the first can be read.
    if (error.code === "ELOCKED" && o.hosted) await answered(dirname(o.state), HOLDER_MS);
    // 2: another relay holds the port or the folder, which a session that hosts takes as the answer to its start.
    process.exit(error.code === "EADDRINUSE" || error.code === "ELOCKED" ? 2 : 1);
  });
  if (o.hosted && !r.hosting()) process.exit(0);
  r.members.publish(r.port, r.tls.pin);
  r.ready();
  console.log(banner(r, o.hosted));
  supervise(o, r, parent);
}

function banner(r: Relay, hosted: boolean) {
  const width = Math.max(...r.hosts.map(h => hostPort(h, r.port).length));
  const lines = r.hosts.map(h => "  " + hostPort(h, r.port).padEnd(width + 3) + kindOf(h));
  const listening = "ShipGang relay is listening on:\n" + lines.join("\n") + "\n";
  // Nobody reads it there, and a code would be a way in nobody asked for, and end the invite that outlived the last session.
  if (hosted) return listening;
  const file = r.members.file.cluster() ? "Copy " + r.members.file.path + " to ~/.shipgang-machines/join on each other machine: Claude Code and every app of the SDK there join by themselves.\n" : "";
  return listening + file + r.members.newCode()
    + "\nOn another machine, in Claude Code: " + r.inviteLine() + "\nAn app joins with the same line: connect({ join })."
    + "\nThe relay keeps running until you stop it (Ctrl+C).";
}

/** Each second: machines of the join file silent for a week and idle terminals go; a hosted relay ends once Stop hosting
 * changed the choice, once what started it is gone, and once its addresses changed, so the next one starts on the right ones. */
function supervise(o: Options, r: Relay, parent: number) {
  const moved = () => { const now = addresses([]); return !now.includes(r.reach) || now.some(a => !r.hosts.includes(a)); };
  // Claude Code ends a session's processes before its hooks run, so the relay closes that session's receiver itself.
  const shutdown = async () => {
    // Only when one member has it: closing another member's terminal of the same name would be worse than waiting.
    const instance = o.instance;
    const mine = instance ? r.terminals.named(instance) : [];
    if (instance && mine.length === 1) await r.host.handle(mine[0]!.caller, { v: 1, op: "close", instance }).catch(() => undefined);
    r.host.stop();
    process.exit(0);
  };
  if (o.hosted) for (const signal of ["SIGTERM", "SIGHUP"] as const) process.on(signal, () => void shutdown());
  setInterval(() => {
    if (o.hosted && (process.ppid !== parent || (!r.hosting() && !r.members.telling.going(Date.now())) || (!o.listen.length && moved()))) void shutdown();
    for (const name of r.members.silent(Date.now())) void r.dropMachine(name, false).then(holds => holds && r.say(holds));
    r.forgetIdleTerminals(Date.now());
  }, SECOND).unref();
}

// A session that started the relay may be killed while the relay runs on: nothing reads its output then.
for (const out of [process.stdout, process.stderr]) out.on("error", () => {});
const o = (() => {
  try { return parse(process.argv.slice(2)); } catch (error) {
    // Not 2: a session that hosts reads that as a folder another relay holds.
    console.error((error as Error).message + "\n" + usage);
    process.exit(1);
  }
})();
if (o.command === "help") console.log(usage);
else if (o.command === "start") await start(o);
else admin(o).then(text => console.log(text), (error: Error) => { console.error(error.message); process.exit(1); });
