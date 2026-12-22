import type { APIRoute, GetStaticPaths } from "astro";
import { getCollection, type CollectionEntry } from "astro:content";
import { markdownPath, toMarkdown } from "../markdown.ts";

export const getStaticPaths = (async () => {
  const docs = await getCollection("docs");
  const paths = docs.map(entry => ({ params: { slug: markdownPath(entry.id).slice(1, -".md".length) }, props: { entry } }));
  // /docs/index.md was the address of the index copy before /docs.md; keep it answering.
  const index = docs.find(entry => entry.id === "docs");
  return index ? [...paths, { params: { slug: "docs/index" }, props: { entry: index } }] : paths;
}) satisfies GetStaticPaths;

export const GET: APIRoute<{ entry: CollectionEntry<"docs"> }> = ({ props: { entry } }) =>
  new Response(toMarkdown(entry), { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
