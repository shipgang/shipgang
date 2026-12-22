// What search engines and agents read from the build: titles, canonical addresses, the social image, structured data,
// llms.txt and the HTML itself. Reads dist/ only, so it runs right after the build.
import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { HtmlValidate } from "html-validate";
import { isPublic, release } from "../src/release.ts";
import { absolute, site } from "../src/site.ts";
import { dist, report, root, walk } from "./lib.mjs";

const problems = [];
const fail = message => problems.push(message);
const decode = text => text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const text = html => decode(html.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
const meta = (html, key) => {
  const tag = html.match(new RegExp(`<meta\\s[^>]*(?:name|property)="${key}"[^>]*>`))?.[0];
  return tag && decode(/\scontent="([^"]*)"/.exec(tag)?.[1] ?? "");
};
const link = (html, rel) => decode(new RegExp(`<link\\s[^>]*rel="${rel}"[^>]*href="([^"]*)"`).exec(html)?.[1] ?? "") || undefined;

const pages = [];
for await (const file of walk(dist)) {
  if (!file.endsWith(".html")) continue;
  const path = "/" + relative(dist, file).split(sep).join("/");
  pages.push({ path: path === "/404.html" ? path : path.slice(0, -"index.html".length), html: await readFile(file, "utf8") });
}
const indexed = pages.filter(p => p.path !== "/404.html");
const sitemap = (await readFile(join(dist, "sitemap-0.xml"), "utf8")).match(/<loc>[^<]+<\/loc>/g)?.map(l => l.slice(5, -6)) ?? [];

// Each page is its own search result: its own title and description, one canonical address that the sitemap lists.
for (const key of ["title", "description"]) {
  const seen = new Map();
  for (const { path, html } of indexed) {
    const value = key === "title" ? decode(/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? "") : meta(html, "description");
    if (!value) fail(`${path}: no ${key}`);
    else if (seen.has(value)) fail(`${path}: same ${key} as ${seen.get(value)}: "${value}"`);
    else seen.set(value, path);
  }
}
for (const { path, html } of indexed) {
  const canonical = link(html, "canonical");
  if (canonical !== absolute(path)) fail(`${path}: canonical is ${canonical}`);
  if (meta(html, "og:url") && meta(html, "og:url") !== canonical) fail(`${path}: og:url ${meta(html, "og:url")} is not the canonical address`);
  if (!sitemap.includes(absolute(path))) fail(`${path}: missing from the sitemap`);
  if (meta(html, "og:image") !== absolute(site.socialImage.path)) fail(`${path}: og:image is ${meta(html, "og:image")}`);
}
for (const loc of sitemap) if (!indexed.some(p => absolute(p.path) === loc)) fail(`sitemap: ${loc} is not a built page`);

// The PNG header holds the size; a new image of another size would be cropped by every card that trusts the tags.
const png = await readFile(join(dist, site.socialImage.path));
const size = [png.readUInt32BE(16), png.readUInt32BE(20)].join("x");
if (size !== `${site.socialImage.width}x${site.socialImage.height}`) fail(`${site.socialImage.path} is ${size}, the tags say ${site.socialImage.width}x${site.socialImage.height}`);

// Structured data repeats what the page and release.ts say, nothing more.
const plugin = JSON.parse(await readFile(join(root, "../package.json"), "utf8"));
if (site.version !== plugin.version) fail(`site.ts describes version ${site.version}, the plugin is ${plugin.version}`);
const home = indexed.find(p => p.path === "/");
for (const { path, html } of indexed) {
  const nodes = [];
  for (const [, json] of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try { const data = JSON.parse(json); nodes.push(...(data["@graph"] ?? [data])); } catch (error) { fail(`${path}: JSON-LD does not parse: ${error.message}`); }
  }
  for (const node of nodes) if ("description" in node && node.description !== site.description) fail(`${path}: ${node["@type"]} description is not the site sentence`);
  const crumbs = nodes.find(n => n["@type"] === "BreadcrumbList")?.itemListElement;
  if (path.startsWith("/docs/")) {
    const last = crumbs?.at(-1);
    const heading = path === "/docs/" ? "Docs" : text(/<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "");
    if (!last || last.name !== heading || last.item !== absolute(path)) fail(`${path}: breadcrumb ends at ${last?.name} ${last?.item}, the page is "${heading}"`);
  }
  if (html === home?.html) {
    if (!nodes.some(n => n["@type"] === "WebSite" && n.name === site.name)) fail("/: no WebSite node with the site name");
    const app = nodes.find(n => n["@type"] === "SoftwareApplication");
    if (app?.softwareVersion !== site.version) fail(`/: SoftwareApplication version ${app?.softwareVersion}`);
    if (isPublic(release) !== Boolean(app?.license && app?.sameAs)) fail(`/: licence and source in structured data do not follow release.ts (${release.state})`);
    for (const key of ["description", "og:description"]) if (meta(html, key) !== site.description) fail(`/: ${key} is not the site sentence`);
  }
}

// Agents fetch llms.txt first: every docs page with its Markdown address, and every address answers.
const llms = await readFile(join(dist, "llms.txt"), "utf8");
const listed = [...llms.matchAll(/^- \[[^\]]+\]\((https:\/\/shipgang\.dev\/docs[^)]*\.md)\)/gm)].map(m => m[1]);
for (const { path, html } of indexed.filter(p => p.path.startsWith("/docs/"))) {
  const md = path.slice(0, -1) + ".md";
  if (link(html, "alternate") !== md) fail(`${path}: alternate Markdown link is ${link(html, "alternate")}`);
  if (listed.filter(url => url === absolute(md)).length !== 1) fail(`llms.txt: ${md} listed ${listed.filter(url => url === absolute(md)).length} times`);
  await readFile(join(dist, md)).catch(() => fail(`${md} is not built`));
}

// Markup errors from hand-written pages. Expressive Code nests divs in <code> lines and its copy button: the library's own.
const validator = new HtmlValidate({ extends: ["html-validate:standard"] });
let markup = 0;
for (const { path, html } of pages) {
  const result = await validator.validateString(html, path);
  for (const message of result.results.flatMap(r => r.messages)) {
    if (message.ruleId === "element-permitted-content" && / > figure > (pre > code|div > button) > div/.test(message.selector ?? "")) continue;
    markup++;
    fail(`${path}:${message.line}:${message.column} ${message.ruleId}: ${message.message}`);
  }
}

report("seo", problems, `${indexed.length} pages, ${sitemap.length} sitemap entries, ${listed.length} llms.txt pages, ${markup} markup errors`);
