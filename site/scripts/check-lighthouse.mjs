// Lighthouse mobile (its default) on the home page, the first docs page and the 404 page; every category at 95 or more.
// A null score is a broken measurement (often a busy machine), not a low one: that page runs once more, and a second
// null fails as "not measured". A real low score is never re-run.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as chromeLauncher from "chrome-launcher";
import lighthouse from "lighthouse";
import { report, root, serve } from "./lib.mjs";

// Lighthouse will not audit a document that answers 404, so the 404 page is audited at /404, where Cloudflare serves the same file.
const NOT_FOUND_FILE = "/404";

const MIN = 0.95;
const CATEGORIES = ["performance", "accessibility", "best-practices", "seo"];
const server = await serve();
const chrome = await chromeLauncher.launch({ chromeFlags: ["--headless=new"], chromePath: process.env.CHROME_PATH });
const problems = [];
const scores = [];
try {
  const out = join(root, ".lighthouse");
  await mkdir(out, { recursive: true });
  for (const path of ["/", "/docs/", NOT_FOUND_FILE]) {
    const counted = CATEGORIES.filter(id => !(path === NOT_FOUND_FILE && id === "seo"));
    const audit = () => lighthouse(server.url + path, { port: chrome.port, output: "html", onlyCategories: CATEGORIES, logLevel: "error" });
    const unscored = result => counted.filter(id => typeof result.lhr.categories[id]?.score !== "number");
    let result = await audit();
    if (unscored(result).length) {
      console.log(`lighthouse: ${path} came back without a score for ${unscored(result).join(", ")}; measuring it again`);
      result = await audit();
    }
    await writeFile(join(out, (path.replace(/\W+/g, "-").replace(/^-|-$/g, "") || "home") + ".html"), result.report);
    const line = CATEGORIES.map(id => {
      const category = result.lhr.categories[id];
      if (path === NOT_FOUND_FILE && id === "seo") return `${id} n/a`; // a 404 is meant to be unindexable
      if (typeof category?.score !== "number") {
        const why = [result.lhr.runtimeError?.message, ...Object.values(result.lhr.audits).filter(a => a.scoreDisplayMode === "error" && category?.auditRefs.some(r => r.id === a.id)).map(a => `${a.id}: ${a.errorMessage}`)].filter(Boolean);
        problems.push(`${path}: ${id} not measured, no score twice${why.length ? ` (${why.join("; ")})` : ""}`);
        return `${id} not measured`;
      }
      if (category.score < MIN) {
        const failed = Object.values(result.lhr.audits).filter(a => a.score !== null && a.score < 1 && category.auditRefs.some(r => r.id === a.id && r.weight > 0));
        problems.push(`${path}: ${id} ${Math.round(category.score * 100)} (${failed.map(a => a.id).join(", ")})`);
      }
      return `${id} ${Math.round(category.score * 100)}`;
    });
    scores.push(`${path}: ${line.join(", ")}`);
  }
  console.log(scores.join("\n"));
  report("lighthouse", problems, `${scores.length} pages, reports in .lighthouse/`);
} finally {
  chrome.kill();
  server.stop();
}
