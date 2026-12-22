import assert from "node:assert/strict";
import { test } from "node:test";
import { fixDocsPage } from "../integrations/docs-pages.ts";

test("docs tables take a Tab stop, roles and column labels; the page keeps its one dark theme", () => {
  const table = '<table><thead><tr><th align="left">Agent</th><th>Access <code>by</code> "default"</th></tr></thead>' +
    '<tbody><tr><td>codex</td><td>full</td></tr><tr><td>grok</td><td>ask</td></tr></tbody></table>';
  const page = `<html lang="en" data-theme="dark"><body>${table}<table tabindex="-1"></table></body></html>`;
  assert.equal(fixDocsPage(page), '<html lang="en" data-theme="dark"><body>' +
    '<table tabindex="0" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader" align="left">Agent</th><th role="columnheader">Access <code>by</code> "default"</th></tr></thead>' +
    '<tbody role="rowgroup"><tr role="row"><td role="cell" data-label="Agent">codex</td><td role="cell" data-label="Access by &quot;default&quot;">full</td></tr>' +
    '<tr role="row"><td role="cell" data-label="Agent">grok</td><td role="cell" data-label="Access by &quot;default&quot;">ask</td></tr></tbody></table>' +
    '<table role="table" tabindex="-1"></table></body></html>');
  assert.equal(fixDocsPage("<html><table></table></html>"), "<html><table></table></html>");
});
