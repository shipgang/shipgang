import assert from "node:assert/strict";
import { test } from "node:test";
import { withPageList, withSources } from "../integrations/llms.ts";
import { docsStructuredData, homeStructuredData } from "../src/seo.ts";

const nodes = (data: { "@graph": Record<string, unknown>[] }) => data["@graph"];

test("structured data names a licence and source only once the release is public", () => {
  const soon = nodes(homeStructuredData({ state: "soon" })).find(n => n["@type"] === "SoftwareApplication")!;
  assert.equal("license" in soon || "sameAs" in soon, false);
  const open = nodes(homeStructuredData({ state: "public", repository: "https://example.org/shipgang", licence: "MIT" }))
    .find(n => n["@type"] === "SoftwareApplication")!;
  assert.equal(open.license, "https://spdx.org/licenses/MIT.html");
  assert.equal(open.sameAs, "https://example.org/shipgang");
});

test("the docs breadcrumb stops at Docs on the docs index", () => {
  const items = (path: string) => (nodes(docsStructuredData(path, "Title"))[0].itemListElement as { name: string }[]).map(i => i.name);
  assert.deepEqual(items("/docs/"), ["ShipGang", "Docs"]);
  assert.deepEqual(items("/docs/costs/"), ["ShipGang", "Docs", "Title"]);
});

const page = { id: "docs/costs", title: "Costs", description: "Who pays." };

test("llms.txt lists pages ahead of the bundles", () => {
  const out = withPageList("# ShipGang\n\n> Sentence.\n\n## Documentation Sets\n\n- bundles\n", [["Safety", [page]]]);
  assert.match(out, /> Sentence\.\n\n## Safety\n\n- \[Costs\]\(https:\/\/shipgang\.dev\/docs\/costs\.md\): Who pays\.\n\n## Documentation Sets/);
});

test("bundle pages name their source and links leave code alone", () => {
  const out = withSources("# Costs\n\n> Who pays.\n\nSee [limits](/docs/limits/).\n\n```\n[x](/keep)\n```\n", [page]);
  assert.match(out, /> Who pays\.\n\nSource: https:\/\/shipgang\.dev\/docs\/costs\/\n\nSee \[limits\]\(https:\/\/shipgang\.dev\/docs\/limits\/\)/);
  assert.match(out, /\[x\]\(\/keep\)/);
  assert.throws(() => withSources("# Other\n\n> Page.\n\n", [page]), /docs\/costs/);
});
