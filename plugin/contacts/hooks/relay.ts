import type { EngineInterface, On } from "claude-code";
import { rest, type Here } from "./deliver";
import type { ReadLock } from "./lock";
import { asked, at, denied, failure, joined, kick, reasonOf, said, v1, type Answer, type Asked, type Failure, type Joined, type Relay } from "./relay-net";
import { forget, forgetKey, forgetRemoved, markRemoved, noteOf, openAsk, remember, setAsk, setNote, trouble } from "./membership";
import { poll, POLL_MS, relayList, relaySend, relayStatus, shownAt, woken } from "./relay-messages";
import { nameOf, PREFIX } from "./names";
import { NOT_SHARED } from "./share";
import { find, giveName, JOIN_HOW } from "./relay-where";
import { askingHere, endGroup, hosting, hostNoMore } from "./relay-host";
import { GROUP_ENDED, joinInvite, joinLine, KNOCK_EVERY_MS, knockAgain, usable, type Done } from "./relay-join";
import { addBySshNames, fileJoin, fileTrouble, joinAgain, joinBySsh, joinFile, joinByFile, leftFile, openByFile } from "./relay-file";
import { INVITE_PREFIX } from "./invite";

export { joinInvite, joinLine, knockRelay } from "./relay-join";
export { addBySshNames, RELAY_NAME } from "./relay-file";

export { at, denied, joined, kick, NO_CURL, OTHER, post, UNPINNED, type Failure, type Joined, type Relay } from "./relay-net";
export { findRelays, privateIp, type Found } from "./relay-where";

export { PREFIX } from "./names";
export { homeOf } from "./membership";
const ASK_EVERY_MS = 1000;
const FAIL_MS = 3000;
// Claude Code gives the hooks of a closing session one shared deadline.
const CLOSE_MS = 2000;
// Back off to avoid a reconnect surge after a relay restart.
const FAIL_MAX_MS = 60_000;
// Nothing tells a terminal that is not joined that a join file came: it looks this often. After a leave it stays out.
const FILE_EVERY_MS = 60_000;
// The relay's words for a key it removed; an older relay says only that it does not know the key.
const REMOVED = /^This machine was removed from the relay\b/;
export const REFUSED = "The relay refused the key in ~/.shipgang-machines/join. Copy its current file here, then /shipgang join.";
const unreached = (why: Failure, j: Joined) => why === "down" ? "the relay at " + at(j.base) + " does not answer."
  : denied(why, j.base).replace(/^./, c => c.toLowerCase());
/** route: how the relay last saw that machine come, when it says. */
export type Machine = { machine: string; terminals: number; seen?: number; route?: "lan" | "tailscale" };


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
    if (!lock.locked) await knockAgain($, here, relay).catch(() => undefined);
    const joins = { byFile: () => joinByFile($, here, lock), denied: (j: Joined, why?: string) => deniedAt($, here, lock, relay, j, why) };
    const pause = await poll($, here, lock, relay, joins).then(p => (fails = 0, p), () => {
      // A lost answer is asked for again at once, not after a whole hold.
      relay.waits = true;
      const most = Math.min(FAIL_MAX_MS, FAIL_MS * 2 ** fails++);
      return ASK_EVERY_MS + Math.random() * (most - ASK_EVERY_MS);
    });
    const wait = Math.max(pause, ASK_EVERY_MS - ((await $.clock.now()) - asked));
    // A removed machine backs off for a minute; one waiting for Accept still asks on time.
    const due = relay.knocking ? Math.min(wait, KNOCK_EVERY_MS) : wait;
    if (run.on) await Promise.race([$.clock.sleep(due), woken(relay)]);
  }
}

