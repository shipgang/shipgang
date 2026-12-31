import type { EngineInterface, On } from "claude-code";
import type { ContactIn, ContactOut, ContactPerson, ContactSent, ContactState } from "../../types/index";
import { activate, deliver, remark, rest, type Here } from "./deliver";
import type { ReadLock } from "./lock";
import { ask, at, failure, JOINED, joined, kick, post, unsent, type Failure, type Joined, type Relay, type Reply } from "./relay-net";

import { PREFIX } from "./names";
import { NOT_SHARED } from "./share";
import { baseOf, find, JOIN_HOW, machineName, PIN, PROBE_MS, tailnetPin } from "./relay-where";

export { at, joined, kick, post, type Failure, type Joined, type Relay } from "./relay-net";
export { findRelays, privateIp, type Found } from "./relay-where";

// Asleep until this machine has joined a relay: then every terminal of it takes messages for its project from there.
export { PREFIX } from "./names";
// Not joined, or not woken yet: how often a terminal looks again.
const POLL_MS = 4000;
// Never more than one ask a second, whatever the relay does; a message not shown yet comes again after RETRY_MS.
const ASK_EVERY_MS = 1000;
const RETRY_MS = 4000;
const FAIL_MS = 3000;
// Doubled at each failure in a row: after a restart, thousands of terminals do not all come back within seconds.
const FAIL_MAX_MS = 60_000;
const STATE_FILE = "/.shipgang-machines/relay.json";
const JOIN_FILE = "/.shipgang-machines/join";
// Set by Leave, so the join file does not bring this machine back; a join clears it.
const LEFT = "relay-left";
export const REFUSED = "The relay refused the key in ~/.shipgang-machines/join. Copy its current file here, then /shipgang join.";
export const NO_CURL = "This machine has no curl, which ShipGang uses to reach the relay. Install curl, then open the terminal again.";
export const UNPINNED = "This machine's curl does not check the relay's key (it ignores --pinnedpubkey), so nothing is sent with it. Install a curl that supports --pinnedpubkey, then open the terminal again.";
/** Why nothing went out, for a failure other than "down". */
export const denied = (why: Failure, base: string) => why === "curl" ? NO_CURL : why === "unpinned" ? UNPINNED : OTHER(at(base));
export const OTHER = (at: string) => "Another machine answers at " + at + ", with a key that is not the relay's. Nothing was sent to it.";
const unreached = (why: Failure, j: Joined) => why === "down" ? "the relay at " + at(j.base) + " does not answer."
  : denied(why, j.base).replace(/^./, c => c.toLowerCase());
/** `seen`: when it last had a terminal open. */
export type Machine = { machine: string; terminals: number; seen?: number };
type Done = { ok: boolean; say: string };


const said = (r: Reply) => (r.body as { say?: string } | undefined)?.say;

function here4($: EngineInterface, here: Here, relay: Relay) {
  return { terminal: relay.terminal, session: here.id, project: here.project, name: here.projectName, typed: here.alive.typed, title: here.alive.title };
}

/** Resolves when `kick` is called: a new session id or title, or the terminal closing. */
const woken = (relay: Relay) => new Promise<undefined>(resolve => { relay.wake = () => resolve(undefined); });

