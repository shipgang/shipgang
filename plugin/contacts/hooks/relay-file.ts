// The join file: ~/.shipgang-machines/join holds a relay's cluster key, and a machine with it joins that relay by itself.
import type { EngineInterface } from "claude-code";
import { activate, remark, type Here } from "./deliver";
import type { ReadLock } from "./lock";
import { at, HELLO, joined, kick, reasonOf, v1, type Joined, type Relay } from "./relay-net";
import { drop, hasLeft, homeOf, JOINED, keyFor, learnRoutes, point, RELAYS, remember, secret } from "./membership";
import { startOver } from "./relay-messages";
import { addBySsh, fetchBySsh } from "./ssh";
import { baseOf, machineName, PIN, PROBE_MS } from "./relay-where";
import { usable } from "./relay-join";

export const RELAY_NAME = "ShipGang relay";
export const STATE_FILE = "/.shipgang-machines/relay.json";
const JOIN_FILE = "/.shipgang-machines/join";

// It holds the relay's cluster key: the SDK's read closes it to other users first. Read each minute while this machine is
// out, so only a file that is there costs a process.
async function joinText($: EngineInterface) {
  const home = await homeOf($);
  if (!home || !await $.fs.read(home + JOIN_FILE).catch(() => "")) return "";
  const a = await secret($, { op: "join", file: home + JOIN_FILE });
  if (a.error) throw new Error(a.error);
  return a.text ?? "";
}
/** `<address>:<port> <cluster key> <pin>`, the same on every machine. Never read in a turn that shows a contact's message. */
export async function joinFile($: EngineInterface) {
  const text = await joinText($);
  return text.trim() ? parseJoin(text) : undefined;
}
// Fields after the third are for later versions, as the SDK reads them.
function parseJoin(text: string) {
  const [address = "", key = "", pin = ""] = text.trim().split(/\s+/);
  return address && /^[\w-]{32,200}$/.test(key) && PIN.test(pin) ? { address, key, pin } : null;
}

/** The join file of a machine this one reaches by ssh, placed here; the person asks, as with a line. */
export async function joinBySsh($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, name: string) {
  const j = await joined($);
  if (j && !j.file) return "This machine joined the relay at " + at(j.base) + " with a code and keeps it. /shipgang leave first.";
  const home = await homeOf($);
  if (lock.locked || !home) return "Not now: try again once this turn ends.";
  const got = await fetchBySsh($, name, home + "/.shipgang-machines/", home + RELAYS, parseJoin);
  if ("no" in got) return "Not joined: " + got.no;
  // That key joins any machine: the person should know it is on this one now.
  return (await joinAgain($, here, lock, relay) ?? await fileTrouble($))
    + "\n~" + JOIN_FILE + " from " + name + " is on this machine now, readable only by you: it joins any machine it is copied to." + got.replaced;
}

/** From a machine with the join file, to others over ssh. */
export async function addBySshNames($: EngineInterface, lock: ReadLock, names: string[]) {
  if (lock.locked) return "Not now: try again once this turn ends.";
  const file = await joinFile($).catch(() => undefined);
  if (!file) return "This machine has no ~/.shipgang-machines/join to give: it is there while this machine hosts, unless its key is off.";
  // A host hands on only its own relay's file: one of another relay here is not its to give.
  const hosted = await hostedPin($);
  if (hosted && file.pin !== hosted) return "~/.shipgang-machines/join here is for the relay at " + file.address + ", not the one this machine hosts, so Add gives it to nobody. "
    + "node " + $.plugin.root + "/dist/relay.mjs key puts this one's there.";
  return addBySsh($, names, file);
}

