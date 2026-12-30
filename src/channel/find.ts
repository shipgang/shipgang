import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { promisify } from "node:util";
import { SECRET_PATH } from "../../contacts/hooks/secret-files.ts";
import { redact } from "../redaction.ts";

const MAX_FILES = 20_000;
const MAX_BYTES = 1_048_576;
const MAX_LIST = 16_777_216;
const MAX_LINES = 100;
const LINE = 200;
const BATCH = 32;
const SKIP = new Set(["node_modules", "dist", "build", "target", "vendor"]);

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
  { cwd: root, maxBuffer: MAX_LIST, env: { ...process.env, GIT_NO_LAZY_FETCH: "1" } }).then(({ stdout }) => [...new Set(stdout.split("\0"))].filter(Boolean));

const inRepository = (folder: string): boolean => existsSync(join(folder, ".git")) || (dirname(folder) !== folder && inRepository(dirname(folder)));

type Found = { path: string; text?: string };

async function search(root: string, path: string, wanted: string) {
  const full = join(root, path);
  const [info, real] = await Promise.all([lstat(full), realpath(full)]).catch(() => []);
  // The file or a folder above it can be a link out of the project. Git's list can also name a path outside.
  if (!info?.isFile() || !real?.startsWith(root + sep) || SECRET_PATH.test(real.slice(root.length))) return [];
  const found: Found[] = path.toLowerCase().includes(wanted) ? [{ path }] : [];
  if (info.size > MAX_BYTES) return found;
  const text = await readFile(real, "utf8").catch(() => "");
  if (text.includes("\0") || !text.toLowerCase().includes(wanted)) return found;
  for (const [i, line] of text.split("\n").entries()) {
    if (line.toLowerCase().includes(wanted)) found.push({ path, text: (i + 1) + ": " + redact(line).trim().slice(0, LINE) });
  }
  return found;
}

/** Finds text in the paths and lines of a project's files, without the ones that may hold secrets. */
export async function find(folder: string, query: string, deadline: number) {
  const root = await realpath(folder);
  const late = () => Date.now() >= deadline;
  const tracked = await listed(root).catch(error => {
    // Without Git's list, a repository's ignored files would be searched too.
    if (inRepository(root)) throw error;
    return [];
  });
  // Git lists nothing in a new repository or a folder that a parent repository ignores.
  const all = tracked.length ? tracked : await walk(root, late);
  const files = all.filter(path => !SECRET_PATH.test(path)).slice(0, MAX_FILES).sort();
  const matches: Found[] = [];
  let at = 0;
  for (; at < files.length && matches.length <= MAX_LINES && !late(); at += BATCH) {
    const found = await Promise.all(files.slice(at, at + BATCH).map(path => search(root, path, query.toLowerCase())));
    matches.push(...found.flat());
  }
  return { matches: matches.slice(0, MAX_LINES), partial: at < files.length || matches.length > MAX_LINES || all.length > MAX_FILES };
}
