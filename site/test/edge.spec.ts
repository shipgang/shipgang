import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { inlineScripts, sha256, unsafeMarkup } from "../integrations/edge.ts";
import { csp, headers, MAX_LINE, redirects } from "../integrations/edge-rules.ts";

test("only inline scripts that run are hashed", () => {
  const html = '<script>a()</script><script type="module">b()</script><script src="/x.js"></script><script type="application/ld+json">{}</script>';
  assert.deepEqual(inlineScripts(html), ["a()", "b()"]);
  assert.equal(sha256("a()"), `'sha256-${createHash("sha256").update("a()").digest("base64")}'`);
});

test("markup a hash cannot allow is reported", () => {
  assert.equal(unsafeMarkup('<button onclick="x()">').length, 1);
  assert.equal(unsafeMarkup('<a href="javascript:void 0">').length, 1);
  assert.equal(unsafeMarkup('<a href="/docs/">').length, 0);
});

test("the policy never allows inline script or inline style elements", () => {
  const policy = csp({ scripts: ["'sha256-a'"], styles: ["'sha256-c'"] });
  const script = policy.split("; ").find(p => p.startsWith("script-src")) ?? "";
  assert.doesNotMatch(script, /'unsafe-inline'|'unsafe-eval'/);
  assert.match(script, /'sha256-a'/);
  assert.match(policy, /style-src 'self' 'sha256-c'(;|$)/);
  assert.match(policy, /style-src-attr 'unsafe-inline'/);
});

test("a policy too long for Cloudflare fails the build instead of being dropped", () => {
  const scripts = Array.from({ length: 60 }, (_, i) => `'sha256-${String(i).padStart(43, "x")}='`);
  assert.throws(() => headers({ scripts, styles: [] }), new RegExp(String(MAX_LINE)));
});

test("other spellings of a page redirect permanently to its address", () => {
  assert.equal(redirects(["/index.html", "/docs/index.html", "/docs/install/index.html", "/404.html"]),
    "/index.html / 301\n/docs /docs/ 301\n/docs.html /docs/ 301\n/docs/index.html /docs/ 301\n" +
    "/docs/install /docs/install/ 301\n/docs/install.html /docs/install/ 301\n/docs/install/index.html /docs/install/ 301\n");
});
