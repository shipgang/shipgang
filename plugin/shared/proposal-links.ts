import type { GraphLink } from "../types/index.d.ts";

const MAX_LINKS = 96;
const relations = ["coordinate", "handoff", "review", "consult"];
const fields = ["from", "to", "kind", "state"];
const id = { type: "string" };
export const linksSchema = { type: "array", items: { type: "object", additionalProperties: false, required: fields,
  properties: { from: id, to: id, kind: { type: "string", enum: relations }, state: { type: "string", enum: ["proposed"] } } } };

export function lintLinks(ids: string[], input: unknown): { links: GraphLink[]; error?: never } | { error: string; links?: never } {
  if (!Array.isArray(input) || input.length > MAX_LINKS) return { error: "LIMIT: maximum 96 links" };
  const outgoing = new Map(ids.map(n => [n, new Set<string>()]));
  const links: GraphLink[] = [];
  for (const [index, edge] of input.entries()) {
    const where = " at links[" + index + "]";
    if (!edge || typeof edge !== "object" || Array.isArray(edge) || Object.keys(edge).length !== fields.length
      || !fields.every(key => Object.hasOwn(edge, key))) return { error: "LINK: unexpected fields" + where };
    const { from, to, kind, state } = edge as Record<string, unknown>;
    if (typeof from !== "string" || typeof to !== "string" || !outgoing.has(from) || !outgoing.has(to)) return { error: "ENDPOINT: unknown ID" + where };
    const targets = outgoing.get(from)!;
    if (from === to || to === "main" || targets.has(to)) return { error: "EDGE: self, incoming main or duplicate" + where };
    if (state !== "proposed" || typeof kind !== "string" || !relations.includes(kind) || (from === "main") !== (kind === "coordinate")) {
      return { error: "RELATION: main coordinates; members handoff, review or consult; proposed only" + where };
    }
    targets.add(to);
    links.push({ from, to, kind, state });
  }
  const done = new Set<string>();
  const path = new Set<string>();
  function visit(key: string): boolean {
    if (done.has(key)) return true;
    if (path.has(key)) return false;
    path.add(key);
    for (const next of outgoing.get(key)!) if (!visit(next)) return false;
    path.delete(key);
    done.add(key);
    return true;
  }
  if (!visit("main")) return { error: "CYCLE: " + [...path].join(" → ") };
  const missing = ids.find(n => !done.has(n));
  if (missing) return { error: "DETACHED: no path from main to " + missing };
  return { links };
}
