import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { UUID } from "../../plugin/shared/channel.ts";
import { hiddenCharacters } from "../../plugin/shared/characters.ts";
import { redact } from "../redaction.ts";
import { isErrno } from "../platform/errno.ts";

const MAX_BYTES = 8192;
const MAX_TITLE = 200;
const MAX_SESSIONS = 128;
const TIMEOUT = 2000;
const run = promisify(execFile);
const MAX_OUTPUT = 1_048_576;
const limits = { env: { LC_ALL: "C" }, timeout: TIMEOUT, killSignal: "SIGKILL" as const, maxBuffer: MAX_OUTPUT };
const missing = (e: unknown) => isErrno(e, "ENOENT");

type Detected = { cli: string; id: string; name: string };
type Source = { cli: string; scan: () => Promise<Detected[]> };

// NUL field boundaries keep a filename containing newlines from creating a false process record.
function* descriptors(fields: string) {
  let pid = "", command = "", fd = "";
  for (const part of fields.split("\0")) {
    const field = part.replace(/^\n/, "");
    if (field.startsWith("p")) {
      pid = /^p[1-9][0-9]{0,8}$/.test(field) ? field.slice(1) : "";
      command = fd = "";
    } else if (field.startsWith("c")) command = field.slice(1);
    else if (field.startsWith("f")) fd = field.slice(1);
    else if (pid && command === "agy" && fd && field.startsWith("n")) yield { pid, fd, path: field.slice(1) };
  }
}

export function openConversations(fields: string, presence: string) {
  const rows = new Map<string, Set<string>>();
  for (const { pid, path } of descriptors(fields)) {
    const id = basename(path, ".lock");
    if (dirname(path) !== presence || !UUID.test(id) || path !== join(presence, id + ".lock")) continue;
    if (!rows.has(pid)) rows.set(pid, new Set());
    rows.get(pid)!.add(id);
  }
  return rows;
}

async function ownedDir(path: string) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== process.geteuid!() || await realpath(path) !== path) throw new Error("Untrusted directory");
}

async function title(dir: string, id: string) {
  const handle = await open(join(dir, id + ".pbtxt"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.uid !== process.geteuid!() || stat.nlink !== 1 || stat.size > MAX_BYTES) return;
    const buffer = Buffer.alloc(MAX_BYTES);
    const { bytesRead } = await handle.read(buffer);
    const line = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead));
    const encoded = line.match(/^title:\s*("(?:[^"\\\n]|\\.)*")/u)?.[1];
    if (!encoded) return;
    const name = JSON.parse(encoded).trim();
    if (name && name.length <= MAX_TITLE && !hiddenCharacters(name) && !/\p{Cc}/u.test(name) && redact(name) === name) return name as string;
  } finally { await handle.close(); }
}

export async function terminalSessions(profile: string, records: Map<string, Set<string>>, terminals: string) {
  const ids = new Set<string>();
  for (const { pid, fd, path } of descriptors(terminals)) {
    if (fd !== "0" || !/^\/dev\/(?:tty[a-zA-Z0-9]+|pts\/\d+)$/.test(path)) continue;
    for (const id of records.get(pid) ?? []) ids.add(id);
  }
  if (ids.size > MAX_SESSIONS) throw new Error("Too many active conversations");
  const dir = join(profile, "annotations");
  const named = await ownedDir(dir).then(() => true, () => false);
  return Promise.all([...ids].map(async id => {
    const name = named ? await title(dir, id).catch(() => undefined) : undefined;
    return { cli: "agy", id, name: name || "Untitled" };
  }));
}

async function antigravity(): Promise<Detected[]> {
  const profile = join(await realpath(homedir()), ".gemini", "antigravity-cli");
  const presence = join(profile, "presence");
  try { await ownedDir(presence); } catch (error) { if (missing(error)) return []; throw error; }
  const lsof = process.platform === "darwin" ? "/usr/sbin/lsof" : "/usr/bin/lsof";
  // Scope queries to this account. A stale .lock alone is not a live conversation.
  async function query(args: string[]) {
    const result = await run(lsof, ["-nP", "-w", "-a", "-u", String(process.geteuid!()), "-c", "agy", "-Fpcfn0", ...args], limits)
      .catch(error => {
        // macOS lsof returns 1 when some directory entries have no open descriptor.
        if (error.code === 1 && typeof error.stdout === "string" && !error.stderr) return { stdout: error.stdout };
        throw error;
      });
    return result.stdout;
  }
  const records = openConversations(await query(["+d", presence]), presence);
  if (!records.size) return [];
  if (records.size > MAX_SESSIONS) throw new Error("Too many processes");
  // A detached ACP worker has pipes, not an interactive stdin.
  const terminals = await query(["-p", [...records.keys()].join(","), "-d", "0"]);
  return terminalSessions(profile, records, terminals);
}

// Discovery grants no messaging capability. Each vendor owns only its metadata adapter.
const sources: Source[] = [{ cli: "agy", scan: antigravity }];
export async function running() {
  const sessions: Detected[] = [], unavailable: string[] = [];
  for (const source of sources) {
    try { sessions.push(...await source.scan()); } catch { unavailable.push(source.cli); }
  }
  return { sessions, unavailable };
}
