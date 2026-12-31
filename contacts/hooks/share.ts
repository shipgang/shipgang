import type { EngineInterface } from "claude-code";
import type { ContactPerson } from "../../types/index";
import { beat, equip, strip, type Here } from "./deliver";
import { alive } from "./machine";
import { PREFIX } from "./names";
import { joined, kick, post, type Joined, type Relay } from "./relay-net";

// Saved on this machine; false: a new session starts not shared.
const STARTS = "share-new";
export const NOT_SHARED = "This session is not shared with your other machines. Its tick on the Machines page (/shipgang machines) turns it on.";

/** One open session of this machine. `name`: its title, else its project's name, as the others' lists show it before "@". */
export type SessionHere = { id: string; name: string; project: string; shared: boolean; self: boolean };
/** Another machine, with the names of the sessions it shares now. */
export type SharedOn = { machine: string; sessions: string[] };

// A file per session that is not shared, so the page of another terminal can make the choice for it. Wherever a read
// or a write of it fails, the session counts as not shared.
const fileOf = (here: Here, id: string) => here.files.unshared + "/" + id;
function isOff($: EngineInterface, here: Here, id: string) {
  return $.fs.exists(fileOf(here, id)).catch(() => true);
}

export async function startsShared($: EngineInterface) {
  return await $.store.get(STARTS).catch(() => false) !== false;
}
/** Only for sessions that start later: an open one keeps its choice. */
export async function setStartsShared($: EngineInterface, on: boolean) {
  if (on) await $.store.delete(STARTS);
  else await $.store.set(STARTS, false);
}

/** The open sessions of this machine: this one first, then the last typed in. */
export async function sessionsHere($: EngineInterface, here: Here): Promise<SessionHere[]> {
  const { found } = await alive($, here.files.alive);
  if (here.id) found.set(here.id, here.alive);
  const off = new Set((await $.fs.list(here.files.unshared).catch(() => [])).map(f => f.name));
  return [...found].sort(([i, a], [j, b]) => Number(j === here.id) - Number(i === here.id) || b.typed - a.typed || (i < j ? -1 : 1))
    .map(([id, a]) => ({ id, name: a.title || a.name || "project", project: a.name ?? "", shared: id === here.id ? here.shared : !off.has(id), self: id === here.id }));
}

/** This session follows at once, another one at its next beat. */
export async function setShared($: EngineInterface, here: Here, relay: Relay, id: string, on: boolean) {
  const file = fileOf(here, id);
  // Another session knows its choice by the file alone, so the page hears of a failed write; this one keeps it without.
  if (id !== here.id) return void await (on ? $.fs.remove(file).catch(() => undefined) : $.fs.write(file, ""));
  here.unsaved = !on && !await $.fs.write(file, "").then(() => true, () => false);
  if (on) await $.fs.remove(file).catch(() => undefined);
  await follow($, here, relay);
}

/** What the choice asks of this terminal. Not shared, it is to the relay as if the machine had not joined. */
export async function follow($: EngineInterface, here: Here, relay: Relay) {
  if (!here.id) return;
  const on = !here.unsaved && !await isOff($, here, here.id);
  if (on === here.shared) return;
  here.shared = on;
  // Ends the ask the relay holds; the next one is made only while shared.
  kick(relay);
  // Said to the machine's other terminals now: until then they hold the relay's messages for this one.
  await beat($, here).catch(() => undefined);
  if (on) return void (here.since && await equip($, here).catch(() => undefined));
  if (!here.connector) await strip($, here);
  // As a terminal that closes: the relay stops listing it, and what waits for it ends the same way. What is in Claude's
  // queue already shows all the same, so its sender is told that first.
  const j = await joined($).catch(() => undefined);
  if (!j) return;
  for (const id of here.pending.keys()) await post($, j, j.key, "/ack", { id }).catch(() => undefined);
  await post($, j, j.key, "/leave", { terminal: relay.terminal }, 2000).catch(() => undefined);
}

/** A session starts as this machine's setting says, and keeps its own choice under the id a /clear or a resume gives it. */
export async function carry($: EngineInterface, here: Here, id: string, before: string) {
  const off = await isOff($, here, id);
  // The previous id's file too: another terminal's page may have written it since this one last looked. It stays, as
  // that conversation can be resumed.
  const on = !off && (before ? here.shared && !await isOff($, here, before) : await startsShared($));
  here.unsaved = !on && !off && !await $.fs.write(fileOf(here, id), "").then(() => true, () => false);
  return on;
}

/** The other machines' shared sessions, from the relay's list; none when it does not answer. */
export async function sharedOn($: EngineInterface, j: Joined, relay: Relay): Promise<SharedOn[]> {
  const r = await post($, j, j.key, "/contacts", { terminal: relay.terminal }).catch(() => undefined);
  const by = new Map<string, string[]>();
  for (const p of (r?.status === 200 ? r.body : []) as ContactPerson[]) {
    // relay:<machine>/<project>/<terminal> is a session; without the terminal it is the project's row.
    const [machine, , terminal] = p.id.startsWith(PREFIX) ? p.id.slice(PREFIX.length).split("/") : [];
    if (!machine || !terminal || machine === j.machine) continue;
    (by.get(machine) ?? by.set(machine, []).get(machine)!).push(p.name.replace(/@[^@]*$/, ""));
  }
  return [...by].map(([machine, sessions]) => ({ machine, sessions }));
}
