import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownPath, toMarkdown } from "../src/markdown.ts";
import { installMarkdown, installNotice } from "../src/release.ts";

const entry = (body: string) => ({ id: "docs/install", body, data: { title: "Install", description: "How to install." } });

test("Markdown copies live next to the page", () => {
  assert.equal(markdownPath("docs"), "/docs.md");
  assert.equal(markdownPath("docs/install"), "/docs/install.md");
});

test("the install block follows the release state and imports are dropped", () => {
  const out = toMarkdown(entry('import Install from "../../../components/release/Install.astro";\n\nRun this:\n\n<Install />\n'));
  assert.ok(out.startsWith("# Install\n\n> How to install.\n\nSource: https://shipgang.dev/docs/install/\n"));
  assert.ok(out.endsWith(`Run this:\n\n${installMarkdown()}\n`));
  assert.doesNotMatch(out, /import|<Install/);
});

test("links point at the live site, code fences stay as written", () => {
  const out = toMarkdown(entry("See [the pane](/docs/pane/).\n\n```md\n[x](/y) <Tabs />\n```\n"));
  assert.ok(out.includes("[the pane](https://shipgang.dev/docs/pane/)"));
  assert.ok(out.includes("[x](/y) <Tabs />"));
});

test("a terminal frame reads as its description and caption", () => {
  const out = toMarkdown(entry('Look:\n\n<Terminal frame="permission-review" caption="Step 4: answer the request." />\n'));
  assert.match(out, /> \*\*Terminal: ShipGang permission review\.\*\* OpenCode asks to run npm test -- card-form/);
  assert.match(out, />\n> Step 4: answer the request\./);
  assert.match(toMarkdown(entry('<Terminal frame="sessions" view="pane" />')), /Terminal: ShipGang Sessions tab\./);
  assert.match(toMarkdown(entry('<Terminal frame="watch" description="Custom words." />')), /\*\* Custom words\.$/m);
  assert.throws(() => toMarkdown(entry('<Terminal frame="nope" />')), /unknown terminal frame/);
  assert.throws(() => toMarkdown(entry("<Terminal frame={name} />")), /component markup left/);
});

test("a component without a Markdown form fails the build", () => {
  assert.throws(() => toMarkdown(entry("<Tabs />")), /Tabs/);
  assert.throws(() => toMarkdown(entry("<Aside type=\"note\">x</Aside>")), /Aside/);
});

test("Starlight asides read as quotes, and no directive is left", () => {
  const out = toMarkdown(entry(":::caution[Real projects]\nGrant write access only to a project you can restore.\n\nKeep a backup.\n:::\n\n:::note\nPlain note.\n:::\n"));
  assert.ok(out.includes("> **Caution: Real projects**\n>\n> Grant write access only to a project you can restore.\n>\n> Keep a backup."));
  assert.ok(out.includes("> **Note**\n>\n> Plain note."));
  assert.doesNotMatch(out, /:::/);
  assert.ok(toMarkdown(entry("```md\n:::tip\nx\n:::\n```\n")).includes(":::tip"));
  assert.throws(() => toMarkdown(entry(":::details\nx\n:::\n")), /directive left/);
});

test("<Install notice=\"soon\" /> follows the release state, and an unknown notice fails", () => {
  const page = (body: string) => toMarkdown({ id: "docs/x", body, data: { title: "T", description: "D" } });
  const out = page('Before.\n\n<Install notice="soon" />\n');
  assert.ok(out.endsWith(`Before.\n\n${installNotice()}`.trimEnd() + "\n"));
  assert.throws(() => page('<Install notice="later" />'), /not a notice/);
  assert.ok(page('<Install plugin="shipgang-contacts" />').endsWith(installMarkdown(undefined, "shipgang-contacts") + "\n"));
  assert.throws(() => page('<Install plugin="other" />'), /not a plugin/);
});
