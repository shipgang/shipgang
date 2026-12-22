import { lstatSync, realpathSync, statSync, type BigIntStats } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

const MAX_PATHS = 8;
const MAX_BYTES = 2048;
const MAX_PATH_BYTES = 512;
const MAX_COMPONENT_BYTES = 255;
const MAX_DEPTH = 32;
const INVALID = "INVALID_PATH: expected a verifiable workspace-relative file or directory";
const options = { bigint: true, throwIfNoEntry: false } as const;

function components(path: string) {
  if (typeof path !== "string" || !path.trim() || path.startsWith("/") || /^[a-z]:/i.test(path) ||
      Buffer.byteLength(path) > MAX_PATH_BYTES || /[\\\p{Cc}\p{Cs}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}⠀�]/u.test(path)) {
    throw new Error(INVALID);
  }
  const parts = path.split("/").filter(part => part && part !== ".");
  if (!parts.length || parts.length > MAX_DEPTH || parts.some(p => p === ".." || Buffer.byteLength(p) > MAX_COMPONENT_BYTES)) {
    throw new Error(INVALID);
  }
  return parts;
}

// Probe a known name on this volume, without writing a case-test file into the worktree.
function insensitive(path: string, root: BigIntStats) {
  while (dirname(path) !== path) {
    const parent = dirname(path);
    if (statSync(parent, { bigint: true }).dev !== root.dev) break;
    const name = basename(path);
    const alternate = name.replace(/[a-zA-Z]/, c => c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase());
    if (alternate !== name) {
      const alias = lstatSync(join(parent, alternate), options);
      return !!alias && alias.dev === root.dev && alias.ino === lstatSync(path, { bigint: true }).ino;
    }
    path = parent;
  }
  throw new Error(INVALID);
}

function resolvePath(root: string, dev: bigint, input: string) {
  const parts = components(input);
  let current = root;
  for (const [i, part] of parts.entries()) {
    const path = join(current, part);
    const entry = lstatSync(path, options);
    if (!entry) {
      current = join(realpathSync.native(current), ...parts.slice(i));
      break;
    }
    const last = i === parts.length - 1;
    current = entry.isSymbolicLink() || last ? realpathSync.native(path) : path;
    const info = entry.isSymbolicLink() ? lstatSync(current, { bigint: true }) : entry;
    if (info.dev !== dev || (current !== root && !current.startsWith(root + "/")) ||
        !(info.isDirectory() || (last && info.isFile() && info.nlink === 1n))) throw new Error(INVALID);
  }
  return components(relative(root, current)).join("/");
}

export function claimPaths(meta: { cwd: string; identity: string }) {
  try {
    const root = realpathSync.native(meta.cwd);
    const info = lstatSync(root, { bigint: true });
    if (!info.isDirectory() || info.dev + ":" + info.ino !== meta.identity) throw new Error(INVALID);
    const fold = insensitive(root, info);
    const key = (path: string) => {
      const name = fold ? path.normalize("NFD").toLowerCase().toUpperCase() : path;
      return fold || process.platform === "darwin" ? name.normalize("NFD") : name;
    };
    const resolve = (paths: string[]) => {
      if (!Array.isArray(paths) || !paths.length || paths.length > MAX_PATHS) throw new Error(INVALID);
      let normalized: string[];
      try { normalized = Array.from(paths, path => resolvePath(root, info.dev, path)); }
      catch { throw new Error(INVALID); }
      if (Buffer.byteLength(JSON.stringify(normalized)) > MAX_BYTES) throw new Error("SIZE: claim paths exceed budget");
      return normalized;
    };
    const spelling = (path: string) => components(path).join("/");
    const recheck = (sources: string[], paths: string[]) => {
      if (!Array.isArray(paths) || !paths.length || paths.length > MAX_PATHS ||
          !Array.isArray(sources) || sources.length !== paths.length) throw new Error("CORRUPT: invalid claim paths");
      const held = new Set<string>();
      let changed = false;
      for (const [i, original] of paths.entries()) {
        const expected = key(original);
        // Either spelling can redirect independently. One failed lookup must not hide the others.
        for (const name of new Set([original, spelling(sources[i])])) {
          held.add(key(name));
          try {
            const target = key(resolvePath(root, info.dev, name));
            held.add(target);
            if (target !== expected) changed = true;
          } catch { changed = true; }
        }
      }
      return { held: [...held], changed };
    };
    return { key, resolve, spelling, recheck };
  } catch { throw new Error("WORKSPACE: cannot verify workspace identity or filesystem case sensitivity"); }
}

export function overlaps(a: string, b: string) {
  return a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
}
