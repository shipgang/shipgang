// starlight-llms-txt lists no pages and its bundles never say which page a passage is from; agents fetch one page at a time.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";
import { markdownPath } from "../src/markdown.ts";
import { groups } from "../src/sidebar.ts";
import { absolute } from "../src/site.ts";

export interface Page { id: string; title: string; description: string }
export type Section = readonly [label: string, pages: readonly Page[]];

/** Title and description from the head of a Markdown copy written by src/markdown.ts. */
export function readHead(id: string, markdown: string): Page {
  const head = /^# (.+)\n\n> (.+)\n/.exec(markdown);
  if (!head) throw new Error(`${markdownPath(id)} does not start with a title and a description`);
  return { id, title: head[1], description: head[2] };
}

const pageUrl = (id: string) => absolute(`/${id}/`);

/** The page list goes ahead of the plugin's bundle links: an agent reads it first and fetches only what it needs. */
export function withPageList(llms: string, sections: readonly Section[]): string {
  const at = llms.indexOf("\n## ");
  if (at < 0) throw new Error("llms.txt from starlight-llms-txt has no section to put the page list before");
  const list = sections.map(([label, pages]) =>
    `## ${label}\n\n` + pages.map(p => `- [${p.title}](${absolute(markdownPath(p.id))}): ${p.description}`).join("\n")).join("\n\n");
  return llms.slice(0, at) + "\n" + list + "\n" + llms.slice(at);
}

const FENCES = /^(```|~~~)[\s\S]*?^\1/gm;

/** Each page in a bundle starts with its title and description; the Source line follows, as in the .md copies. */
export function withSources(bundle: string, pages: readonly Page[]): string {
  let out = bundle;
  for (const page of pages) {
    const head = `# ${page.title}\n\n> ${page.description}\n\n`;
    const first = out.indexOf(head);
    if (first < 0 || out.indexOf(head, first + 1) >= 0) throw new Error(`llms bundle: expected the head of ${page.id} once`);
    out = out.slice(0, first + head.length) + `Source: ${pageUrl(page.id)}\n\n` + out.slice(first + head.length);
  }
  // Root-relative links cannot be followed from a bundle read out of context; code is left as written.
  let result = "";
  let last = 0;
  for (const match of out.matchAll(FENCES)) {
    result += out.slice(last, match.index).replace(/\]\(\//g, `](${absolute("/")}`) + match[0];
    last = match.index + match[0].length;
  }
  return result + out.slice(last).replace(/\]\(\//g, `](${absolute("/")}`);
}

export default function llms(): AstroIntegration {
  return {
    name: "shipgang-llms",
    hooks: {
      "astro:build:done": async ({ dir, logger }) => {
        const root = fileURLToPath(dir);
        const read = (path: string) => readFile(join(root, path), "utf8");
        const sections: Section[] = [];
        for (const [label, slugs] of groups) {
          const pages = await Promise.all(slugs.map(async id => readHead(id, await read(markdownPath(id)))));
          sections.push([label, pages]);
        }
        const pages = sections.flatMap(([, list]) => list);
        await writeFile(join(root, "llms.txt"), withPageList(await read("llms.txt"), sections));
        for (const bundle of ["llms-full.txt", "llms-small.txt"]) {
          await writeFile(join(root, bundle), withSources(await read(bundle), pages));
        }
        logger.info(`llms.txt lists ${pages.length} pages; bundles name each page's source`);
      },
    },
  };
}
