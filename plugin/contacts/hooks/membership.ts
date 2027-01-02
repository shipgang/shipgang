// One membership per relay for this account, shared with the SDK's apps, so name@machine and leave are the same for both.
import type { EngineInterface } from "claude-code";
import { routeBase } from "./address";

/** routes: every address of the relay as a base, base first; the others are tried when nothing reaches it there. */
export type Joined = { base: string; key: string; machine: string; pin: string; routes: string[]; file?: true };

/** The plugin's own: which relay this machine joined, and whether by the join file. */
export const JOINED = "relay";
// host: the name its invite or invitation gave the relay's machine, for the note if that machine removes this one.
type Pointer = { pin: string; file?: true; host?: string };
type Shared = Record<string, unknown> & { host: string; port: number; pin: string; key: string; member?: string; removed?: true; routes?: unknown };
// What /shipgang leave leaves, as Tailscale keeps "logged out": joins by themselves then use no relay, a join the
// person gives clears it.
type Left = { host?: string; port?: number; pin: string; left: true };
/** Under the home: the memberships, one file per relay. */
export const RELAYS = "/.shipgang/v1/relays";
const V1 = "/.shipgang/v1";
const HELPER_MS = 5000;
// A relay listens on a few addresses; a file that lists more was not written by one.
const ROUTES_MAX = 8;

const UNUSABLE = (file: string) => "ShipGang cannot use " + file + ": it must be JSON in a file only this user can read (chmod 600 " + file + ").";
const NO_HOME = "This session has no home folder to keep the relay's key in, so it cannot join.";

export async function homeOf($: EngineInterface) {
  return (await $.env.get("HOME")) ?? (await $.env.get("USERPROFILE"));
}

export const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");

/** The plugin's helper on the SDK's own reads and writes of these files. */
export async function secret($: EngineInterface, input: Record<string, string>) {
  const root = $.plugin.root;
  const r = await $.process.run(["node", root + "/dist/channel.mjs", "secret"], { cwd: root, stdin: JSON.stringify(input), timeoutMs: HELPER_MS });
  let a: { file?: string; text?: string; error?: string } | undefined;
  try { a = JSON.parse(r.stdout) as typeof a; } catch { /* said below */ }
  if (r.exitCode !== 0 || !a) throw new Error("ShipGang's helper failed: " + (r.stderr.trim() || "exit " + r.exitCode));
  return a;
}

// Every poll reads the membership: where it is is asked once per relay, not each time.
const files = new Map<string, string>();
async function membership($: EngineInterface, op: "check" | "create" | "replace", pin: string, text?: string) {
  const home = await homeOf($);
  if (!home) throw new Error(NO_HOME);
  const a = await secret($, { op, dir: home + V1, pin, ...text !== undefined && { text } });
  if (a.file) files.set(pin, a.file);
  if (a.error) throw new Error("ShipGang cannot use its membership of this relay: " + a.error + ".");
  return a.text;
}

// Checked once per relay in this process: after that only this user can have changed it.
const checked = new Set<string>();
async function kept($: EngineInterface, pin: string): Promise<Record<string, unknown> | undefined> {
  const text = checked.has(pin) ? await $.fs.read(files.get(pin)!).catch(() => undefined) as string | undefined : await membership($, "check", pin);
  checked.add(pin);
  if (!text) return undefined;
  try { return JSON.parse(text) as Record<string, unknown>; } catch { throw new Error(UNUSABLE(files.get(pin)!)); }
}
async function shared($: EngineInterface, pin: string): Promise<Shared | undefined> {
  const s = await kept($, pin) as Shared | undefined;
  return s && s.pin === pin && typeof s.key === "string" && typeof s.host === "string" && typeof s.port === "number" ? s : undefined;
}
/** This machine left the relay with this pin. */
export async function hasLeft($: EngineInterface, pin: string) {
  return (await kept($, pin).catch(() => undefined))?.left === true;
}

