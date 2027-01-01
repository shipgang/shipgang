import type { EngineInterface } from "claude-code";
import { nameOf, type Named } from "../contacts/hooks/names";

const HELPER_MS = 2500;
const NUMBERED = 9;
const ID_PART = 8;
const RECEIVER = /^[\da-f]{32}$/;
const ID = { plugin: "shipgang", key: "localId" } as const;
let named: Named = { alive: {}, projectName: "" };
type Own = { receiver: string; alias?: string };
let cleared: Own | undefined;
// The terminal's own state, kept current by the contacts hooks, so apps and Machines see one name.
export const nameFrom = (here: Named) => { named = here; };
export const baseName = () => nameOf(named);

async function taken($: EngineInterface, project: string, names: string[]) {
  const root = $.plugin.root;
  const result = await $.process.run(["node", root + "/dist/channel.mjs", "taken"], { cwd: root, stdin: JSON.stringify({ project, names }), timeoutMs: HELPER_MS });
  if (result.exitCode !== 0 || result.isStdoutTruncated) throw new Error("Names unknown");
  const { taken: found } = JSON.parse(result.stdout);
  if (!Array.isArray(found) || !found.every(n => names.includes(n))) throw new Error("Names unknown");
  return found as string[];
}

// A name somebody took on purpose (stored) is never handed out as an automatic one.
export async function ownNames($: EngineInterface, stored: string[], first?: string) {
  const base = baseName();
  const names = [first ?? base, base, ...Array.from({ length: NUMBERED - 1 }, (_, i) => base + "-" + (i + 2)), base + "-" + (await $.session.id()).slice(0, ID_PART)];
  return [...new Set(names)].filter(name => !stored.includes(name));
}

// Read once, when listening starts: a later /rename leaves the name apps know as it is.
export async function ownName($: EngineInterface, project: string, stored: string[]) {
  const names = await ownNames($, stored);
  const used = await taken($, project, names);
  const free = names.find(name => !used.includes(name));
  if (free === undefined) throw new Error("No free name");
  return free;
}

// An automatic name's id belongs to its session: this process keeps it over a /clear, the transcript when resumed.
export async function ownId($: EngineInterface, sessionId: string): Promise<Own> {
  const kept = cleared;
  cleared = undefined;
  if (kept) return kept;
  const { value } = await $.state.get(ID);
  if (value?.sessionId === sessionId && RECEIVER.test(value.receiver)) return { receiver: value.receiver, alias: value.alias };
  return { receiver: crypto.randomUUID().replaceAll("-", "") };
}

export const keepId = (own: Own) => { cleared = own; };

export async function saveId($: EngineInterface, sessionId: string, own: Required<Own>) {
  await $.state.set(ID, { sessionId, ...own }, { lasts: "transcript" });
}
