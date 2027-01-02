import type { EngineInterface } from "claude-code";
import { firstLine } from "./channel-tools";
import { readWithDeadline } from "./deadline";

const HELPER_MS = 2500;

export async function heldNames($: EngineInterface, project: string, names: string[]): Promise<string[]> {
  if (!names.length) return [];
  const root = $.plugin.root;
  const result = await $.process.run(["node", root + "/dist/channel.mjs", "held"], { cwd: root, stdin: JSON.stringify({ project, names }), timeoutMs: HELPER_MS });
  if (result.exitCode !== 0 || result.isStdoutTruncated) throw new Error("Holders unknown");
  const { held } = JSON.parse(result.stdout);
  if (!Array.isArray(held) || !held.every(n => names.includes(n))) throw new Error("Holders unknown");
  return held as string[];
}

// A session starting under the name waits until this store edit is done.
export async function holdName($: EngineInterface, project: string, name: string) {
  const root = $.plugin.root;
  const child = $.process.spawn({ argv: ["node", root + "/dist/channel.mjs", "hold"], cwd: root, input: JSON.stringify({ project, name }) });
  const release = () => { void child.return({ code: null, signal: null }).catch(() => undefined); };
  const { held } = await readWithDeadline($, firstLine(child), HELPER_MS).catch(() => ({ held: false }));
  if (held === true) return release;
  release();
}