const hostOf = (base: string) => { const u = new URL(base); return { host: u.hostname.replace(/^\[|\]$/g, ""), port: Number(u.port) }; };
const baseOf = (s: Shared) => "https://" + (s.host.includes(":") ? "[" + s.host + "]" : s.host) + ":" + s.port;

/** undefined also when the membership cannot be read: trouble() says why. */
export async function joined($: EngineInterface): Promise<Joined | undefined> {
  const p = (await $.store.get(JOINED)) as Pointer | undefined;
  const s = p?.pin ? await shared($, p.pin).catch(() => undefined) : undefined;
  if (!s) return undefined;
  const base = baseOf(s);
  const routes = [...new Set([base, ...listed(s.routes).map(r => routeBase(r)!)])];
  return { base, key: s.key, machine: s.member ?? "", pin: s.pin, routes, ...p?.file && { file: true as const } };
}

/** Why the membership this machine points at cannot be used; undefined when it can, or none is pointed at. */
export async function trouble($: EngineInterface): Promise<{ pin: string; say: string } | undefined> {
  const p = (await $.store.get(JOINED)) as Pointer | undefined;
  if (!p?.pin) return undefined;
  try { await shared($, p.pin); return undefined; } catch (error) { return { pin: p.pin, say: (error as Error).message }; }
}

/** The key this machine has for the relay with this pin: the one an app or another terminal made first, else a new one.
 * kept: it was there before. Over what leave left, only for a join the person gives. */
export async function keyFor($: EngineInterface, base: string, pin: string, given = false): Promise<{ key: string; kept: boolean }> {
  const was = await shared($, pin);
  if (was) return { key: was.key, kept: true };
  const fresh = JSON.stringify({ ...hostOf(base), pin, key: newKey() });
  await membership($, given && await hasLeft($, pin) ? "replace" : "create", pin, fresh);
  const now = await shared($, pin);
  if (!now) throw new Error(UNUSABLE(files.get(pin)!));
  return { key: now.key, kept: false };
}

/** The key kept for the relay with this pin now: none once this machine left it or took its ask back. */
export async function keyNow($: EngineInterface, pin: string) {
  return (await shared($, pin).catch(() => undefined))?.key;
}

/** For a join the person gives after the relay refused the kept key, as removed: a new one, as the SDK does. */
export async function renewKey($: EngineInterface, base: string, pin: string) {
  const key = newKey();
  await membership($, "replace", pin, JSON.stringify({ ...hostOf(base), pin, key }));
  return key;
}

/** For an invitation, which names the hash of the key this machine announced: that key becomes its membership. */
export async function useKey($: EngineInterface, base: string, pin: string, key: string) {
  await membership($, "replace", pin, JSON.stringify({ ...hostOf(base), pin, key }));
}

// A late denial must not mark a replacement membership from another session.
export async function markRemoved($: EngineInterface, j: Joined) {
  if (!j.machine) return;
  const s = await shared($, j.pin);
  if (s?.key !== j.key || s.removed) return;
  await membership($, "replace", j.pin, JSON.stringify({ ...s, removed: true }));
}

/** Fields this version does not know stay: the SDK keeps its own in the same file. */
export async function remember($: EngineInterface, j: { base: string; pin: string; machine?: string }) {
  const s = await shared($, j.pin);
  if (!s) return;
  const next = { ...s, ...hostOf(j.base), ...j.machine && { member: j.machine } };
  if (j.machine) delete next.removed;
  if (JSON.stringify(next) !== JSON.stringify(s)) await membership($, "replace", j.pin, JSON.stringify(next));
}

const listed = (routes: unknown) => Array.isArray(routes) ? [...new Set(routes.filter(r => routeBase(r) !== undefined) as string[])].slice(0, ROUTES_MAX) : [];

/** The addresses the relay says it listens on, kept beside the one that worked last. */
export async function learnRoutes($: EngineInterface, pin: string, routes: unknown) {
  const s = await shared($, pin);
  const list = listed(routes);
  if (!s || !Array.isArray(routes) || JSON.stringify(list) === JSON.stringify(s.routes)) return;
  await membership($, "replace", pin, JSON.stringify({ ...s, routes: list }));
}

