// The deployed site as a visitor gets it: every page in the live sitemap and a missing address, loaded in Chrome
// and fetched raw. Fails on a request or script from another origin (the edge can inject one, such as an analytics
// beacon), a cookie, a console or page error, a missing or loose CSP, a redirect that is not permanent or lands on
// the wrong address, and noindex where the page should be indexed or missing where it should not.
// Usage: npm run check:live [-- https://shipgang.dev]
import { browser, NOT_FOUND, report } from "./lib.mjs";

const site = new URL(process.argv[2] ?? "https://shipgang.dev");
const origin = site.origin;
const CANONICAL = "https://shipgang.dev";
const INJECTED = /cloudflareinsights|beacon\.min\.js|\/cdn-cgi\/(?!l\/email-protection)|rocket-loader|cf_chl/i;
const problems = [];
let requests = 0;

const get = async (url) => {
  requests++;
  return fetch(url, { redirect: "manual", headers: { "user-agent": "shipgang-site-check" } });
};

async function sitemapPages() {
  const locs = async (url) => [...(await (await get(url)).text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  const pages = [];
  for (const map of await locs(origin + "/sitemap-index.xml")) {
    for (const loc of await locs(map.replace(CANONICAL, origin))) {
      if (!loc.startsWith(CANONICAL + "/")) problems.push(`sitemap lists ${loc}, not an address on ${CANONICAL}`);
      pages.push(new URL(loc).pathname);
    }
  }
  if (!pages.length) problems.push("the sitemap lists no pages");
  return pages;
}

async function raw(path) {
  const response = await get(origin + path);
  const html = await response.text();
  const missing = path === NOT_FOUND;
  const where = `${path} (raw)`;
  if (response.status !== (missing ? 404 : 200)) problems.push(`${where}: HTTP ${response.status}`);
  const policy = response.headers.get("content-security-policy") ?? "";
  const script = policy.split(";").find(p => p.trim().startsWith("script-src")) ?? "";
  if (!policy.includes("default-src 'none'")) problems.push(`${where}: no strict Content-Security-Policy`);
  if (/'unsafe-inline'|'unsafe-eval'/.test(script)) problems.push(`${where}: script-src allows inline script or eval`);
  if (response.headers.get("set-cookie")) problems.push(`${where}: sets a cookie: ${response.headers.get("set-cookie")}`);
  if (response.headers.get("x-robots-tag")) problems.push(`${where}: X-Robots-Tag ${response.headers.get("x-robots-tag")}`);
  const noindex = /<meta[^>]+name=["']?robots["']?[^>]+noindex/i.test(html);
  if (noindex !== missing) problems.push(`${where}: ${missing ? "missing" : "has"} a noindex meta tag`);
  if (!missing) {
    const canonical = /<link[^>]+rel=["']?canonical["']?[^>]+href=["']?([^"' >]+)/i.exec(html)?.[1];
    if (canonical !== CANONICAL + path) problems.push(`${where}: canonical is ${canonical}`);
  }
  for (const [, src] of html.matchAll(/<script\b[^>]*\ssrc=["']?([^"' >]+)/gi)) {
    if (new URL(src, origin + path).origin !== origin) problems.push(`${where}: script from ${src}`);
  }
  const injected = INJECTED.exec(html);
  if (injected) problems.push(`${where}: markup the site does not ship: ${injected[0]}`);
}

async function redirect(from, to) {
  const response = await get(from);
  const location = response.headers.get("location");
  const target = location && new URL(location, from).href;
  if (![301, 308].includes(response.status) || target !== to) problems.push(`${from} → ${response.status} ${target ?? "(no Location)"}, expected 301 or 308 to ${to}`);
}

const pages = await sitemapPages();
for (const path of [...pages, NOT_FOUND]) await raw(path);

const host = site.host;
const apex = (path) => origin + path;
await redirect(`http://${host}/docs/install/`, apex("/docs/install/"));
if (host === "shipgang.dev") await redirect("https://www.shipgang.dev/docs/install/?q=1", apex("/docs/install/?q=1"));
for (const [from, to] of [["/index.html", "/"], ["/docs", "/docs/"], ["/docs.html", "/docs/"], ["/docs/index.html", "/docs/"], ["/docs/install", "/docs/install/"]]) {
  await redirect(apex(from), apex(to));
}
const robots = await get(apex("/robots.txt"));
if (robots.status !== 200 || !(await robots.text()).includes(`Sitemap: ${CANONICAL}/sitemap-index.xml`)) problems.push("robots.txt does not name the sitemap");

const chrome = await browser();
try {
  for (const javaScriptEnabled of [true, false]) {
    const context = await chrome.newContext({ javaScriptEnabled, serviceWorkers: "block" });
    const page = await context.newPage();
    let current = "";
    const where = () => `${current}${javaScriptEnabled ? "" : " (no JS)"}`;
    page.on("request", request => {
      requests++;
      const url = request.url();
      if (!/^(data|blob):/.test(url) && new URL(url).origin !== origin) problems.push(`${where()}: request to ${url}`);
    });
    page.on("response", async response => {
      const cookie = (await response.headersArray()).find(h => h.name.toLowerCase() === "set-cookie");
      if (cookie) problems.push(`${where()}: ${response.url()} sets a cookie: ${cookie.value}`);
    });
    page.on("console", msg => {
      // The 404 page arrives with status 404, which Chrome logs; that is the point of the page.
      if (msg.type() !== "error" || (current === NOT_FOUND && msg.location().url === origin + NOT_FOUND)) return;
      problems.push(`${where()}: console error: ${msg.text()}`);
    });
    page.on("pageerror", error => problems.push(`${where()}: page error: ${error.message}`));
    for (const path of [...pages, NOT_FOUND]) {
      current = path;
      await page.goto(origin + path, { waitUntil: "networkidle" });
      const scripts = await page.evaluate(() => [...document.scripts].map(s => s.src).filter(Boolean));
      for (const src of scripts) if (new URL(src).origin !== origin) problems.push(`${where()}: script from ${src}`);
    }
    const cookies = await context.cookies();
    if (cookies.length) problems.push(`cookies after a visit${javaScriptEnabled ? "" : " without JS"}: ${cookies.map(c => c.name + "@" + c.domain).join(", ")}`);
    await context.close();
  }
} finally {
  await chrome.close();
}

report("live", problems, `${origin}: ${pages.length} pages and a missing address, raw and in Chrome with and without JavaScript, ${requests} requests`);
