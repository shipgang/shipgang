// Fixes to the built docs pages.
//
// Tables: Starlight lets a wide table scroll sideways in the docs column; a scrolling region needs a Tab stop so a
// keyboard can scroll it too. On narrow screens the docs CSS stacks each row into a block: every cell carries its
// column's heading in data-label for that, and explicit roles keep the table semantics once display changes.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";

// Starlight marks every page it renders; the landing page and the 404 are not touched.
export const STARLIGHT = /<html\b[^>]*\sdata-theme="dark"/;

const text = (html: string) => html.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim().replaceAll('"', "&quot;");
const ROLES: Record<string, string> = { table: "table", thead: "rowgroup", tbody: "rowgroup", tr: "row", th: "columnheader", td: "cell" };

export function labelTable(table: string): string {
  const head = /<thead\b[\s\S]*?<\/thead>/.exec(table)?.[0] ?? "";
  const labels = [...head.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map(m => text(m[1]));
  const rows = table.replace(/<tr\b[^>]*>[\s\S]*?<\/tr>/g, row => {
    let column = 0;
    return row.replace(/<td\b/g, () => {
      const label = labels[column++];
      return label ? `<td data-label="${label}"` : "<td";
    });
  });
  return rows
    .replace(/<(table|thead|tbody|tr|th|td)\b(?![^>]*\srole=)/g, (_tag, name: string) => `<${name} role="${ROLES[name]}"`)
    .replace(/^<table\b(?![^>]*\stabindex=)/, '<table tabindex="0"');
}

/** A built Starlight page with its tables fixed; other pages come back unchanged. */
export function fixDocsPage(html: string): string {
  if (!STARLIGHT.test(html)) return html;
  return html.replace(/<table\b[\s\S]*?<\/table>/g, labelTable);
}

export default function docsPages(): AstroIntegration {
  return {
    name: "shipgang-docs-pages",
    hooks: {
      "astro:build:done": async ({ dir, logger }) => {
        let pages = 0;
        const root = fileURLToPath(dir);
        for (const path of await readdir(root, { recursive: true })) {
          if (!path.endsWith(".html")) continue;
          const file = join(root, path);
          const text = await readFile(file, "utf8");
          const fixed = fixDocsPage(text);
          if (fixed === text) continue;
          await writeFile(file, fixed);
          pages++;
        }
        logger.info(`focusable, labelled tables on ${pages} docs pages`);
      },
    },
  };
}
