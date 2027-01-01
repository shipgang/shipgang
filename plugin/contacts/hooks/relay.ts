import type { EngineInterface, On } from "claude-code";
import { activate, remark, rest, type Here } from "./deliver";
import type { ReadLock } from "./lock";
import { asked, at, denied, failure, HELLO, joined, kick, reasonOf, said, v1, type Answer, type Failure, type Joined, type Relay } from "./relay-net";
import { drop, forget, hasLeft, homeOf, JOINED, keyFor, point, RELAYS, remember, renewKey, secret, trouble } from "./membership";
import { atRelay, poll, POLL_MS, relayList, relaySend, relayStatus, shownAt, startOver, woken } from "./relay-messages";
import { nameOf, PREFIX } from "./names";
import { NOT_SHARED } from "./share";
import { addBySsh, fetchBySsh } from "./ssh";
import { baseOf, find, JOIN_HOW, machineName, PIN, PROBE_MS, tailnetPin } from "./relay-where";

export { at, denied, joined, kick, NO_CURL, OTHER, post, UNPINNED, type Failure, type Joined, type Relay } from "./relay-net";
export { findRelays, privateIp, type Found } from "./relay-where";

export { PREFIX } from "./names";
export { homeOf } from "./membership";
const ASK_EVERY_MS = 1000;
const FAIL_MS = 3000;
// Claude Code gives the hooks of a closing session one shared deadline.
const CLOSE_MS = 2000;
export const RELAY_NAME = "ShipGang relay";
// Back off to avoid a reconnect surge after a relay restart.
const FAIL_MAX_MS = 60_000;
// Nothing tells a terminal that is not joined that a join file came: it looks this often. After a leave it stays out.
const FILE_EVERY_MS = 60_000;
const STATE_FILE = "/.shipgang-machines/relay.json";
const JOIN_FILE = "/.shipgang-machines/join";
const JOINED_MS = 5000;
export const REFUSED = "The relay refused the key in ~/.shipgang-machines/join. Copy its current file here, then /shipgang join.";
const unreached = (why: Failure, j: Joined) => why === "down" ? "the relay at " + at(j.base) + " does not answer."
  : denied(why, j.base).replace(/^./, c => c.toLowerCase());
export type Machine = { machine: string; terminals: number; seen?: number };
type Done = { ok: boolean; say: string };


async function listen($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, run: { on: boolean }, each?: () => Promise<void>) {
  let fails = 0;
  // A random point of its minute, so sessions that start together do not all look in the same second.
  let filed = await $.clock.now() - Math.random() * FILE_EVERY_MS;
  while (run.on) {
    await each?.().catch(() => undefined);
    const asked = await $.clock.now();
    if (asked - filed >= FILE_EVERY_MS) {
      filed = asked;
      if (!await joined($).catch(() => undefined) && !await leftFile($).catch(() => false)) await openByFile($, here, lock);
    }
    const joins = { byFile: () => joinByFile($, here, lock), denied: (j: Joined) => deniedAt($, here, lock, relay, j) };
    const pause = await poll($, here, lock, relay, joins).then(p => (fails = 0, p), () => {
      // A lost answer is asked for again at once, not after a whole hold.
      relay.waits = true;
      const most = Math.min(FAIL_MAX_MS, FAIL_MS * 2 ** fails++);
      return ASK_EVERY_MS + Math.random() * (most - ASK_EVERY_MS);
    });
    const wait = Math.max(pause, ASK_EVERY_MS - ((await $.clock.now()) - asked));
    if (run.on) await Promise.race([$.clock.sleep(wait), woken(relay)]);
  }
}

/** The relay does not know this key: a file join tries once more, else this machine is out. */
async function deniedAt($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, j: Joined) {
  if (j.file && !relay.refused && !lock.locked) return await fileJoin($, here, lock, relay, j), FAIL_MS;
  // An idle session would hear of it only on the Machines page.
  if (!relay.removed) $.ui.toast("This machine was removed from the relay · /shipgang");
  relay.removed = true;
  return j.file && !relay.refused ? POLL_MS : FAIL_MAX_MS;
}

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
async function joinFile($: EngineInterface) {
  const text = await joinText($);
  return text.trim() ? parseJoin(text) : undefined;
}
// Fields after the third are for later versions, as the SDK reads them.
function parseJoin(text: string) {
  const [address = "", key = "", pin = ""] = text.trim().split(/\s+/);
  return address && /^[\w-]{32,200}$/.test(key) && PIN.test(pin) ? { address, key, pin } : null;
}

