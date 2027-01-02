import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, linkSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../../sdk/src/protocol.ts";
import { HASH, PIN } from "./nearby.ts";
import { ID, UUID } from "./reader.ts";
import { LIVE_VERSION, REQUEST_MAX, REQUEST_MS, SENTENCE_MAX, type LiveAct, type LiveRequest } from "./format.ts";

const MASK = 0o777;
const FILE = 0o600;
const FUTURE_MS = 5000;
// A pasted invite with eight addresses, IPv6 ones included, is some 700 characters.
const PASTE_MAX = 1100;
const CLI = /^[a-z][a-z0-9-]{0,31}$/;
// As the relay names a machine.
const MACHINE = /^[a-z0-9-]{1,32}$/;
const NEAR = /^[\da-f]{16}$/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const MAX_PORT = 65_535;
// As the relay takes a machine's name.
const NAME_MAX = 80;
// The longest name a paired app may have.
const APP_MAX = 100;

type Check = (v: unknown) => boolean;
const uuid: Check = v => typeof v === "string" && UUID.test(v);
const id: Check = v => typeof v === "string" && ID.test(v);
const sentence = (max: number): Check => v => typeof v === "string" && !!v.trim() && v.length <= max && !/\p{Cc}|\p{Cf}/u.test(v);
const cli: Check = v => typeof v === "string" && CLI.test(v);
// The person's words are optional: an empty one is a plain introduction.
const words: Check = v => v === "" || sentence(SENTENCE_MAX)(v);

/** The only acts, each with exactly its fields. */
const ACTS: Record<LiveAct["act"], Record<string, Check>> = {
  "introduce": { with: uuid, text: words },
  "pair": { cli, conversation: uuid },
  "unpair": { cli, conversation: uuid },
  "machine-join": { found: id },
  "machine-accept": { ask: id },
  "machine-refuse": { ask: id },
  "machine-leave": {},
  "machine-line": {},
  "machine-paste": { text: sentence(PASTE_MAX) },
  "machine-invite": { kind: v => v === "one" || v === "several" },
  "machine-invite-end": {},
  "machine-ask": { ask: v => typeof v === "boolean" },
  "machine-remove": { machine: v => typeof v === "string" && MACHINE.test(v) },
  "app-answer": { ask: uuid, allow: v => typeof v === "boolean" },
  "machine-share": { session: v => v === "new" || id(v), share: v => typeof v === "boolean" },
  "machine-rename": { text: sentence(NAME_MAX) },
  "unshare": { app: sentence(APP_MAX) },
  "machine-near-accept": { ...nearRelay(), machine: match(MACHINE) },
  "machine-near-refuse": { ...nearRelay(), key: match(HASH), machine: match(MACHINE) },
  "machine-near-unblock": { near: match(NEAR), key: match(HASH) },
  "machine-near-invite": { near: match(NEAR), key: match(HASH), machine: match(MACHINE) },
  "machine-near-end": { near: match(NEAR), key: match(HASH) },
};
function match(re: RegExp): Check { return v => typeof v === "string" && re.test(v); }
function nearRelay() {
  return { near: match(NEAR), address: match(IPV4), port: (v: unknown) => Number.isInteger(v) && (v as number) > 0 && (v as number) <= MAX_PORT, pin: match(PIN) };
}

type Parsed = { request: LiveRequest } | { refused: string; id?: string };

function parseRequest(value: unknown, now = Date.now()): Parsed {
  if (!isRecord(value)) return { refused: "not a request" };
  const r = value;
  const known = uuid(r.id) ? { id: r.id as string } : {};
  if (r.v !== LIVE_VERSION || !known.id) return { refused: "not a request", ...known };
  if (typeof r.at !== "number" || !Number.isFinite(r.at) || r.at > now + FUTURE_MS) return { refused: "no time", ...known };
  if (now - r.at > REQUEST_MS) return { refused: "older than 30 s", ...known };
  const fields = Object.hasOwn(ACTS, r.act as string) ? ACTS[r.act as LiveAct["act"]] : undefined;
  if (!fields) return { refused: "unknown action", ...known };
  const extra = Object.keys(r).filter(k => !["v", "id", "at", "act"].includes(k));
  if (extra.length !== Object.keys(fields).length || !extra.every(k => Object.hasOwn(fields, k) && fields[k]!(r[k]))) return { refused: "wrong fields for " + r.act, ...known };
  return { request: r as LiveRequest };
}