/** The relay does not know this key: a file join tries once more, else this machine is out. */
async function deniedAt($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, j: Joined, why?: string) {
  if (j.file && !relay.refused && !lock.locked) {
    await fileJoin($, here, lock, relay, j);
    if (relay.removed) await markRemoved($, j);
    return FAIL_MS;
  }
  await removedHere($, j, why);
  // An idle session would hear of it only on the Machines page.
  if (!relay.removed) $.ui.toast((GROUP_ENDED.test(why ?? "") ? "The relay's machine ended the group" : "This machine was removed from the relay") + " · /shipgang");
  relay.removed = true;
  return j.file && !relay.refused ? POLL_MS : FAIL_MAX_MS;
}

/** A file join keeps its mark, as the file may let it in again; so does a key the relay only does not know, as after it lost its data.
 * Any other is forgotten, so this machine is alone and says who removed it or ended the group. */
async function removedHere($: EngineInterface, j: Joined, why?: string) {
  if (j.file || !j.machine || !REMOVED.test(why ?? "")) return markRemoved($, j);
  const p = await forgetRemoved($, j);
  if (p) await setNote($, { what: GROUP_ENDED.test(why ?? "") ? "ended" : "removed", relay: at(j.base), ...p.host && { host: p.host } });
}

export async function machinesOf($: EngineInterface, j: Joined): Promise<Machine[] | "removed" | Failure> {
  let got: Answer & { me?: unknown; machines?: unknown };
  try { got = await v1($, j, j.key, { op: "x-machines", name: "machines page" }); } catch (error) { return failure(error); }
  if (reasonOf(got) === "denied") {
    if (!j.machine) return "down";
    await removedHere($, j, said(got));
    return "removed";
  }
  if (typeof got.me !== "string" || !Array.isArray(got.machines)) return "down";
  if (got.me !== j.machine) {
    // Do not overwrite a concurrent leave or move.
    const now = await joined($);
    if (now?.key === j.key && now.base === j.base) await remember($, { ...now, machine: got.me });
  }
  return (got.machines as Machine[]).map(({ route, ...m }) => ({ ...m, ...(route === "lan" || route === "tailscale") && { route } }));
}
export async function renameMachine($: EngineInterface, name: string): Promise<Done> {
  const j = await joined($);
  if (!j) {
    const given = await giveName($, name);
    return given ? { ok: true, say: "This machine is now \"" + given + "\"." } : { ok: false, say: "Not renamed: ~/.shipgang-machines could not be written." };
  }
  let r: Answer;
  try { r = await v1($, j, j.key, { op: "x-rename", name: "machines page", machine: name }); } catch (error) { return { ok: false, say: unreached(failure(error), j) }; }
  const machine = usable(r.machine);
  if (!machine) return { ok: false, say: said(r) ?? "The relay refused it." };
  await remember($, { ...j, machine });
  await giveName($, machine);
  return { ok: true, say: "This machine is now \"" + machine + "\" on the relay. What is already addressed to it still arrives." };
}

export const UNCONFIRMED = "The relay did not confirm it and may still list this machine.";

async function tellLeft($: EngineInterface, j: Asked, here: Here) {
  const r = await v1($, j, j.key, { op: "leave", name: nameOf(here) }).catch(() => undefined);
  return !!r && (!r.error || reasonOf(r) === "denied");
}

/** Out of the relay j, in the one order that strands nobody: on the machine that hosts, the others are told and its invites close; the key
 * goes here first, then the relay hears of it. moved: this machine is in another by now. */
async function endHere($: EngineInterface, here: Here, relay: Relay, j: Joined, moved = false) {
  const group = await endGroup($, here, relay, j);
  await (moved ? forgetKey($, j) : forget($, j));
  if (!moved) await rest($, here);
  const told = await tellLeft($, j, here);
  // Last: a relay with nobody to tell ends at once, and this machine is told out of it first.
  if (group) await hostNoMore($);
  return { group, told };
}