/** The join file of a machine this one reaches by ssh, placed here; the person asks, as with a line. */
async function joinBySsh($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, name: string) {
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

async function fileTrouble($: EngineInterface) {
  const file = await joinFile($).catch((error: Error) => error);
  if (file instanceof Error) return file.message;
  if (file === undefined || file && await baseOf($, file.address)) return "";
  return "~/.shipgang-machines/join is not \"<address>:<port> <key> <pin>\" with a private or Tailscale address, so this machine does not join with it.";
}

// Persist the machine key first: concurrent terminal starts must pick one key.
async function joinByFile($: EngineInterface, here: Here, lock: ReadLock) {
  if (lock.locked) return;
  const file = await joinFile($);
  if (!file) return;
  const held = await $.store.get(JOINED, { isVersioned: true });
  const j = await joined($);
  if (j && !j.file) return;
  const base = await baseOf($, file.address);
  if (!base || (j?.base === base && j.pin === file.pin)) return;
  // A key is kept per pinned relay; the name goes along, so a machine moved to a new relay keeps it.
  await keyFor($, base, file.pin);
  await remember($, { base, pin: file.pin, ...j?.machine && { machine: j.machine } });
  if (await point($, file.pin, true, held.version) && !j) await remark($, here);
}

/** Sent again after a lost answer, it is still one machine: the relay knows the key. */
async function fileJoin($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, j: Joined) {
  const file = await joinFile($);
  if (!file) return void (relay.removed = true);
  // A stale join record must not leak the replacement file’s cluster key to the old relay.
  if (file.pin !== j.pin || await baseOf($, file.address) !== j.base) return joinByFile($, here, lock);
  // Another terminal may have left or moved meanwhile: its record wins.
  const now = await joined($);
  if (now?.key !== j.key || now.base !== j.base) return;
  // Keep the known name after relay data loss so two machines cannot swap names.
  const r = await v1($, j, "", { op: "join", cluster: file.key, key: j.key, machine: j.machine || await machineName($) });
  const machine = usable(r.member);
  if (machine) {
    await remember($, { ...j, machine });
    await startOver($, relay);
    relay.removed = false;
    return;
  }
  relay.refused = reasonOf(r) === "denied";
  relay.removed = true;
}




export async function relayHere($: EngineInterface, j: Joined) {
  const home = await homeOf($);
  if (!home) return false;
  const state = JSON.parse(await $.fs.read(home + STATE_FILE)) as { port?: unknown; machines?: Record<string, { hash?: string }> };
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(j.key)));
  const hash = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
  if (!Object.values(state.machines ?? {}).some(m => m.hash === hash) || !Number.isInteger(state.port)) return false;
  const r = await v1($, { base: "https://127.0.0.1:" + state.port, pin: j.pin }, "", HELLO, PROBE_MS).catch(() => undefined);
  return r?.name === RELAY_NAME && r.pin === j.pin;
}

export async function machinesOf($: EngineInterface, j: Joined): Promise<Machine[] | "removed" | Failure> {
  let got: Answer & { me?: unknown; machines?: unknown };
  try { got = await v1($, j, j.key, { op: "x-machines", name: "machines page" }); } catch (error) { return failure(error); }
  if (reasonOf(got) === "denied") return j.machine ? "removed" : "down";
  if (typeof got.me !== "string" || !Array.isArray(got.machines)) return "down";
  if (got.me !== j.machine) {
    // Do not overwrite a concurrent leave or move.
    const now = await joined($);
    if (now?.key === j.key && now.base === j.base) await remember($, { ...now, machine: got.me });
  }
  return got.machines as Machine[];
}



// A name is shown in lines and pages; one that could reorder or break them is not this machine's.
const usable = (name: unknown) => typeof name === "string" && name.length > 0 && name.length <= 80 && !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(name) ? name : undefined;

