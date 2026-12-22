import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";
import { headers, redirects } from "./edge-rules.ts";

export const sha256 = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
const EXECUTABLE = /^(|module|text\/javascript|application\/javascript)$/i;

/** Bodies of inline scripts that run; JSON-LD and other data blocks are not scripts to CSP. */
export function inlineScripts(html: string): string[] {
  const found: string[] = [];
  for (const [, attrs = "", body = ""] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\ssrc\s*=/i.test(attrs)) continue;
    const type = /\stype\s*=\s*["']?([^"'\s>]*)/i.exec(attrs)?.[1] ?? "";
    if (EXECUTABLE.test(type)) found.push(body);
  }
  return found;
}

export const inlineStyles = (html: string) => [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(m => m[1] ?? "");

/** Inline event handlers and javascript: links cannot be allowed by hash; refuse to ship them. */
export const unsafeMarkup = (html: string) =>
  [...html.matchAll(/<[a-z][^>]*\son[a-z]+\s*=|href\s*=\s*["']\s*javascript:/gi)].map(m => m[0].slice(0, 80));

export function collect(html: string, into: { scripts: Set<string>; styles: Set<string> }) {
  for (const body of inlineScripts(html)) into.scripts.add(sha256(body));
  for (const body of inlineStyles(html)) into.styles.add(sha256(body));
}

export default function edge(): AstroIntegration {
  return {
    name: "shipgang-edge",
    hooks: {
      "astro:build:done": async ({ dir, logger }) => {
        const root = fileURLToPath(dir);
        const found = { scripts: new Set<string>(), styles: new Set<string>() };
        const pages: string[] = [];
        const problems: string[] = [];
        for (const file of await readdir(root, { recursive: true })) {
          if (!file.endsWith(".html")) continue;
          const html = await readFile(join(root, file), "utf8");
          const path = "/" + file.split(sep).join("/");
          collect(html, found);
          for (const bad of unsafeMarkup(html)) problems.push(`${path}: ${bad}`);
          pages.push(path);
        }
        if (problems.length) throw new Error("Markup the CSP would block:\n" + problems.join("\n"));
        const sorted = (set: Set<string>) => [...set].sort();
        await writeFile(join(root, "_headers"), headers({ scripts: sorted(found.scripts), styles: sorted(found.styles) }));
        await writeFile(join(root, "_redirects"), redirects(pages));
        logger.info(`_headers: ${found.scripts.size} script, ${found.styles.size} style hashes; _redirects for ${pages.length} pages`);
      },
    },
  };
}