/** Back to alone on both sides, from an ask as from a membership; on the machine that hosts, the others are too. */
export async function leaveRelay($: EngineInterface, here: Here, relay: Relay) {
  const ask = await openAsk($);
  await setAsk($);
  relay.knocking = undefined;
  relay.knockSaid = undefined;
  await setNote($);
  const j = await joined($);
  const bad = j ? undefined : await trouble($);
  // Gone here first, also below: a session that asks again in between finds no key to ask with.
  if (ask) {
    await forget($, ask);
    const told = await tellLeft($, ask, here);
    if (!j?.machine) return "This machine no longer asks the relay at " + at(ask.base) + "." + (told ? "" : " The relay did not confirm it and may show the ask for ten minutes more.");
  }
  if (bad) {
    await forget($, { pin: bad.pin });
    await rest($, here);
    return "Left the relay here. " + bad.say + " So the relay was not told, and may still list this machine.";
  }
  if (!j) return "This machine has not joined a relay.";
  const { group, told } = await endHere($, here, relay, j);
  return "Left the relay at " + at(j.base) + ". Its key is deleted here." + (group ? " " + group : "") + (told ? "" : " " + UNCONFIRMED);
}

/** One relay per machine: one hosted here with nobody else in ends once the join puts this machine in another, or asks it. */
export async function joinFrom<T>($: EngineInterface, here: Here, relay: Relay, join: () => Promise<T>): Promise<T> {
  const [own, hosted] = await Promise.all([joined($).catch(() => undefined), askingHere($).catch(() => undefined)]);
  const inside = own && hosted?.pin === own.pin && (await hosting($, here, relay)).state === "on" ? await machinesOf($, own) : undefined;
  const done = await join();
  if (!own || !Array.isArray(inside) || inside.some(m => m.machine !== own.machine)) return done;
  const [ask, now] = await Promise.all([openAsk($), joined($)]);
  const pin = ask?.pin ?? now?.pin;
  if (!pin || pin === own.pin) return done;
  // Someone may have joined it meanwhile.
  await endHere($, here, relay, own, now?.pin !== own.pin);
  return done;
}

export async function command($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, args: string) {
  const words = args.trim().split(/\s+/).filter(Boolean);
  return words[0] === "join" ? joinFrom($, here, relay, () => run($, here, lock, relay, words)) : run($, here, lock, relay, words);
}

async function run($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, [verb = "", ...rest]: string[]) {
  if (verb === "join" && !rest.length) {
    const trouble = lock.locked ? "" : await fileTrouble($);
    const again = !trouble && !lock.locked && await joinFile($) ? await joinAgain($, here, lock, relay) : undefined;
    return again ?? (trouble ? trouble + "\n" : "") + await find($);
  }
  if (verb === "join" && rest[0]?.startsWith(INVITE_PREFIX) && rest.length <= 2) return (await joinInvite($, here, relay, rest[0], rest[1])).say;
  if (verb === "join" && rest.length === 1) return joinBySsh($, here, lock, relay, rest[0]!);
  if (verb === "add" && rest.length) return addBySshNames($, lock, rest);
  if (verb === "join" && rest.length >= 2 && rest.length <= 4) {
    // The pin is the third word when the line came from the relay; a name of a machine never ends in "=".
    const pin = rest[2] !== undefined && rest[2].endsWith("=") ? rest[2] : undefined;
    const name = pin === undefined ? rest[2] : rest[3];
    if (pin === undefined && rest.length === 4) return "Usage: " + JOIN_HOW + " [name]";
    return (await joinLine($, here, relay, rest[0]!, rest[1]!, pin, name)).say;
  }
  if (verb === "leave" && !rest.length) return leaveRelay($, here, relay);
  if (verb === "") {
    const j = await joined($);
    const bad = j ? undefined : await trouble($);
    if (bad) return bad.say + " /shipgang leave forgets it here.";
    const n = j ? undefined : await noteOf($);
    const last = n ? (n.host ?? n.relay) + (n.what === "removed" ? " removed this machine. " : n.what === "ended" ? " ended the group. " : " said no. ") : "";
    if (!j) return last + "Not joined to a relay. " + JOIN_HOW + ", or /shipgang join to look on Tailscale.";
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
  return "Usage: /shipgang machines · /shipgang join [<invite> [name] | <address> <code> <pin> [name] | <ssh name>] · /shipgang add <ssh name>… · /shipgang leave";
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
