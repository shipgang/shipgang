import assert from "node:assert/strict";
import { test } from "node:test";
import { installCommands, installMarkdown, installNotice, isPublic, marketplaceSource, SOON_INSTALL, SOON_NOTICE, type PublicRelease } from "../src/release.ts";

test("an unpublished release has no install command", () => {
  const soon = { state: "soon" } as const;
  assert.equal(isPublic(soon), false);
  assert.equal(installCommands(soon), undefined);
  assert.equal(installMarkdown(soon), SOON_INSTALL);
});

test("a public GitHub release installs from owner/repo", () => {
  const value: PublicRelease = { state: "public", repository: "https://github.com/owner/repo", licence: "MIT" };
  assert.equal(marketplaceSource(value), "owner/repo");
  assert.deepEqual(installCommands(value), ["/plugin marketplace add owner/repo", "/plugin install shipgang@shipgang"]);
  assert.match(installMarkdown(value), /^```\n\/plugin marketplace add owner\/repo\n/);
  assert.deepEqual(installCommands(value, "shipgang-contacts"), ["/plugin marketplace add owner/repo", "/plugin install shipgang-contacts@shipgang"]);
  assert.match(installMarkdown(value, "shipgang-contacts"), /\n\/plugin install shipgang-contacts@shipgang\n```$/);
});

test("other hosts keep the full repository address", () => {
  const value: PublicRelease = { state: "public", repository: "https://git.example.org/team/shipgang.git", licence: "Apache-2.0" };
  assert.equal(marketplaceSource(value), value.repository);
});

test("the not-yet-public line shows only while ShipGang is not public", () => {
  assert.equal(installNotice({ state: "soon" }), SOON_NOTICE);
  assert.equal(installNotice({ state: "public", repository: "https://github.com/owner/repo", licence: "MIT" }), "");
});
