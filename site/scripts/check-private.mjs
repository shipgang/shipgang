// Nothing in dist may show who runs the project or what else they work on. Generic signs are listed here;
// names and other terms come from a file kept out of git, because that list is itself private.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { dist, report, root, walk } from "./lib.mjs";

const TERMS = process.env.SHIPGANG_PRIVATE_TERMS ?? join(root, ".private-terms");
const TEXT = /\.(html|js|mjs|css|txt|md|xml|json|svg|webmanifest|pf_meta)$|\/_headers$|\/_redirects$/;
const PATTERNS = [
  // /home/dev is the invented HOME the terminal captures run in (captures/harness/run.mjs).
  [/\/Users\/[^/\s"'<]+|\/home\/(?!dev\/)[a-z][^/\s"'<]*|[A-Z]:\\Users\\/g, "home directory path"],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/g, "email address"],
  [/sourceMappingURL|\.map["')\s]/g, "source map"],
  [/<!--(?!\s*\[)/g, "HTML comment"],
  [/\b(Africa|America|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Z][a-z_]+/g, "time zone"],
  [/\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)/g, "timestamp with a zone"],
  [/\b(github|gitlab|bitbucket)\.(com|org)\/[\w.-]+\/[\w.-]+/gi, "repository address"],
  [/edit (this )?page|sl-edit-link/gi, "edit-this-page link"],
  [/\.e2e\b|\bnode_modules\//g, "local working path"],
];
// Image chunks that can carry names, software or dates.
const PNG_TEXT = new Set(["tEXt", "zTXt", "iTXt", "eXIf", "tIME"]);

// A WebP may hold only image data: lossy "VP8 " or lossless "VP8L". VP8X would open the door to EXIF, XMP and ICC
// chunks, so stills are written without it (brand/render-stills.mjs strips what browsers add).
const WEBP_IMAGE = new Set(["VP8 ", "VP8L"]);

function webpChunks(bytes) {
  if (bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP") return ["not a RIFF WebP"];
  const found = [];
  for (let at = 12; at + 8 <= bytes.length;) {
    const type = bytes.toString("latin1", at, at + 4);
    const length = bytes.readUInt32LE(at + 4);
    if (!WEBP_IMAGE.has(type)) found.push(type.trim() || "unnamed");
    at += 8 + length + (length & 1);
  }
  return found;
}

function pngChunks(bytes) {
  const found = [];
  for (let at = 8; at + 8 <= bytes.length;) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);
    if (PNG_TEXT.has(type)) found.push(type);
    at += 12 + length;
  }
  return found;
}

let terms;
try {
  terms = (await readFile(TERMS, "utf8")).split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("#"));
} catch {
  console.error(`private: no term list at ${TERMS}. Create it (one term per line, kept out of git) or set SHIPGANG_PRIVATE_TERMS.`);
  process.exit(1);
}
if (!terms.includes(homedir().split("/").pop())) terms.push(homedir().split("/").pop());
const escape = term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const termPattern = terms.length ? new RegExp(terms.map(escape).join("|"), "gi") : undefined;

// Third-party bundles carry their own credits (Pagefind's translators, for example). A match that already
// appears in an installed dependency comes from that dependency, not from this project.
// The packages whose code ends up in the site go first, and the search stops once every match is placed: a grep of
// all of node_modules per match kept a core busy for minutes.
const BUNDLED = ["pagefind", "@pagefind", "@astrojs", "astro", "astro-expressive-code", "@expressive-code"];
async function inDependencies(texts) {
  const left = new Set(texts);
  const found = new Set();
  const modules = join(root, "node_modules");
  for (const start of [...BUNDLED.map(name => join(modules, name)), modules]) {
    if (!left.size) break;
    if (!existsSync(start)) continue;
    for await (const file of walk(start)) {
      if (!left.size) break;
      const bytes = await readFile(file);
      for (const text of left) if (bytes.includes(text)) { found.add(text); left.delete(text); }
    }
  }
  return found;
}
const VENDOR_FILES = /^\/(_astro\/[^/]+\.js|pagefind\/[^/]+)$/;
let ignored = 0;

const allowed = new Set((process.env.SHIPGANG_PUBLIC_REPOSITORY ? [process.env.SHIPGANG_PUBLIC_REPOSITORY] : []));
const problems = [];
const candidates = [];
let files = 0;
for await (const file of walk(dist)) {
  const name = "/" + relative(dist, file);
  files++;
  if (name.endsWith(".map")) { problems.push(`${name}: source map file`); continue; }
  const bytes = await readFile(file);
  if (name.endsWith(".png")) for (const chunk of pngChunks(bytes)) problems.push(`${name}: PNG metadata chunk ${chunk}`);
  if (name.endsWith(".webp")) for (const chunk of webpChunks(bytes)) problems.push(`${name}: WebP chunk ${chunk} beyond the image`);
  if (/\.(jpe?g|avif|gif)$/.test(name)) problems.push(`${name}: use PNG, SVG or WebP so metadata can be checked`);
  const text = TEXT.test(name) ? bytes.toString("utf8") : bytes.toString("latin1");
  const scan = [...(TEXT.test(name) ? PATTERNS : []), ...(termPattern ? [[termPattern, "private term"]] : [])];
  for (const [pattern, label] of scan) {
    for (const match of text.matchAll(pattern)) {
      if (label === "email address" && match[0] === "security@shipgang.dev") continue;
      if (label === "repository address" && [...allowed].some(url => url.includes(match[0]))) continue;
      const context = text.slice(Math.max(0, match.index - 30), match.index + match[0].length + 30).replace(/\s+/g, " ");
      // The term itself is not printed, so the report does not repeat the private word.
      const problem = `${name}: ${label}${label === "private term" ? "" : ` "${match[0]}"`} near …${label === "private term" ? context.replace(match[0], "▒▒▒") : context}…`;
      if (label !== "private term" && VENDOR_FILES.test(name)) candidates.push([match[0], problem]);
      else problems.push(problem);
    }
  }
}
const vendor = await inDependencies(candidates.map(([text]) => text));
for (const [text, problem] of candidates) {
  if (vendor.has(text)) ignored++;
  else problems.push(problem);
}
report("private", problems, `${files} files, ${terms.length} private terms, ${PATTERNS.length} generic patterns; ${ignored} matches come from dependency code`);
