// What Cloudflare will answer: status codes, redirects, headers, 404s and noindex, on Wrangler's local runtime,
// plus a dry-run deploy of the Worker configuration.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { docsPages, NOT_FOUND, pages, report, root, serve } from "./lib.mjs";

const problems = [];
const expect = (what, ok, detail = "") => { if (!ok) problems.push(`${what}${detail ? ": " + detail : ""}`); };
let probes = 0;
async function get(server, path) {
  probes++;
  return fetch(server.url + path, { redirect: "manual" });
}

const server = await serve();
try {
  const list = await pages();
  const home = await get(server, "/");
  const policy = home.headers.get("content-security-policy") ?? "";
  const script = policy.split(";").find(part => part.trim().startsWith("script-src")) ?? "";
  expect("/ answers 200 HTML", home.status === 200 && /text\/html/.test(home.headers.get("content-type") ?? ""));
  expect("CSP set", policy.includes("default-src 'none'"), policy.slice(0, 80));
  expect("CSP script-src without unsafe-inline or unsafe-eval", script && !/'unsafe-inline'|'unsafe-eval'/.test(script), script);
  for (const header of ["strict-transport-security", "x-content-type-options", "referrer-policy", "permissions-policy", "x-frame-options"]) {
    expect(`${header} set`, home.headers.has(header));
  }
  for (const [from, to] of [["/index.html", "/"], ["/index.html?q=1", "/?q=1"]]) {
    const response = await get(server, from);
    expect(`${from} → ${to} 301`, response.status === 301 && response.headers.get("location") === to, `${response.status} ${response.headers.get("location")}`);
  }
  for (const path of list.filter(p => p !== "/" && p !== NOT_FOUND)) {
    const ok = await get(server, path);
    expect(`${path} answers 200`, ok.status === 200, String(ok.status));
    for (const variant of [path.slice(0, -1), path.slice(0, -1) + ".html", path + "index.html"]) {
      const response = await get(server, variant);
      expect(`${variant} → ${path} 301`, response.status === 301 && response.headers.get("location") === path, `${response.status} ${response.headers.get("location")}`);
    }
  }
  for (const path of [NOT_FOUND, "/docs/no-such-page/", "/Index.html", "/no-such-file.png"]) {
    const response = await get(server, path);
    expect(`${path} answers 404`, response.status === 404, String(response.status));
    if (!path.endsWith(".png")) expect(`${path} shows the 404 page`, (await response.text()).includes("Page not found"));
  }
  const asset = (await (await get(server, "/")).text()).match(/\/_astro\/[^"']+\.css/)?.[0];
  if (asset) {
    const response = await get(server, asset);
    expect(`${asset} cached for a year`, /max-age=31536000.*immutable/.test(response.headers.get("cache-control") ?? ""), response.headers.get("cache-control"));
  }
  const html = await get(server, "/");
  expect("HTML is revalidated", !/immutable/.test(html.headers.get("cache-control") ?? ""));
  const robots = await get(server, "/robots.txt");
  expect("robots.txt names the sitemap", robots.status === 200 && (await robots.text()).includes("Sitemap: https://shipgang.dev/sitemap-index.xml"));
  for (const path of ["/sitemap-index.xml", "/llms.txt", "/llms-full.txt", "/llms-small.txt", "/favicon.svg", "/social.png"]) {
    expect(`${path} answers 200`, (await get(server, path)).status === 200);
  }
  for (const path of docsPages(list)) {
    const md = path.slice(0, -1) + ".md";
    const response = await get(server, md);
    expect(`${md} is Markdown`, response.status === 200 && /text\/markdown/.test(response.headers.get("content-type") ?? ""), String(response.status));
  }
  expect("apex is indexable", !home.headers.has("x-robots-tag"));
} finally {
  server.stop();
}

for (const host of ["shipgang-site.example.workers.dev", "0123abcd-shipgang-site.example.workers.dev", "www.shipgang.dev"]) {
  const alias = await serve({ upstream: host });
  try {
    const response = await get(alias, "/");
    expect(`${host} answers noindex`, /noindex/.test(response.headers.get("x-robots-tag") ?? ""));
  } finally {
    alias.stop();
  }
}

const dry = spawnSync(join(root, "node_modules/.bin/wrangler"), ["deploy", "--dry-run", "--outdir", join(tmpdir(), "shipgang-site-dry-run")], {
  cwd: root, encoding: "utf8", env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
});
expect("wrangler deploy --dry-run", dry.status === 0, (dry.stdout + dry.stderr).trim().split("\n").slice(-3).join(" / "));
report("edge", problems, `${probes} requests and a dry-run deploy`);