// Only a peer on this tailnet can supply a missing pin.
export async function joinRelay($: EngineInterface, here: Here, relay: Relay, address: string, code: string, given?: string, name?: string): Promise<Done> {
  const no = (say: string) => ({ ok: false, say });
  const base = await baseOf($, address);
  if (!base) return no("Not an address on this LAN or tailnet: " + address + ". A relay is only reached at a private address (10.x, 172.16-31.x, 192.168.x, 100.64-127.x, fd..) or a Tailscale machine's name.");
  if (given !== undefined && !PIN.test(given)) return no("That is not the relay's pin. Copy the whole line the relay shows: " + JOIN_HOW + ".");
  const pin = given ?? await tailnetPin($, base);
  if (!pin) return no("Copy the whole line the relay shows: " + JOIN_HOW + ". Without the pin at its end this machine cannot tell the relay from another machine at that address.");
  let r: Answer;
  // The key is this machine's own; the same key again is the same member, so a join whose answer was lost can be repeated.
  let key: { key: string; kept: boolean };
  try { key = await keyFor($, base, pin, true); } catch (error) { return no((error as Error).message); }
  const join = async (k: string) => v1($, { base, pin }, "", { op: "join", code, key: k, machine: name || await machineName($) });
  try {
    r = await join(key.key);
    // A removed key stays refused; the relay checks it before the code, so the code still works with a new one.
    if (reasonOf(r) === "denied" && key.kept && /removed/i.test(said(r) ?? "")) r = await join(await renewKey($, base, pin));
  } catch (error) {
    const why = failure(error);
    return no(why !== "down" ? denied(why, base) : "No relay answers at " + at(base) + ". Is it running, and is this machine on that network?");
  }
  const machine = usable(r.member);
  if (typeof r.member === "string" && !machine) return no("Not joined: the relay answered with a name this machine cannot use.");
  if (!machine) return no("Not joined: " + (said(r) ?? "the relay refused it."));
  await remember($, { base, pin, machine });
  await point($, pin, false);
  await remark($, here);
  await activate($, here);
  relay.removed = false;
  // "Can now message" holds once the first receive under this membership answered.
  await startOver($, relay);
  kick(relay);
  if (here.shared) await atRelay($, relay, JOINED_MS);
  return { ok: true, say: "Joined the relay at " + at(base) + " as \"" + machine + "\". Its key is saved on this machine.\n"
    + "Every Claude Code terminal here can now message the terminals of the other joined machines, and they can message these. "
    + "A message to a terminal is only read: the turn that shows it can search and read that project, and answer once." };
}

export async function renameMachine($: EngineInterface, name: string): Promise<Done> {
  const j = await joined($);
  if (!j) return { ok: false, say: "This machine has not joined a relay." };
  let r: Answer;
  try { r = await v1($, j, j.key, { op: "x-rename", name: "machines page", machine: name }); } catch (error) { return { ok: false, say: unreached(failure(error), j) }; }
  const machine = usable(r.machine);
  if (!machine) return { ok: false, say: said(r) ?? "The relay refused it." };
  await remember($, { ...j, machine });
  return { ok: true, say: "This machine is now \"" + machine + "\" on the relay. What is already addressed to it still arrives." };
}

export const UNCONFIRMED = "The relay did not confirm it and may still list this machine.";

export async function leaveRelay($: EngineInterface, here: Here) {
  const j = await joined($);
  const bad = j ? undefined : await trouble($);
  if (bad) {
    await forget($, { pin: bad.pin });
    await rest($, here);
    return "Left the relay here. " + bad.say + " So the relay was not told, and may still list this machine.";
  }
  if (!j) return "This machine has not joined a relay.";
  // Gone here first: a terminal that polls in between gets no record to join back with.
  await forget($, j);
  await rest($, here);
  const r = await v1($, j, j.key, { op: "leave", name: nameOf(here) }).catch(() => undefined);
  return "Left the relay at " + at(j.base) + ". Its key is deleted here." + (r && (!r.error || reasonOf(r) === "denied") ? "" : " " + UNCONFIRMED);
}

