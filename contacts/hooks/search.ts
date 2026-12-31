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
  name: "search_for_contact",
  title: "Search this project for a contact's message",
  description: "Only while a contact's message is shown: find the files of this project whose path or lines contain these words, "
    + "in any case. Several words are fine, best matches first; with no match it lists the project's files. Then use Read.",
  inputSchema: { type: "object", additionalProperties: false, required: ["query"],
    properties: { query: { type: "string", minLength: 1, maxLength: MAX_QUERY } } },
  searchHint: "search find grep files project contact message",
};

export const validQuery = (query: unknown): query is string => typeof query === "string" && !!query.trim() && query.length <= MAX_QUERY;

// Claude Code has no search of its own that only reads: Bash could change files, so the turn has this instead.
export async function searchProject($: EngineInterface, query: string) {
  const root = (await $.fs.stat(await $.session.cwd(), { resolve: true })).realPath;
  const words = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))];
  const score = (text: string) => { const low = text.toLowerCase(); return words.filter(w => low.includes(w)).length; };
  const until = await $.clock.now() + SEARCH_MS;
  // No file shows more lines than all may, so each keeps only its best ones.
  const hits: { path: string; text: string; score: number }[] = [];
  const paths: string[] = [];
  const folders = [""];
  let files = 0, partial = false;
  const over = async () => await $.clock.now() > until;
  async function hitsOf(path: string, big: boolean) {
    const text = big ? undefined : await $.fs.read(root + "/" + path).catch(() => undefined);
    if (text === undefined) partial = true;
    const mine: typeof hits = [];
    const named = score(path);
    if (named) mine.push({ path, text: path, score: named });
    if (text !== undefined && !text.includes("\u0000")) {
      text.split("\n").forEach((line, n) => {
        const s = score(line);
        if (s) mine.push({ path, text: path + ":" + (n + 1) + ":" + line.trim().slice(0, MAX_LINE), score: s });
      });
    }
    return mine.sort((a, b) => b.score - a.score).slice(0, MAX_MATCHES);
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
      paths.push(path);
    }
    // A folder of thousands of files is not read all at once, and the time is looked at in between.
    for (let i = 0; i < found.length; i += BATCH) {
      if (i && await over()) { partial = true; break search; }
      hits.push(...(await Promise.all(found.slice(i, i + BATCH).map(f => hitsOf(f.path, f.big)))).flat());
    }
  }
  // The search runs outside the person's Read rules, so a file is asked about before it shows: only those about to,
  // and a refused one leaves its room to the next.
  const allowed = new Map<string, Promise<boolean>>();
  const mayRead = (path: string) => {
    if (!allowed.has(path)) allowed.set(path, $.tool.check({ tool: "Read", input: { file_path: root + "/" + path } }).then(r => r.decision === "allow", () => false));
    return allowed.get(path)!;
  };
  const shown: string[] = [];
  let more = false;
  // Stable: among hits with as many words, the order they were found in.
  for (const hit of hits.sort((a, b) => b.score - a.score)) {
    if (shown.length === MAX_MATCHES) { more = true; break; }
    if (await mayRead(hit.path)) shown.push(hit.text);
  }
  const none = !shown.length;
  // Something to Read all the same: the files a Read of the folder would have shown.
  for (const path of none ? paths : []) {
    if (shown.length === MAX_MATCHES) { more = true; break; }
    if (await mayRead(path)) shown.push(path);
  }
  const text = await $.session.redact(!none ? shown.join("\n") : shown.length ? "No match. The project's files:\n" + shown.join("\n") : "No match.");
  return text + (partial || more ? "\n(Not everything was searched or shown. Use other words.)" : "");
}
