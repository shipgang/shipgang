import { randomUUID } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FILE_MAX, LIVE_VERSION, TALK_MAX, TALK_MS, type LiveFile } from "./format.ts";
import { current, privateFolder, readLive } from "./reader.ts";

export const WRITE_MS = 250;
const DIR = 0o700;
const FILE = 0o600;
const TEMP_MS = 60_000;
// Room for the fields around session, talk and agents.
const ENVELOPE = 512;

export type LiveState = Pick<LiveFile, "session" | "talk" | "agents" | "machines" | "takes" | "answers" | "pairs" | "apps" | "contacts" | "nearby" | "work">;

/** Readers see the old file or the new one, never half of one. */
export function writeAtomic(path: string, text: string, temp = path + "." + randomUUID() + ".tmp") {
  const fd = openSync(temp, "wx", FILE);
  try {
    // No fsync: a lost last write after a crash only shows an older view.
    try { writeFileSync(fd, text); } finally { closeSync(fd); }
    renameSync(temp, path);
  } catch (error) { try { unlinkSync(temp); } catch {} throw error; }
}

export function bound(state: LiveState, now: number): LiveState {
  const talk = state.talk.filter(t => now - t.at < TALK_MS).slice(-TALK_MAX);
  return { ...state, talk };
}

export class LiveWriter {
  readonly instance: string;
  readonly path: string;
  readonly started = Math.round(performance.timeOrigin);
  private key = "";
  private last = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private readonly folder: string;
  private readonly state: () => LiveState;

  constructor(folder: string, state: () => LiveState, instance: string = randomUUID()) {
    this.instance = instance;
    this.folder = folder;
    this.state = state;
    this.path = join(folder, this.instance + ".json");
  }

  changed() {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.flush(); }, Math.max(0, this.last + WRITE_MS - Date.now()));
    this.timer.unref();
  }

  private file(now: number): LiveFile {
    const state = bound(this.state(), now);
    while (Buffer.byteLength(JSON.stringify(state)) > FILE_MAX - ENVELOPE && state.talk.length) state.talk = state.talk.slice(Math.ceil(state.talk.length / 4));
    return { v: LIVE_VERSION, instance: this.instance, pid: process.pid, started: this.started, at: now, ...state };
  }

  flush() {
    if (this.closed) return;
    const now = Date.now();
    const file = this.file(now);
    const key = JSON.stringify({ ...file, at: 0 });
    if (key === this.key) return;
    try { this.publish(JSON.stringify(file)); } catch { return; }
    this.key = key;
    this.last = now;
  }

  private publish(text: string) {
    if (!privateFolder(this.folder)) {
      mkdirSync(this.folder, { recursive: true, mode: DIR });
      if (!privateFolder(this.folder)) throw new Error("live folder is not private");
    }
    // Named after the instance, so sweeps by other servers leave a write under way alone.
    writeAtomic(this.path, text, join(this.folder, "." + this.instance + "." + randomUUID() + ".tmp"));
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    if (this.last) leave(this.folder, this.file(Date.now()));
    remove(this.path);
  }
}

const ENDED = ".ended";

/** What a closed conversation gets back when it is opened again. The rest ended with the server; an answer could hold an invite. */
function leave(folder: string, { v, instance, pid, started, at, session, ...file }: LiveFile) {
  const path = join(folder, instance + ENDED);
  const talk = file.talk.filter(t => !t.conversation || t.conversation === session.id);
  // Each contact was met in a row, and only that says in which conversation.
  const met = new Set(talk.map(t => t.kind === "heard" ? t.from : t.to).map(x => x.kind === "contact" && x.id));
  const contacts = file.contacts?.filter(c => met.has(c.id));
  try { writeAtomic(path, JSON.stringify({ v, instance, pid, started, at, session, talk, agents: [], ...(contacts?.length && { contacts }) }), join(folder, "." + instance + "." + randomUUID() + ".tmp")); } catch {}
}

/** Renamed first: on macOS two processes can both be told that they deleted one file, but only one that they moved it. */
function take(path: string): LiveFile | undefined {
  const taken = join(dirname(path), "." + randomUUID() + ".taken");
  try { renameSync(path, taken); } catch { return; }
  const file = readLive(taken);
  remove(taken);
  return file;
}

/** What servers that ended left of this conversation. Whoever takes a file has it, so a second session of the conversation gets none. */
export function takeEnded(folder: string, conversation: string): LiveFile[] {
  let names: string[];
  try { if (!privateFolder(folder)) return []; names = readdirSync(folder).filter(n => n.endsWith(ENDED)); } catch { return []; }
  return names.map(name => join(folder, name)).flatMap(path => readLive(path)?.session.id === conversation ? take(path) ?? [] : []);
}

const SIDE = /^([0-9a-f-]{36})\.(?:req|ping)$/;

// Files of servers that died without removing their own, what ended ones left over an hour ago, what viewers left for them, and temp files left by a crash mid-write.
export async function sweep(folder: string, own: string) {
  let names: string[];
  try { if (!privateFolder(folder)) return; names = readdirSync(folder); } catch { return; }
  const old = (path: string, ms = TEMP_MS) => { const s = lstatSync(path, { throwIfNoEntry: false }); return !!s && !s.isDirectory() && Date.now() - s.mtimeMs > ms; };
  const running: { path: string; pid: number; started: number }[] = [];
  for (const name of names) {
    const path = join(folder, name);
    if (name.startsWith("." + own + ".")) continue;
    if (name.endsWith(".tmp") || name.endsWith(".taken") || name.endsWith(".withdrawn")) { if (old(path)) remove(path); continue; }
    if (name.endsWith(ENDED)) { if (old(path, TALK_MS)) remove(path); continue; }
    const side = SIDE.exec(name);
    if (side) { if (side[1] !== own && !names.includes(side[1] + ".json") && old(path)) remove(path); continue; }
    if (!name.endsWith(".json") || name === own + ".json") continue;
    const file = readLive(path);
    if (!file) continue;
    running.push({ path, pid: file.pid, started: file.started });
  }
  const kept = new Set((await current(running)).map(f => f.path));
  // A killed server left its file as it was.
  for (const f of running) {
    const file = kept.has(f.path) ? undefined : take(f.path);
    if (file) leave(folder, { ...file, ...bound(file, Date.now()) });
  }
}

function remove(path: string) { try { unlinkSync(path); } catch {} }
