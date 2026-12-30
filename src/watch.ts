// Live transcript viewer: `node dist/watch.mjs` follows the newest session and switches when a newer one starts;
// `node dist/watch.mjs <session-prefix|file>` follows one. Colours by line marker.
import { readdirSync, fstatSync, openSync, readSync, closeSync, existsSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { LOG_HEADER, singleLine, terminalText } from "./transcript.ts";
import { TRANSCRIPT_DIR } from "./config.ts";

const arg = process.argv[2];
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code: string, s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);

// Newest by start time (the name begins with a local timestamp), not by last write: with two live sessions
// the most recently written file flips constantly.
function newest(match?: string): string | undefined {
  if (!existsSync(TRANSCRIPT_DIR)) return;
  const files = readdirSync(TRANSCRIPT_DIR).filter((f) => f.endsWith(".log") && (!match || f.includes(match))).sort();
  return files.length ? join(TRANSCRIPT_DIR, files[files.length - 1]) : undefined;
}

function paint(line: string): string {
  if (line.startsWith("════")) return c("1;35", line);
  if (line.startsWith("▶ CLAUDE") || line.startsWith("▶ YOU")) return c("1;36", line);
  if (line.startsWith("◆ ")) return c("1;32", line);
  if (line.startsWith("💭")) return c("2", line);
  if (line.startsWith("⚙ ")) return c("33", line);
  if (line.startsWith("? ")) return c("1;31", line);
  if (line.startsWith("↳ ")) return c("36", line);
  if (line.startsWith("■ ")) return c("1;34", line);
  if (line.startsWith("  ✓ ")) return c("32", line);
  if (line.startsWith("  ✗ ")) return c("31", line);
  if (/^ {4}\+ /.test(line)) return c("32", line);
  if (/^ {4}- /.test(line)) return c("31", line);
  if (/^ {4}--- /.test(line)) return c("1", line);
  if (/^ {4}│ /.test(line)) return c("2", line);
  return line;
}

let file = arg && existsSync(arg) ? arg : undefined;
let denied = false;
type Cursor = { id: string; pos: number; decoder: StringDecoder; continuation: boolean; escaped: boolean };
const BLOCK_SIZE = 65_536;
// Coming back to a file resumes where we left it instead of replaying it.
const offsets = new Map<string, Cursor>();

/** Prints one block; true while the file has more to read. */
function readLatest(): boolean {
  const follow = !arg;
  const latest = follow ? newest() : file ?? newest(arg);
  if (latest && latest !== file) {
    if (file) process.stdout.write(c("2", `\n\n── switched to ${singleLine(latest)} ──\n`));
    file = latest;
  }
  if (!file) return false;
  const fd = openSync(file, "r");
  try {
    const { size, dev, ino } = fstatSync(fd);
    const id = dev + ":" + ino;
    let cursor = offsets.get(file);
    if (!cursor || cursor.id !== id || size < cursor.pos) {
      cursor = { id, pos: 0, decoder: new StringDecoder("utf8"), continuation: false, escaped: false };
      offsets.set(file, cursor);
    }
    if (size === cursor.pos) return false;
    const buf = Buffer.alloc(Math.min(size - cursor.pos, BLOCK_SIZE));
    const n = readSync(fd, buf, 0, buf.length, cursor.pos);
    if (!n) return false;
    const text = terminalText(cursor.decoder.write(buf.subarray(0, n)));
    // Old logs have no way to distinguish agent-provided markers from ShipGang records.
    if (!cursor.pos) cursor.escaped = text.startsWith(LOG_HEADER);
    cursor.pos += n;
    const lines = text.split("\n");
    const output = lines.map((line, i) => {
      if (!i && cursor.continuation) return line;
      if (!cursor.escaped) return line ? "│ " + line : "";
      return paint(line);
    });
    if (text) cursor.continuation = !text.endsWith("\n");
    process.stdout.write(output.join("\n"));
    return cursor.pos < size;
  } finally {
    closeSync(fd);
  }
}

function step(): boolean {
  try {
    const more = readLatest();
    denied = false;
    return more;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") {
      if (!denied) console.error("Transcript temporarily inaccessible. Waiting for read access…");
      denied = true;
      return false;
    }
    if (code !== "ENOENT") throw error;
    if (file) offsets.delete(file);
    return false;
  }
}

let pumping = false;
// A backlog is read block after block, each one only after the terminal or pipe has taken the last, so a busy
// agent cannot outrun the viewer and unread output does not pile up in memory.
async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (step()) await (process.stdout.writableNeedDrain ? once(process.stdout, "drain") : new Promise(setImmediate));
  } finally {
    pumping = false;
  }
}

const REFRESH_MS = 250;
void pump();
if (!file && !denied) console.log(c("2", "waiting for a transcript in " + singleLine(TRANSCRIPT_DIR) + (arg ? " matching " + singleLine(arg) : "") + "…"));
setInterval(pump, REFRESH_MS);
