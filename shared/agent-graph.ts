import type { GraphDocument, GraphFact, GraphLink } from "../types/index.d.ts";

const MAX_GRAPH_MEMBERS = 48;
const MAX_LINKS = MAX_GRAPH_MEMBERS * 2;
const roles = ["Main", "Agent", "Builder", "Reviewer", "Researcher", "Analyst", "Worker", "Teammate"];
const relations = ["coordinate", "handoff", "review", "consult"];
const graphStates = ["local", "planned", "pending", "starting", "running", "waiting", "paused", "idle", "completed", "failed", "killed",
  "needs_input", "blocked", "quarantined", "lost", "offline", "unavailable", "closed", "closing", "reported", "unknown"];

const object = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, properties, required: Object.keys(properties) });
const id = { type: "string" };
const node = object({ id, role: { type: "string", enum: roles }, state: { type: "string", enum: graphStates } });
const link = object({ from: id, to: id, kind: { type: "string", enum: relations }, state: { type: "string", enum: ["proposed"] } });
export const graphSchema = object({ version: { type: "integer", enum: [1] }, nodes: { type: "array", items: node }, links: { type: "array", items: link } });

function exact(value: unknown, fields: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === fields.length
    && fields.every(key => Object.hasOwn(value, key));
}

function fact(value: unknown): value is GraphFact {
  return exact(value, node.required) && typeof value.id === "string" && /^(main|n[1-9][0-9]?)$/.test(value.id)
    && typeof value.role === "string" && roles.includes(value.role) && typeof value.state === "string" && graphStates.includes(value.state);
}

export function lintGraph(facts: unknown, input: unknown): { graph: GraphDocument; error?: never } | { error: string; graph?: never } {
  if (!Array.isArray(facts) || facts.length < 2 || facts.length > MAX_GRAPH_MEMBERS + 1 || !facts.every(fact)
    || facts.some((n, i) => n.id !== (i ? "n" + i : "main") || (n.role === "Main") !== !i || (n.state === "local") !== !i)) {
    return { error: "FACTS: expected main and 1–48 sequential member IDs" };
  }
  if (!exact(input, graphSchema.required) || input.version !== 1 || !Array.isArray(input.nodes) || !Array.isArray(input.links)) {
    return { error: "SHAPE: expected only version 1, nodes and links" };
  }
  if (input.nodes.length !== facts.length || input.links.length > MAX_LINKS) return { error: "LIMIT: include every node once; maximum 96 links" };
  const nodes: GraphFact[] = [];
  const seen = new Set<string>();
  const expected = new Map(facts.map(n => [n.id, n]));
  for (const [index, n] of input.nodes.entries()) {
    if (!fact(n)) return { error: "NODE: invalid fields at nodes[" + index + "]" };
    const ref = expected.get(n.id);
    if (!ref || seen.has(n.id)) return { error: "IDENTITY: unknown or duplicate nodes[" + index + "]" };
    if (ref.state !== n.state || ref.role !== n.role) return { error: "FACT: copy role and state exactly for " + n.id };
    seen.add(n.id);
    nodes.push({ id: n.id, role: n.role, state: n.state });
  }
  const outgoing = new Map(nodes.map(n => [n.id, new Set<string>()]));
  const links: GraphLink[] = [];
  for (const [index, edge] of input.links.entries()) {
    const where = " at links[" + index + "]";
    if (!exact(edge, link.required)) return { error: "LINK: unexpected fields" + where };
    const { from, to, kind, state } = edge;
    if (typeof from !== "string" || typeof to !== "string" || !seen.has(from) || !seen.has(to)) return { error: "ENDPOINT: unknown ID" + where };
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
  const missing = nodes.find(n => !done.has(n.id));
  if (missing) return { error: "DETACHED: no path from main to " + missing.id };
  return { graph: { version: 1, nodes, links } };
}
