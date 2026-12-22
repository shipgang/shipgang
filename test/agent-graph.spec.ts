import test from "node:test";
import assert from "node:assert/strict";
import { lintGraph } from "../shared/agent-graph.ts";

const facts = [
  { id: "main", role: "Main", state: "local" },
  { id: "n1", role: "Builder", state: "planned" },
  { id: "n2", role: "Reviewer", state: "planned" },
];
const root = { from: "main", to: "n1", kind: "coordinate", state: "proposed" };
const review = { from: "n1", to: "n2", kind: "review", state: "proposed" };
const graph = { version: 1, nodes: facts, links: [root, review] };

test("Graph IR denies execution fields, fabricated facts, unsafe links and incomplete DAGs", () => {
  assert.deepEqual(lintGraph(facts, graph).graph, graph);
  const invalid = [null, {}, { ...graph, version: 2 }, { ...graph, command: "secret" },
    ...[{ id: "__proto__" }, { role: "Worker" }, { state: "running" }, { text: "private" }, { id: "n2" }]
      .map(extra => ({ ...graph, nodes: [facts[0], { ...facts[1], ...extra }, facts[2]] })),
    ...[{ to: "n3" }, { to: "n1" }, { to: "main" }, { kind: "dispatch" }, { state: "sent" }, { kind: "coordinate" }, { command: "secret" }]
      .map(extra => ({ ...graph, links: [root, { ...review, ...extra }] })),
    ...[[], [root], [root, review, review], [root, review, { ...review, from: "n2", to: "n1" }], Array(97).fill(root)]
      .map(links => ({ ...graph, links })),
  ];
  for (const bad of invalid) {
    const result = lintGraph(facts, bad);
    assert.ok(result.error);
    assert.doesNotMatch(result.error, /secret|private/);
    assert.equal(result.graph, undefined);
  }
});
