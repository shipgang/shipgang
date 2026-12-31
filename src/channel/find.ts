import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { promisify } from "node:util";
import { SECRET_PATH } from "../../plugin/contacts/hooks/secret-files.ts";
import { MAX_SEARCH_LINES } from "../../plugin/shared/channel.ts";
import { redact } from "../redaction.ts";

const MAX_FILES = 20_000;
const MAX_BYTES = 1_048_576;
const MAX_LIST = 16_777_216;
const LINE = 200;
const BATCH = 32;
// Without Git's list: build output and dependencies, big and not what a question is about.
const SKIP = new Set(["node_modules", ".git", "dist", "build", "out", ".next", "target", "vendor", ".venv", "__pycache__", "coverage"]);
// Room for hits in files the person's Read rules refuse, which the caller leaves out.
const MAX_FOUND = 3 * MAX_SEARCH_LINES;
// So that a few dense files the person refuses can't fill that room.
const PER_FILE = 10;

async function walk(root: string, late: () => boolean) {
  const files: string[] = [], folders = [""];
  while (folders.length && files.length <= MAX_FILES && !late()) {
    const folder = folders.shift()!;
    for (const entry of await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])) {
      const path = join(folder, entry.name);
      if (entry.isFile()) files.push(path);
      else if (entry.isDirectory() && !SKIP.has(entry.name) && !SECRET_PATH.test(path)) folders.push(path);
    }
  }
  return files;
}

// Git leaves out what the project ignores. A repository's own config must not start a program here.
const listed = async (root: string) => promisify(execFile)("git", ["-c", "core.fsmonitor=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  { cwd: root, maxBuffer: MAX_LIST, env: { ...process.env, GIT_ALLOW_PROTOCOL: "" } }).then(({ stdout }) => [...new Set(stdout.split("\0"))].filter(Boolean));

// Git lists a repository inside the project, its own or a submodule, as one entry; its files come from its own list.
async function withInner(root: string, paths: string[]) {
  const inner = await Promise.all(paths.map(async path => (await lstat(join(root, path)).catch(() => undefined))?.isDirectory()
    ? (await listed(join(root, path)).catch(() => [])).map(file => join(path, file))
    : [path]));
  return inner.flat();
}

const inRepository = (folder: string): boolean => existsSync(join(folder, ".git")) || (dirname(folder) !== folder && inRepository(dirname(folder)));

type Found = { path: string; text?: string; score: number };

async function source(root: string, path: string) {
  const full = join(root, path);
  const [info, real] = await Promise.all([lstat(full), realpath(full)]).catch(() => []);
  // The file or a folder above it can be a link out of the project. Git's list can also name a path outside.
  if (!info?.isFile() || !real?.startsWith(root + sep) || SECRET_PATH.test(real.slice(root.length))) return;
  const text = info.size > MAX_BYTES ? undefined : await readFile(real, "utf8").catch(() => undefined);
  return { path, text };
}

/** Finds the files of a project whose paths or lines hold these words, best first, without the ones that may hold secrets.
 * With no match, lists the files to Read instead. */
export async function find(folder: string, query: string, deadline: number) {
  const root = await realpath(folder);
  const late = () => Date.now() >= deadline;
  const tracked = await listed(root).then(paths => withInner(root, paths), error => {
    // Without Git's list, a repository's ignored files would be searched too.
    if (inRepository(root)) throw error;
    return [];
  });
  // Git lists nothing in a new repository or a folder that a parent repository ignores.
  const all = tracked.length ? tracked : await walk(root, late);
  const files = all.filter(path => !SECRET_PATH.test(path)).slice(0, MAX_FILES).sort();
  const words = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
  const score = (text: string) => { const low = text.toLowerCase(); return words.filter(w => low.includes(w)).length; };
  const hits: Found[] = [];
  const readable: string[] = [];
  let partial = all.length > MAX_FILES;
  for (let at = 0; at < files.length; at += BATCH) {
    if (late()) { partial = true; break; }
    const batch = await Promise.all(files.slice(at, at + BATCH).map(path => source(root, path)));
    // Read in parallel, but collect in file order: among hits with as many words, the first found comes first.
    for (const file of batch) {
      if (!file) continue;
      const { path, text } = file;
      readable.push(path);
      const mine: Found[] = [];
      const named = score(path);
      if (named) mine.push({ path, score: named });
      if (text === undefined) partial = true;
      else if (!text.includes("\0") && score(text)) {
        text.split("\n").forEach((line, n) => {
          const s = score(line);
          if (s) mine.push({ path, text: n + 1 + ": " + redact(line).trim().slice(0, LINE), score: s });
        });
      }
      // Each file keeps only its best lines.
      if (mine.length > PER_FILE) partial = true;
      hits.push(...mine.sort((a, b) => b.score - a.score).slice(0, PER_FILE));
    }
    if (hits.length > 2 * MAX_FOUND) { hits.sort((a, b) => b.score - a.score).length = MAX_FOUND; partial = true; }
  }
  const best = hits.sort((a, b) => b.score - a.score);
  // For when nothing matches, or only in files the person refuses: the files to Read, near the top first.
  const toRead = readable.sort((a, b) => a.split("/").length - b.split("/").length).slice(0, MAX_FOUND);
  return { matches: best.slice(0, MAX_FOUND).map(({ path, text }) => (text === undefined ? { path } : { path, text })), files: toRead,
    partial: partial || late() || best.length > MAX_FOUND || (!best.length && readable.length > MAX_FOUND) };
}