/** How long to wait before the next ask. */
async function poll($: EngineInterface, here: Here, lock: ReadLock, relay: Relay): Promise<number> {
  if (!here.since || !here.shared) return POLL_MS;
  const j = await joined($);
  // Another terminal left the relay: without a connector here, this one sleeps again.
  if (!j) await rest($, here);
  if (!j || !here.id) return POLL_MS;
  const r = await Promise.race([ask($, j, here4($, here, relay), relay, () => here.shared), woken(relay)]).catch(async (error: unknown) => {
    // A relay with a new key: its new join file, copied here, moves the open terminals too.
    if (failure(error) === "other" && j.file && !lock.locked) await joinByFile($, here, lock);
    // Moved, here or by another terminal: the pause is for the relay that did not answer, not for the one it asks next.
    const now = await joined($);
    if (now && (now.base !== j.base || now.pin !== j.pin)) return undefined;
    throw error;
  });
  // Left unanswered: the relay ends that ask when this terminal asks again.
  if (!r) return 0;
  // A key the relay does not know yet, or no longer after it lost its data: the join file joins it, at every ask until
  // the relay is up.
  if (r.status === 401 && j.file && !relay.refused && !lock.locked) return await fileJoin($, here, lock, relay, j), FAIL_MS;
  if (r.status === 401) {
    relay.removed = true;
    // Only a join brings this key back, and a join wakes this terminal. With a file, the next ask may read it.
    return j.file && !relay.refused ? POLL_MS : FAIL_MAX_MS;
  }
  relay.removed = false;
  let shown = true;
  for (const m of (r.status === 200 ? r.body ?? [] : []) as ContactIn[]) {
    // The relay carries only its own machines' messages: one from elsewhere could name a connector's person as the sender.
    if (typeof m.from !== "string" || !m.from.startsWith(PREFIX)) continue;
    let status: string;
    // Claude Code skips this plugin's own hooks on its own $.contacts.deliver, so it calls deliver itself. A message is
    // this machine's alone: one not shown now comes again at the next ask.
    try { status = (await deliver($, here, lock, m)).status; } catch { shown = false; continue; }
    if (status === "delivered") await post($, j, j.key, "/ack", { id: m.id });
    else shown = false;
  }
  return shown ? 0 : RETRY_MS;
}

/** One ask at a time, asked again as soon as it is answered. After a failure, a few seconds with some jitter, so a
 * relay that restarts is not asked by every terminal at once. */
async function listen($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, run: { on: boolean }, each?: () => Promise<void>) {
  let fails = 0;
  while (run.on) {
    await each?.().catch(() => undefined);
    const asked = await $.clock.now();
    const pause = await poll($, here, lock, relay).then(p => (fails = 0, p), () => {
      const most = Math.min(FAIL_MAX_MS, FAIL_MS * 2 ** fails++);
      return ASK_EVERY_MS + Math.random() * (most - ASK_EVERY_MS);
    });
    const wait = Math.max(pause, ASK_EVERY_MS - ((await $.clock.now()) - asked));
    if (run.on) await Promise.race([$.clock.sleep(wait), woken(relay)]);
  }
}

/** The terminals the relay lists, or why it gave none: a list without them must not read as nobody being there. */
async function relayList($: EngineInterface, relay: Relay): Promise<ContactPerson[] | string> {
  const j = await joined($);
  if (!j) return [];
  let r: Reply;
  try { r = await post($, j, j.key, "/contacts", { terminal: relay.terminal }); } catch (error) { return unreached(failure(error), j); }
  if (r.status === 200) return r.body as ContactPerson[];
  return "the relay at " + at(j.base) + (r.status === 401 ? " does not know this machine." : " refused the list (" + r.status + ").");
}

async function relaySend($: EngineInterface, here: Here, relay: Relay, m: ContactOut): Promise<ContactSent> {
  const j = await joined($);
  if (!j) return { status: "signin", say: "This machine has not joined a relay: " + JOIN_HOW };
  let r: Reply;
  try { r = await post($, j, j.key, "/send", { ...m, ...here4($, here, relay) }); } catch (error) {
    const why = failure(error);
    if (why !== "down") return { status: "denied", say: denied(why, j.base) };
    return unsent(error) ? { status: "offline", say: "No relay answers at " + at(j.base) + ". Nothing was sent." }
      : { status: "unknown", say: "The relay did not confirm it." };
  }
  if (r.status >= 500) return { status: "unknown", say: "The relay did not confirm it." };
  if (r.status === 200) return { status: "sent" };
  if (r.status === 401) return { status: "signin", say: "The relay no longer knows this machine: " + JOIN_HOW };
  return { status: "denied", say: said(r) ?? "The relay refused it." };
}

async function relayStatus($: EngineInterface, id: string): Promise<ContactState | undefined> {
  const j = await joined($);
  if (!j) return undefined;
  const r = await post($, j, j.key, "/status", { id });
  return r.status === 200 ? r.body as ContactState : undefined;
}


export async function homeOf($: EngineInterface) {
  return (await $.env.get("HOME")) ?? (await $.env.get("USERPROFILE"));
}

