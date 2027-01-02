import type { EngineInterface } from "claude-code";
import type { ContactPerson } from "../../types/index";
import { beat, equip, strip, type Here } from "./deliver";
import { alive } from "./machine";
import { nameOf, PREFIX } from "./names";
import { asked, joined, kick, v1, type Joined, type Relay } from "./relay-net";
import { relayList, shownAt } from "./relay-messages";

const STARTS = "share-new";
const CLOSE_MS = 2000;
export const NOT_SHARED = "This session is not shared with your other machines. Its tick on the Machines page (/shipgang machines) turns it on.";

/** as: the name other machines show for it, once it is at the relay. */
export type SessionHere = { id: string; name: string; project: string; shared: boolean; self: boolean; as?: string };
export type OpenSession = { id: string; name: string };
export type SharedOn = { machine: string; sessions: string[] };

// Other terminals share only the marker file. A read or write failure must not enable sharing.
const fileOf = (here: Here, id: string) => here.files.unshared + "/" + id;
function isOff($: EngineInterface, here: Here, id: string) {
  return $.fs.exists(fileOf(here, id)).catch(() => true);
}

export async function startsShared($: EngineInterface) {
  return await $.store.get(STARTS).catch(() => false) !== false;
}
export async function setStartsShared($: EngineInterface, on: boolean) {
  if (on) await $.store.delete(STARTS);
  else await $.store.set(STARTS, false);
}

/** open: what the board shows here, as a session writes itself down only once a join has woken it. One that never wakes keeps its row:
 * a row too many is better than a session shared and not listed. */
export async function sessionsHere($: EngineInterface, here: Here, open: OpenSession[] = []): Promise<SessionHere[]> {
  const { found } = await alive($, here.files.alive);
  for (const s of open) if (!found.has(s.id)) found.set(s.id, { project: "", started: 0, beat: 0, typed: 0, polled: 0, title: s.name });
  if (here.id) found.set(here.id, here.alive);
  const off = new Set((await $.fs.list(here.files.unshared).catch(() => [])).map(f => f.name));
  const rows = [...found].sort(([i, a], [j, b]) => Number(j === here.id) - Number(i === here.id) || b.typed - a.typed || (i < j ? -1 : 1))
    .map(([id, a]) => ({ id, name: a.title || a.name || "project", project: a.name ?? "", shared: id === here.id ? here.shared : !off.has(id), self: id === here.id,
      mark: a.mark, at: nameOf({ alive: a, projectName: a.name ?? "" }) }));
  const known = rows.filter(r => r.shared && r.mark);
  return rows.map(({ mark, at, ...r }) => ({ ...r, ...(r.shared && mark && { as: known.some(k => k.id !== r.id && k.at.toLowerCase() === at.toLowerCase()) ? at + "~" + mark : at }) }));
}

export async function setShared($: EngineInterface, here: Here, relay: Relay, id: string, on: boolean) {
  const file = fileOf(here, id);
  // Another terminal relies on the marker; the current one can still keep the choice in memory.
  if (id !== here.id) return void await (on ? $.fs.remove(file).catch(() => undefined) : $.fs.write(file, ""));
  here.unsaved = !on && !await $.fs.write(file, "").then(() => true, () => false);
  if (on) await $.fs.remove(file).catch(() => undefined);
  await follow($, here, relay);
}

export async function follow($: EngineInterface, here: Here, relay: Relay) {
  if (!here.id) return;
  const on = !here.unsaved && !await isOff($, here, here.id);
  if (on === here.shared) return;
  here.shared = on;
  kick(relay);
  await beat($, here).catch(() => undefined);
  if (on) return void (here.since && await equip($, here).catch(() => undefined));
  if (!here.connector) await strip($, here);
  // Claude can still show what it was given, so those count as shown before the terminal closes.
  const j = await joined($).catch(() => undefined);
  if (!j) return;
  for (const id of here.pending.keys()) await shownAt($, relay, j, id);
  await asked($, relay, CLOSE_MS);
  await v1($, j, j.key, { op: "close", name: "session", instance: relay.terminal }, CLOSE_MS).catch(() => undefined);
}

export async function carry($: EngineInterface, here: Here, id: string, before: string) {
  const off = await isOff($, here, id);
  // A second terminal may have just opted the previous ID out. Keep its marker for resume.
  const on = !off && (before ? here.shared && !await isOff($, here, before) : await startsShared($));
  here.unsaved = !on && !off && !await $.fs.write(fileOf(here, id), "").then(() => true, () => false);
  return on;
}

/** The relay names a terminal session@machine. */
export async function sharedOn($: EngineInterface, here: Here, j: Joined, relay: Relay): Promise<SharedOn[]> {
  const people = await relayList($, here, relay).catch((): ContactPerson[] => []);
  const by = new Map<string, string[]>();
  for (const p of typeof people === "string" ? [] : people) {
    const at = p.name.lastIndexOf("@");
    const machine = p.id.startsWith(PREFIX + "one:") && at > 0 ? p.name.slice(at + 1) : "";
    if (!machine || machine === j.machine) continue;
    (by.get(machine) ?? by.set(machine, []).get(machine)!).push(p.name.slice(0, at));
  }
  return [...by].map(([machine, sessions]) => ({ machine, sessions }));
}
