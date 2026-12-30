import type { EngineInterface } from "claude-code";
import { SECRET_PATH } from "./secret-files";

const MAX_QUERY = 200;
const MAX_FILES = 3000;
const MAX_BYTES = 262_144;
const MAX_MATCHES = 60;
const MAX_LINE = 200;
const SEARCH_MS = 8000;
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
  const hits: { path: string; text?: string }[] = [];
  const folders = [""];
  let files = 0, partial = false;
  while (folders.length && hits.length < MAX_MATCHES) {
    if (await $.clock.now() > until) { partial = true; break; }
    const folder = folders.shift()!;
    const entries = await $.fs.list(root + (folder && "/" + folder)).catch(() => []);
    const readable: string[] = [];
    for (const entry of entries) {
      const path = folder ? folder + "/" + entry.name : entry.name;
      if (entry.isLink || SECRET_PATH.test(path)) continue;
      if (entry.kind === "dir") { if (!SKIP.has(entry.name)) folders.push(path); continue; }
      if (entry.kind !== "file") continue;
      if (++files > MAX_FILES) { partial = true; folders.length = 0; break; }
      if (path.toLowerCase().includes(wanted)) hits.push({ path });
      if (entry.size > MAX_BYTES) partial = true;
      else readable.push(path);
    }
    const texts = await Promise.all(readable.map(path => $.fs.read(root + "/" + path).catch(() => "")));
    texts.forEach((text, i) => {
      if (text.includes("\u0000")) return;
      text.split("\n").forEach((line, n) => {
        if (line.toLowerCase().includes(wanted)) hits.push({ path: readable[i]!, text: n + 1 + ":" + line.trim().slice(0, MAX_LINE) });
      });
    });
  }
  // The search runs outside the person's Read rules, so ask them about each file.
  const allowed = new Set<string>();
  await Promise.all([...new Set(hits.map(h => h.path))].map(async path => {
    if ((await $.tool.check({ tool: "Read", input: { file_path: root + "/" + path } })).decision === "allow") allowed.add(path);
  }));
  const lines = hits.filter(h => allowed.has(h.path)).slice(0, MAX_MATCHES).map(h => h.path + (h.text ? ":" + h.text : ""));
  const found = await $.session.redact(lines.join("\n") || "No match.");
  return found + (partial || hits.length > MAX_MATCHES ? "\n(Not everything was searched or shown. Use a narrower text.)" : "");
}
