import test from "node:test";
import assert from "node:assert/strict";
import { lintLinks } from "../shared/proposal-links.ts";

const ids = ["main", "n1", "n2"];
const root = { from: "main", to: "n1", kind: "coordinate", state: "proposed" };
const review = { from: "n1", to: "n2", kind: "review", state: "proposed" };

test("proposal links deny execution fields, unsafe links and incomplete DAGs", () => {
  assert.deepEqual(lintLinks(ids, [root, review]).links, [root, review]);
  const invalid = [
    ...[{ to: "n3" }, { to: "n1" }, { to: "main" }, { kind: "dispatch" }, { state: "sent" }, { kind: "coordinate" }, { command: "secret" }]
      .map(extra => [root, { ...review, ...extra }]),
    [], [root], [root, review, review], [root, review, { ...review, from: "n2", to: "n1" }], Array(97).fill(root),
  ];
  for (const bad of invalid) {
    const result = lintLinks(ids, bad);
    assert.ok(result.error);
    assert.doesNotMatch(result.error, /secret|private/);
    assert.equal(result.links, undefined);
  }
});