/** Points this plugin at a relay; with a version, only if no other terminal moved it meanwhile. */
export async function point($: EngineInterface, pin: string, file: boolean, version?: number, host?: string) {
  const value: Pointer = { pin, ...file && { file: true as const }, ...host && { host } };
  return version === undefined ? (await $.store.set(JOINED, value), true) : (await $.store.set(JOINED, value, { ifVersion: version })).isSet;
}

/** Leave holds for the whole machine: the apps' key goes too, and what stays says the machine left. */
export async function forget($: EngineInterface, j: { base?: string; pin: string }) {
  // Before the pointer goes: with the key still on disk, an app of the SDK still counts as joined.
  await forgetKey($, j);
  await $.store.delete(JOINED);
}
export async function forgetKey($: EngineInterface, j: { base?: string; pin: string }) {
  await membership($, "replace", j.pin, JSON.stringify({ ...j.base && hostOf(j.base), pin: j.pin, left: true } satisfies Left));
}

/** Removed: its key goes as a leave's does, so this machine is alone and only a join its person gives brings it back. The pointer
 * stays, so a key an app of this machine joins with again is used at once. Returns that pointer, once the key is gone. */
export async function forgetRemoved($: EngineInterface, j: Joined): Promise<Pointer | undefined> {
  const [p, s] = await Promise.all([$.store.get(JOINED) as Promise<Pointer | undefined>, shared($, j.pin)]);
  // A late denial must not drop a membership another session made meanwhile.
  if (p?.pin !== j.pin || s?.key !== j.key) return undefined;
  await membership($, "replace", j.pin, JSON.stringify({ ...hostOf(j.base), pin: j.pin, left: true } satisfies Left));
  return p;
}

/** What last happened to this machine's place on a relay, which the board says while it is alone; ended: its
 * machine left, which ends the group. */
export type Note = { what: "removed" | "refused" | "ended"; relay: string; host?: string };
const NOTE = "machine-note";
export async function noteOf($: EngineInterface) {
  return await $.store.get(NOTE).catch(() => undefined) as Note | undefined;
}
export async function setNote($: EngineInterface, note?: Note) {
  if (note) await $.store.set(NOTE, note);
  else if (await noteOf($)) await $.store.delete(NOTE);
}

/** A join that waits for the relay's person, for every session of this machine: each shows it, asks again or takes it back.
 * asked, by: when and by which terminal last. */
export type Ask = { base: string; pin: string; address: string; since: number; asked: number; by: string; code?: string; host?: string };
const ASK = "machine-ask";
/** Its key is the one kept for that relay, so without that the ask was taken back. */
export async function openAsk($: EngineInterface): Promise<Ask & { key: string } | undefined> {
  const a = await $.store.get(ASK) as Ask | undefined;
  const key = a && await keyNow($, a.pin);
  return key ? { ...a, key } : undefined;
}
export async function setAsk($: EngineInterface, ask?: Ask) {
  if (ask) await $.store.set(ASK, ask);
  else if (await $.store.get(ASK)) await $.store.delete(ASK);
}
/** The one session that asks this time; the others find it just asked. */
export async function claimAsk($: EngineInterface, was: Ask, asked: number, by: string) {
  const { value, version } = await $.store.get(ASK, { isVersioned: true }) as { value?: Ask; version: number };
  return value?.pin === was.pin && value.asked === was.asked && (await $.store.set(ASK, { ...value, asked, by }, { ifVersion: version })).isSet;
}

/** For a join the person asks for again: no pointer, and no membership or mark of a leave for this relay. */
export async function drop($: EngineInterface, pin: string) {
  await $.store.delete(JOINED);
  // Known by then: a drop follows a read of this membership.
  await $.fs.remove(files.get(pin)!).catch(() => undefined);
}