async function joinAgain($: EngineInterface, here: Here, lock: ReadLock, relay: Relay) {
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

export async function command($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, args: string) {
  const [verb = "", ...rest] = args.trim().split(/\s+/).filter(Boolean);
  if (verb === "join" && !rest.length) {
    const trouble = lock.locked ? "" : await fileTrouble($);
    const again = !trouble && !lock.locked && await joinFile($) ? await joinAgain($, here, lock, relay) : undefined;
    return again ?? (trouble ? trouble + "\n" : "") + await find($);
  }
  if (verb === "join" && rest.length === 1) return joinBySsh($, here, lock, relay, rest[0]!);
  if (verb === "add" && rest.length) return addBySshNames($, lock, rest);
  if (verb === "join" && rest.length >= 2 && rest.length <= 4) {
    // The pin is the third word when the line came from the relay; a name of a machine never ends in "=".
    const pin = rest[2] !== undefined && rest[2].endsWith("=") ? rest[2] : undefined;
    const name = pin === undefined ? rest[2] : rest[3];
    if (pin === undefined && rest.length === 4) return "Usage: " + JOIN_HOW + " [name]";
    return (await joinRelay($, here, relay, rest[0]!, rest[1]!, pin, name)).say;
  }
  if (verb === "leave" && !rest.length) return leaveRelay($, here);
  if (verb === "") {
    const j = await joined($);
    const bad = j ? undefined : await trouble($);
    if (bad) return bad.say + " /shipgang leave forgets it here.";
    if (!j) return "Not joined to a relay. " + JOIN_HOW + ", or /shipgang join to look on Tailscale.";
    if (!j.machine && relay.refused) return REFUSED;
    if (!j.machine) return "Joining the relay at " + at(j.base) + " with the join file; it shows here once the relay answers.";
    if (relay.removed) return "The relay at " + at(j.base) + " no longer knows \"" + j.machine + "\". " + JOIN_HOW;
    if (!here.shared) return "Joined as \"" + j.machine + "\" at " + at(j.base) + ". " + NOT_SHARED;
    if (relay.busy) return "Joined as \"" + j.machine + "\" at " + at(j.base) + ". This terminal gets no messages: the relay is busy: " + relay.busy;
    const people = await relayList($, here, relay);
    if (typeof people === "string") return "Joined as \"" + j.machine + "\", but " + people;
    return "Joined as \"" + j.machine + "\" at " + at(j.base) + ".\n"
      + (people.length ? people.map(p => "  " + p.name.padEnd(40) + "  " + p.id + (p.note ? "  (" + p.note + ")" : "")).join("\n") : "  No other terminal is open.");
  }
  return "Usage: /shipgang machines · /shipgang join [<address> <code> <pin> [name] | <ssh name>] · /shipgang add <ssh name>… · /shipgang leave";
}

export function relayHooks(on: On, here: Here, lock: ReadLock, relay: Relay) {
  on("contacts.list", async ($, e, next) => {
    const under = await next(e);
    if (under.deny !== undefined) return under;
    const mine = here.shared ? await relayList($, here, relay) : [];
    relay.unlisted = typeof mine === "string" ? mine : undefined;
    return { value: typeof mine === "string" ? under.value : [...under.value, ...mine] };
  });
  on("contacts.send", async ($, e, next) => e.to.startsWith(PREFIX) ? { value: here.shared ? await relaySend($, here, relay, e) : { status: "denied", say: NOT_SHARED } } : next(e))
    .catch(() => ({ value: { status: "unknown", say: "The relay did not confirm it." } }));
  on("contacts.status", async ($, e, next) => {
    const mine = here.shared ? await relayStatus($, e.id).catch(() => undefined) : undefined;
    return mine && mine.state !== "unknown" ? { value: mine } : next(e);
  });
}

/** The join file is for a relay this machine left, read with no shell: it stays out until the person joins. */
async function leftFile($: EngineInterface) {
  const home = await homeOf($);
  const pin = home && /(\S+)\s*$/.exec(await $.fs.read(home + JOIN_FILE).catch(() => ""))?.[1];
  return !!pin && PIN.test(pin) && await hasLeft($, pin);
}

async function openByFile($: EngineInterface, here: Here, lock: ReadLock) {
  await joinByFile($, here, lock).catch(() => undefined);
  if (await joined($).catch(() => undefined)) await activate($, here).catch(() => undefined);
}

export async function startRelay($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, each?: () => Promise<void>) {
  await openByFile($, here, lock);
  here.onShown = id => void joined($).then(j => shownAt($, relay, j, id)).catch(() => undefined);
  relay.stop?.();
  const run = { on: true };
  relay.stop = () => { run.on = false; kick(relay); };
  void listen($, here, lock, relay, run, each).catch(() => undefined);
}

// A clear or resume does not end the terminal’s long poll.
export async function endRelay($: EngineInterface, relay: Relay, reason: string) {
  if (reason === "clear" || reason === "resume") return;
  relay.stop?.();
  relay.stop = undefined;
  relay.child?.stop();
  const j = await joined($).catch(() => undefined);
  if (!j) return;
  // Claimed, but its turn never started, as one queued behind the person's own prompt: nothing was shown.
  const unshown = [...relay.held.values()].filter(h => !h.shown);
  const each = CLOSE_MS / 2;
  await Promise.all([asked($, relay, each), ...unshown.map(h => v1($, j, j.key, { op: "release", name: "session", claim: h.claim }, each).catch(() => undefined))]);
  await v1($, j, j.key, { op: "close", name: "session", instance: relay.terminal }, each).catch(() => undefined);
}