async function joinText($: EngineInterface) {
  const home = await homeOf($);
  return home ? await $.fs.read(home + JOIN_FILE).catch(() => "") : "";
}
/** `<address>:<port> <cluster key> <pin>`, the same on every machine. Never read in a turn that shows a contact's message. */
async function joinFile($: EngineInterface) {
  const text = await joinText($);
  if (!text.trim()) return undefined;
  const m = /^(\S+)\s+([\w-]{32,200})\s+(\S+)\s*$/.exec(text);
  return m && PIN.test(m[3]!) ? { address: m[1]!, key: m[2]!, pin: m[3]! } : null;
}

/** For a file made by hand: said instead of joining with it in silence. */
async function fileTrouble($: EngineInterface) {
  const file = await joinFile($);
  if (file === undefined || file && await baseOf($, file.address)) return "";
  return "~/.shipgang-machines/join is not \"<address>:<port> <key> <pin>\" with a private or Tailscale address, so this machine does not join with it.";
}

/** With a join file and no join by hand: this machine's own key, stored first. One of the terminals that open at once wins. */
async function joinByFile($: EngineInterface, here: Here, lock: ReadLock) {
  if (lock.locked || await $.store.get(LEFT)) return;
  const file = await joinFile($);
  if (!file) return;
  const held = await $.store.get(JOINED, { isVersioned: true });
  const v = held.value as Joined | undefined;
  const j = v?.key && v.pin ? v : undefined;
  if (j && !j.file) return;
  const base = await baseOf($, file.address);
  if (!base || (j?.base === base && j.pin === file.pin)) return;
  // A new file moves this machine to its address and its relay's key; the relay there joins it if it does not know it.
  // Its own key stays only with the same relay: one with another key is another relay, and the old one has seen this key.
  const key = j?.pin === file.pin ? j.key : Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
  const set = await $.store.set(JOINED, { base, key, machine: j?.machine ?? "", pin: file.pin, file: true }, { ifVersion: held.version });
  if (set.isSet && !j) await remark($, here);
}

/** Sent again after a lost answer, it is still one machine: the relay knows the key. */
async function fileJoin($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, j: Joined) {
  const file = await joinFile($);
  if (!file) return void (relay.removed = true);
  // The key in a file goes only to the relay that file names. The record may still be an older relay's, which need
  // only answer 401 to be sent it: move first, and send that one nothing.
  if (file.pin !== j.pin || await baseOf($, file.address) !== j.base) return joinByFile($, here, lock);
  // Another terminal may have left or moved meanwhile: its record wins.
  const held = await $.store.get(JOINED, { isVersioned: true });
  const now = held.value as Joined | undefined;
  if (now?.key !== j.key || now.base !== j.base) return;
  // The name it has keeps it, after the relay lost its data or moved: else two machines could swap names.
  const r = await post($, j, "", "/join", { cluster: file.key, key: j.key, machine: j.machine || await machineName($) });
  const machine = (r.body as { machine?: string } | undefined)?.machine;
  if (r.status === 200 && machine) {
    await $.store.set(JOINED, { ...j, machine }, { ifVersion: held.version });
    relay.removed = false;
    return;
  }
  relay.refused = r.status === 403;
  relay.removed = true;
}




/** This machine's relay is the one running here: its state file knows this machine's key, and its port answers. */
export async function relayHere($: EngineInterface, j: Joined) {
  const home = await homeOf($);
  if (!home) return false;
  const state = JSON.parse(await $.fs.read(home + STATE_FILE)) as { port?: unknown; machines?: Record<string, { hash?: string }> };
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(j.key)));
  const hash = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
  if (!Object.values(state.machines ?? {}).some(m => m.hash === hash) || !Number.isInteger(state.port)) return false;
  const r = await post($, { base: "https://127.0.0.1:" + state.port, pin: j.pin }, "", "/hello", {}, PROBE_MS).catch(() => undefined);
  return (r?.body as { relay?: string } | undefined)?.relay === "shipgang-contacts";
}

