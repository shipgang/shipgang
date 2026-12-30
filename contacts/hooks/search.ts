import type { EngineInterface } from "claude-code";
import { SECRET_PATH } from "./secret-files";

const MAX_QUERY = 200;
const MAX_FILES = 3000;
const MAX_BYTES = 262_144;
const MAX_MATCHES = 60;
const MAX_LINE = 200;
const SEARCH_MS = 8000;
const BATCH = 16;
// Build output and dependencies: big, and not what a person's question is about.
const SKIP = new Set(["node_modules", ".git", "dist", "build", "out", ".next", "target", "vendor", ".venv", "__pycache__", "coverage"]);

export const SEARCH_SPEC = {
  name: "search_project",
  title: "Search this project for a contacts message",
  description: "Only while a contacts message is shown: find the files of this project whose path or lines contain this text, "
    + "in any case. Then use Read.",
  inputSchema: { type: "object", additionalProperties: false, required: ["query"],
    properties: { query: { type: "string", minLength: 1, maxLength: MAX_QUERY } } },
  searchHint: "search find grep files project contacts message",
};

export const validQuery = (query: unknown): query is string => typeof query === "string" && !!query.trim() && query.length <= MAX_QUERY;

// Claude Code has no search of its own that only reads: Bash could change files, so the turn has this instead.
export async function searchProject($: EngineInterface, query: string) {
  const root = (await $.fs.stat(await $.session.cwd(), { resolve: true })).realPath;
  const wanted = query.toLowerCase();
  const until = await $.clock.now() + SEARCH_MS;
  const lines: string[] = [];
  const folders = [""];
  let files = 0, partial = false;
  const over = async () => lines.length >= MAX_MATCHES || await $.clock.now() > until;
  /** The lines of one file. The search runs outside the person's Read rules, so a file with a hit is asked about before
   * it counts: hits in files that may not be read must not use up the room of the ones that may. */
  async function hitsOf(path: string, big: boolean) {
    const text = big ? undefined : await $.fs.read(root + "/" + path).catch(() => undefined);
    if (text === undefined) partial = true;
    const hits = path.toLowerCase().includes(wanted) ? [path] : [];
    if (text !== undefined && !text.includes("\u0000")) {
      text.split("\n").forEach((line, n) => {
        if (line.toLowerCase().includes(wanted)) hits.push(path + ":" + (n + 1) + ":" + line.trim().slice(0, MAX_LINE));
      });
    }
    if (!hits.length) return hits;
    return (await $.tool.check({ tool: "Read", input: { file_path: root + "/" + path } })).decision === "allow" ? hits : [];
  }
  search: while (folders.length) {
    if (await over()) { partial = true; break; }
    const folder = folders.shift()!;
    const entries = await $.fs.list(root + (folder && "/" + folder)).catch(() => { partial = true; return []; });
    const found: { path: string; big: boolean }[] = [];
    for (const entry of entries) {
      const path = folder ? folder + "/" + entry.name : entry.name;
      if (entry.isLink || SECRET_PATH.test(path)) continue;
      if (entry.kind === "dir") { if (!SKIP.has(entry.name)) folders.push(path); continue; }
      if (entry.kind !== "file") continue;
      if (++files > MAX_FILES) { partial = true; folders.length = 0; break; }
      found.push({ path, big: entry.size > MAX_BYTES });
    }
    // A folder of thousands of files is not read all at once, and the time is looked at in between.
    for (let i = 0; i < found.length; i += BATCH) {
      if (i && await over()) { partial = true; break search; }
      lines.push(...(await Promise.all(found.slice(i, i + BATCH).map(f => hitsOf(f.path, f.big)))).flat());
    }
  }
  const text = await $.session.redact(lines.slice(0, MAX_MATCHES).join("\n") || "No match.");
  return text + (partial || lines.length > MAX_MATCHES ? "\n(Not everything was searched or shown. Use a narrower text.)" : "");
}