export const slotOf = (folder: string, instance: string) => join(folder, instance + ".req");

/** A viewer's side. "busy": another request waits there; the caller may try again once it is gone. */
export function placeRequest(folder: string, instance: string, act: LiveAct, now = Date.now()) {
  if (!UUID.test(instance)) throw new Error("not an instance");
  const request = { v: LIVE_VERSION, id: randomUUID(), at: now, ...act };
  if (!("request" in parseRequest(request, now))) throw new Error("not a valid act");
  const temp = join(folder, "." + instance + "." + randomUUID() + ".tmp");
  writeFileSync(temp, JSON.stringify(request), { mode: FILE, flag: "wx" });
  try {
    // link, not rename: a rename would replace a request another viewer placed first.
    linkSync(temp, slotOf(folder, instance));
    const { dev, ino } = lstatSync(slotOf(folder, instance));
    return { placed: true as const, id: request.id, dev, ino };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return { busy: true as const };
    throw error;
  } finally { try { unlinkSync(temp); } catch {} }
}

const markOf = (folder: string, instance: string, id: string) => join(folder, "." + instance + "." + id + ".withdrawn");

// Inode numbers are reused, so the id inside decides which request the slot holds.
function holds(slot: string, placed: { id: string; dev: number; ino: number }) {
  let fd: number | undefined;
  try {
    fd = openSync(slot, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const s = fstatSync(fd);
    if (!s.isFile() || s.dev !== placed.dev || s.ino !== placed.ino || s.size > REQUEST_MAX) return false;
    return (JSON.parse(readFileSync(fd, "utf8")) as { id?: unknown }).id === placed.id;
  } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
}

/**
 * "withdrawn" is certain: the session never acts on it. "taken": it may have, and its answer says what became of it.
 * The slot is never moved, so no other viewer's request can be lost; the mark, left first, is what the session checks after taking.
 */
export function withdrawRequest(folder: string, instance: string, placed: { id: string; dev: number; ino: number }) {
  const mark = markOf(folder, instance, placed.id);
  try { writeFileSync(mark, "", { mode: FILE, flag: "wx" }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") return "taken"; }
  if (holds(slotOf(folder, instance), placed)) return "withdrawn";
  try { unlinkSync(mark); } catch {}
  return "taken";
}

/** The session's side: moves the request out of the slot first, so no one can withdraw it while it acts. */
export function takeRequest(folder: string, instance: string, now = Date.now()): Parsed | undefined {
  const taken = join(folder, "." + instance + "." + randomUUID() + ".taken");
  try { renameSync(slotOf(folder, instance), taken); } catch { return; }
  let fd: number | undefined;
  try {
    fd = openSync(taken, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { refused: "not a plain file" };
    if (stat.size > REQUEST_MAX) return { refused: "too big" };
    let value: unknown;
    try { value = JSON.parse(readFileSync(fd, "utf8")); } catch { return { refused: "not a request" }; }
    const parsed = parseRequest(value, now);
    // Read only to answer it: a request anyone else could have written is never acted on.
    const id = "request" in parsed ? parsed.request.id : parsed.id;
    if (stat.uid !== process.geteuid!() || (stat.mode & MASK) !== FILE) return { refused: "not a private file", ...(id && { id }) };
    if (now - stat.mtimeMs > REQUEST_MS) return { refused: "older than 30 s", ...(id && { id }) };
    if ("request" in parsed) {
      const mark = markOf(folder, instance, parsed.request.id);
      if (lstatSync(mark, { throwIfNoEntry: false })) { try { unlinkSync(mark); } catch {} return { refused: "withdrawn", id: parsed.request.id }; }
    }
    return parsed;
  } catch { return { refused: "not a plain file" }; }
  finally {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(taken); } catch {}
  }
}