/** "removed": the relay no longer knows this machine's key. The name the relay knows it by is kept here. */
export async function machinesOf($: EngineInterface, j: Joined): Promise<Machine[] | "removed" | Failure> {
  let r: Reply;
  try { r = await post($, j, j.key, "/machines", {}); } catch (error) { return failure(error); }
  // Not joined yet with the join file: the next ask joins it.
  if (r.status === 401) return j.machine ? "removed" : "down";
  const got = r.status === 200 ? r.body as { me?: string; machines?: Machine[] } : undefined;
  if (!got?.me || !Array.isArray(got.machines)) return "down";
  if (got.me !== j.machine) {
    // Another terminal may have left or moved meanwhile: its record wins.
    const held = await $.store.get(JOINED, { isVersioned: true });
    const now = held.value as Joined | undefined;
    if (now?.key === j.key && now.base === j.base) await $.store.set(JOINED, { ...now, machine: got.me }, { ifVersion: held.version });
  }
  return got.machines;
}



/** `given`: the pin from the line the relay printed. Without one, only a relay on this tailnet is asked for its own. */
export async function joinRelay($: EngineInterface, here: Here, relay: Relay, address: string, code: string, given?: string, name?: string): Promise<Done> {
  const no = (say: string) => ({ ok: false, say });
  const base = await baseOf($, address);
  if (!base) return no("Not an address on this LAN or tailnet: " + address + ". A relay is only reached at a private address (10.x, 172.16-31.x, 192.168.x, 100.64-127.x, fd..) or a Tailscale machine's name.");
  if (given !== undefined && !PIN.test(given)) return no("That is not the relay's pin. Copy the whole line the relay shows: " + JOIN_HOW + ".");
  const pin = given ?? await tailnetPin($, base);
  if (!pin) return no("Copy the whole line the relay shows: " + JOIN_HOW + ". Without the pin at its end this machine cannot tell the relay from another machine at that address.");
  let r: Reply;
  // Its own key goes along to the relay it has it from, and to no other: that relay then knows the machine and leaves
  // it its name.
  const was = await joined($).catch(() => undefined);
  try { r = await post($, { base, pin }, was?.pin === pin ? was.key : "", "/join", { code, machine: name || await machineName($) }); } catch (error) {
    const why = failure(error);
    return no(why !== "down" ? denied(why, base) : "No relay answers at " + at(base) + ". Is it running, and is this machine on that network?");
  }
  const got = r.body as { machine?: string; key?: string; say?: string } | undefined;
  if (r.status === 200 && got?.key && !/^[\w-]{16,200}$/.test(got.key)) return no("Not joined: the relay answered with a key this machine cannot use.");
  if (r.status !== 200 || !got?.key || !got.machine) return no("Not joined: " + (said(r) ?? "the relay refused it (" + r.status + ")."));
  await $.store.set(JOINED, { base, key: got.key, machine: got.machine, pin });
  await $.store.delete(LEFT);
  await remark($, here);
  await activate($, here);
  relay.removed = false;
  kick(relay);
  return { ok: true, say: "Joined the relay at " + at(base) + " as \"" + got.machine + "\". Its key is saved on this machine.\n" + (got.say ? got.say + "\n" : "")
    + "Every Claude Code terminal here can now message the terminals of the other joined machines, and they can message these. "
    + "A message to a terminal is only read: the turn that shows it can search and read that project, and answer once." };
}

/** On a refusal `say` is the relay's own reason, such as a name that is taken. */
export async function renameMachine($: EngineInterface, name: string): Promise<Done> {
  const held = await $.store.get(JOINED, { isVersioned: true });
  const j = held.value as Joined | undefined;
  if (!j?.key || !j.pin) return { ok: false, say: "This machine has not joined a relay." };
  let r: Reply;
  try { r = await post($, j, j.key, "/rename", { name }); } catch (error) { return { ok: false, say: unreached(failure(error), j) }; }
  const machine = (r.body as { machine?: string } | undefined)?.machine;
  if (r.status !== 200 || !machine) return { ok: false, say: said(r) ?? "The relay refused it (" + r.status + ")." };
  // A terminal that left or moved meanwhile wins.
  await $.store.set(JOINED, { ...j, machine }, { ifVersion: held.version });
  return { ok: true, say: "This machine is now \"" + machine + "\" on the relay. Messages to its old name still arrive." };
}

export const UNCONFIRMED = "The relay did not confirm it and may still list this machine.";

