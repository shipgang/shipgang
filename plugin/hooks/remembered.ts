import type { EngineInterface } from "claude-code";

// Kept by project and the name the person gave the session; only hashes of app keys, never the keys.
export type Pairings = { receiver: string; keys: { keyHash: string; name: string }[] };
// session: the last session that listened under the name, which takes it again when resumed.
// open: taken while Local sharing was on, so it may have no paired app.
export type Remembered = Pairings & { session?: string; open?: true };
type Saved = Record<string, Record<string, Remembered>>;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const KEY = "app-pairings-v1";
const TRIES = 3;
const HEX32 = /^[\da-f]{32}$/;
const KEY_HASH = /^[\da-f]{64}$/;

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export function pairingsOf(value: unknown): Pairings | undefined {
  if (!record(value) || typeof value.receiver !== "string" || !HEX32.test(value.receiver) || !Array.isArray(value.keys)) return;
  const keys = value.keys.flatMap(k => record(k) && typeof k.keyHash === "string" && KEY_HASH.test(k.keyHash) && typeof k.name === "string"
    ? [{ keyHash: k.keyHash, name: k.name }] : []);
  return { receiver: value.receiver, keys };
}

// Worktrees share their main repository's pairings.
export async function projectOf($: EngineInterface): Promise<string> {
  const repo = await $.session.repo().catch(() => null);
  return repo?.root ?? $.session.cwd();
}

// Every name stored here, also one whose apps were all revoked: it keeps its receiver id.
export async function storedIn($: EngineInterface, project: string): Promise<Record<string, Remembered>> {
  const saved: unknown = await $.store.get(KEY);
  const here = record(saved) ? saved[project] : undefined;
  if (!record(here)) return {};
  return Object.fromEntries(Object.entries(here).flatMap(([name, p]) => {
    const pairings = pairingsOf(p);
    const session = record(p) && typeof p.session === "string" && UUID.test(p.session) ? p.session : undefined;
    const open = record(p) && p.open === true;
    return pairings ? [[name, { ...pairings, ...session && { session }, ...open && { open } }]] : [];
  }));
}

// Own names only: a name such as constructor or toString is not one the person gave.
export const pairedAs = (saved: Record<string, Remembered>, name: string) => Object.hasOwn(saved, name) ? saved[name] : undefined;

// The names with a paired app.
export async function rememberedIn($: EngineInterface, project: string): Promise<Record<string, Remembered>> {
  return Object.fromEntries(Object.entries(await storedIn($, project)).filter(([, p]) => p.keys.length));
}

// Several sessions share the store, so a write that lost a race reads again.
export async function remember($: EngineInterface, project: string, name: string, pairings: Pairings, session?: string, open?: boolean) {
  for (let i = 0; i < TRIES; i++) {
    const { value, version } = await $.store.get(KEY, { isVersioned: true });
    const all: Saved = record(value) ? { ...value as Saved } : {};
    const here = { ...all[project] };
    const before = pairedAs(here, name);
    const holder = session ?? (record(before) && typeof before.session === "string" ? before.session : undefined);
    const kept = open || record(before) && before.open === true;
    // A revoke takes the app's key, not the name's receiver id, so an app that pairs again sees the same contact.
    // A computed key, so a name such as __proto__ is stored as itself.
    all[project] = { ...here, [name]: { receiver: pairings.receiver, keys: pairings.keys, ...holder && { session: holder }, ...kept && { open: true } } };
    if ((await $.store.set(KEY, all, { ifVersion: version })).isSet) return true;
  }
  return false;
}

// A name forgotten loses its id: an app that kept it reaches nobody, and one that asks by name finds a new one.
export async function forget($: EngineInterface, project: string, name: string): Promise<"forgot" | "paired" | "lost"> {
  for (let i = 0; i < TRIES; i++) {
    const { value, version } = await $.store.get(KEY, { isVersioned: true });
    const all: Saved = record(value) ? { ...value as Saved } : {};
    const here = { ...all[project] };
    // A Kept row drawn before an app paired with the name must not take that pairing with it.
    if (pairedAs(here, name)?.keys.length) return "paired";
    const { [name]: _gone, ...rest } = here;
    all[project] = rest;
    if ((await $.store.set(KEY, all, { ifVersion: version })).isSet) return "forgot";
  }
  return "lost";
}

// The names a session may take by itself: those with a paired app, and while Local is on those taken under it.
export const takeable = (saved: Record<string, Remembered>, local: boolean) =>
  Object.fromEntries(Object.entries(saved).filter(([, p]) => p.keys.length || local && p.open));

// Who listens by itself for a remembered name: this process after a /clear, or the same session resumed.
// Any other session takes it with one action, /shipgang pair <name> or "Listen as", and the app is not asked again.
export function whoTakes(saved: Record<string, Remembered>, seen: { session: string; kept?: string | undefined }) {
  if (seen.kept !== undefined && pairedAs(saved, seen.kept)) return seen.kept;
  const resumed = Object.keys(saved).find(name => saved[name]?.session === seen.session);
  return resumed;
}