/** The pin of the relay that answers on this machine from its folder now; undefined when none does. */
async function hostedPin($: EngineInterface) {
  const home = await homeOf($);
  const state = home ? await $.fs.read(home + STATE_FILE).then(t => JSON.parse(t) as { port?: unknown; pin?: unknown }, () => undefined) : undefined;
  if (!state || !Number.isInteger(state.port) || typeof state.pin !== "string" || !PIN.test(state.pin)) return undefined;
  const r = await v1($, { base: "https://127.0.0.1:" + state.port, pin: state.pin }, "", HELLO, PROBE_MS).catch(() => undefined);
  return r?.name === RELAY_NAME && r.pin === state.pin ? state.pin : undefined;
}

export async function fileTrouble($: EngineInterface) {
  const file = await joinFile($).catch((error: Error) => error);
  if (file instanceof Error) return file.message;
  if (file === undefined || file && await baseOf($, file.address)) return "";
  return "~/.shipgang-machines/join is not \"<address>:<port> <key> <pin>\" with a private or Tailscale address, so this machine does not join with it.";
}

// Persist the machine key first: concurrent terminal starts must pick one key.
export async function joinByFile($: EngineInterface, here: Here, lock: ReadLock) {
  if (lock.locked) return;
  const file = await joinFile($);
  if (!file) return;
  const held = await $.store.get(JOINED, { isVersioned: true });
  const j = await joined($);
  if (j && !j.file) return;
  const base = await baseOf($, file.address);
  if (!base || (j?.pin === file.pin && j.routes.includes(base))) return;
  // A key is kept per pinned relay; the name goes along, so a machine moved to a new relay keeps it.
  await keyFor($, base, file.pin);
  await remember($, { base, pin: file.pin, ...j?.machine && { machine: j.machine } });
  if (await point($, file.pin, true, held.version) && !j) await remark($, here);
}

/** Sent again after a lost answer, it is still one machine: the relay knows the key. */
export async function fileJoin($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, j: Joined) {
  const file = await joinFile($);
  if (!file) return void (relay.removed = true);
  // A stale join record must not leak the replacement file’s cluster key to the old relay.
  const base = await baseOf($, file.address);
  if (file.pin !== j.pin || !base || !j.routes.includes(base)) return joinByFile($, here, lock);
  // Another terminal may have left or moved meanwhile: its record wins.
  const now = await joined($);
  if (now?.key !== j.key || now.base !== j.base) return;
  // Keep the known name after relay data loss so two machines cannot swap names.
  const r = await v1($, j, "", { op: "join", cluster: file.key, key: j.key, machine: j.machine || await machineName($) });
  const machine = usable(r.member);
  if (machine) {
    await remember($, { ...j, machine });
    await learnRoutes($, j.pin, r.routes);
    await startOver($, relay);
    relay.removed = false;
    return;
  }
  relay.refused = reasonOf(r) === "denied";
  relay.removed = true;
}

export async function joinAgain($: EngineInterface, here: Here, lock: ReadLock, relay: Relay) {
  const file = await joinFile($);
  const was = await joined($);
  // The person asks: what a leave left goes, and so does a key the relay refused.
  if (file && await hasLeft($, file.pin)) await drop($, file.pin);
  if (was?.file && relay.refused) await drop($, was.pin);
  relay.refused = false;
  await joinByFile($, here, lock);
  const j = await joined($);
  if (j) await activate($, here);
  kick(relay);
  return j?.file ? "Joining the relay at " + at(j.base) + " with ~/.shipgang-machines/join. /shipgang machines shows it once the relay answers." : undefined;
}

/** The join file is for a relay this machine left, read with no shell: it stays out until the person joins. */
export async function leftFile($: EngineInterface) {
  const home = await homeOf($);
  const pin = home && /(\S+)\s*$/.exec(await $.fs.read(home + JOIN_FILE).catch(() => ""))?.[1];
  return !!pin && PIN.test(pin) && await hasLeft($, pin);
}

export async function openByFile($: EngineInterface, here: Here, lock: ReadLock) {
  await joinByFile($, here, lock).catch(() => undefined);
  if (await joined($).catch(() => undefined)) await activate($, here).catch(() => undefined);
}