export async function leaveRelay($: EngineInterface, here: Here) {
  const j = await joined($);
  if (!j) return "This machine has not joined a relay.";
  // Gone here first: a terminal that polls in between gets no record to join back with.
  await $.store.set(LEFT, true);
  await $.store.delete(JOINED);
  await rest($, here);
  const r = await post($, j, j.key, "/forget", {}).catch(() => undefined);
  // 401: the relay does not know this machine any more, which is what leaving asks for.
  return "Left the relay at " + at(j.base) + ". Its key is deleted here." + (r?.status === 200 || r?.status === 401 ? "" : " " + UNCONFIRMED);
}

/** After a Leave, or after the relay turned this machine down: back with the join file, with a key of its own again. */
async function joinAgain($: EngineInterface, here: Here, lock: ReadLock, relay: Relay) {
  await $.store.delete(LEFT);
  if ((await joined($))?.file && relay.refused) await $.store.delete(JOINED);
  relay.refused = false;
  await joinByFile($, here, lock);
  const j = await joined($);
  if (j) await activate($, here);
  kick(relay);
  return j?.file ? "Joining the relay at " + at(j.base) + " with ~/.shipgang-machines/join. /shipgang machines shows it once the relay answers." : undefined;
}

/** The words after /shipgang that are about machines: join, leave, and none for what the relay reaches now. */
export async function command($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, args: string) {
  const [verb = "", ...rest] = args.trim().split(/\s+/).filter(Boolean);
  if (verb === "join" && !rest.length) {
    const trouble = lock.locked ? "" : await fileTrouble($);
    const again = !trouble && !lock.locked && await joinFile($) ? await joinAgain($, here, lock, relay) : undefined;
    return again ?? (trouble ? trouble + "\n" : "") + await find($);
  }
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
    if (!j) return "Not joined to a relay. " + JOIN_HOW + ", or /shipgang join to look on Tailscale.";
    if (!j.machine && relay.refused) return REFUSED;
    if (!j.machine) return "Joining the relay at " + at(j.base) + " with the join file; it shows here once the relay answers.";
    if (relay.removed) return "The relay at " + at(j.base) + " no longer knows \"" + j.machine + "\". " + JOIN_HOW;
    if (!here.shared) return "Joined as \"" + j.machine + "\" at " + at(j.base) + ". " + NOT_SHARED;
    const people = await relayList($, relay);
    if (typeof people === "string") return "Joined as \"" + j.machine + "\", but " + people;
    return "Joined as \"" + j.machine + "\" at " + at(j.base) + ".\n"
      + (people.length ? people.map(p => "  " + p.name.padEnd(40) + "  " + p.id + (p.note ? "  (" + p.note + ")" : "")).join("\n") : "  No other terminal is open.");
  }
  return "Usage: /shipgang machines · /shipgang join [<address> <code> <pin> [name]] · /shipgang leave";
}

export function relayHooks(on: On, here: Here, lock: ReadLock, relay: Relay) {
  on("contacts.list", async ($, e, next) => {
    const under = await next(e);
    if (under.deny !== undefined) return under;
    const mine = here.shared ? await relayList($, relay) : [];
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

/** Each terminal asks the relay for its project's messages; asleep until this machine has joined. `each` runs before
 * every ask. */
export async function startRelay($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, each?: () => Promise<void>) {
  await joinByFile($, here, lock).catch(() => undefined);
  if (await joined($).catch(() => undefined)) await activate($, here).catch(() => undefined);
  relay.stop?.();
  const run = { on: true };
  relay.stop = () => { run.on = false; kick(relay); };
  void listen($, here, lock, relay, run, each).catch(() => undefined);
}

/** A /clear or a resume keeps this terminal open. */
export async function endRelay($: EngineInterface, relay: Relay, reason: string) {
  if (reason === "clear" || reason === "resume") return;
  relay.stop?.();
  relay.stop = undefined;
  // Another open session of this machine starts it again.
  relay.child?.stop();
  const j = await joined($).catch(() => undefined);
  // Also ends the ask the relay holds, so no curl outlives the terminal.
  if (j) await post($, j, j.key, "/leave", { terminal: relay.terminal }, 2000).catch(() => undefined);
}
