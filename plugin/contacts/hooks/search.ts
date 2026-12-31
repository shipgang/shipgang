import type { EngineInterface } from "claude-code";
import { MAX_SEARCH_LINES } from "../../shared/channel";

const MAX_QUERY = 200;
const SEARCH_MS = 5000;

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
// One search for a contact's message and an app's: the files are read in a process of its own, not in Claude Code's.
export async function searchProject($: EngineInterface, query: string) {
  const root = (await $.fs.stat(await $.session.cwd(), { resolve: true })).realPath;
  const cwd = $.plugin.root;
  const run = await $.process.run(["node", cwd + "/dist/channel.mjs", "find"], { cwd, stdin: JSON.stringify({ root, query }), timeoutMs: SEARCH_MS });
  if (run.exitCode !== 0 || run.isStdoutTruncated) throw new Error("Search unavailable");
  const { matches, files, partial }: { matches: { path: string; text?: string }[]; files: string[]; partial: boolean } = JSON.parse(run.stdout);
  // The search runs outside the person's Read rules, so a file is asked about before it shows: only those about to,
  // and a refused one leaves its room to the next.
  const allowed = new Map<string, Promise<boolean>>();
  const mayRead = (path: string) => {
    if (!allowed.has(path)) allowed.set(path, $.tool.check({ tool: "Read", input: { file_path: root + "/" + path } }).then(r => r.decision === "allow", () => false));
    return allowed.get(path)!;
  };
  let more = false;
  const show = async (list: { path: string; text?: string }[]) => {
    const shown: string[] = [];
    for (const m of list) {
      if (shown.length === MAX_SEARCH_LINES) { more = true; break; }
      if (await mayRead(m.path)) shown.push(m.path + (m.text ? ":" + m.text : ""));
    }
    return shown;
  };
  const found = await show(matches);
  const listed = found.length ? [] : await show(files.map(path => ({ path })));
  const text = await $.session.redact(found.length ? found.join("\n") : listed.length ? "No match. The project's files:\n" + listed.join("\n") : "No match.");
  return text + (partial || more ? "\n(Not everything was searched or shown. Use other words.)" : "");
}
