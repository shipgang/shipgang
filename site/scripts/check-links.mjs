// Internal links, anchors and resources on every built page, as served; links must not land on a redirect.
import { browser, pages, report, serve } from "./lib.mjs";

const server = await serve();
// Started inside try, so wrangler is stopped even when Chrome fails to launch.
let chrome;
const problems = [];
try {
  chrome = await browser();
  const page = await chrome.newPage();
  // Anchors on other pages are read in a second tab, so the page under check never navigates away mid-check.
  const other = await chrome.newPage();
  const ids = new Map();
  const status = new Map();
  const check = async path => {
    if (!status.has(path)) status.set(path, (await fetch(server.url + path, { redirect: "manual" })).status);
    return status.get(path);
  };
  const anchorsOf = async path => {
    if (!ids.has(path)) {
      await other.goto(server.url + path);
      ids.set(path, new Set(await other.$$eval("[id]", nodes => nodes.map(n => n.id))));
    }
    return ids.get(path);
  };
  const list = await pages();
  let links = 0;
  for (const from of list) {
    await page.goto(server.url + from);
    const own = new Set(await page.$$eval("[id]", nodes => nodes.map(n => n.id)));
    const found = await page.evaluate(() => [
      ...[...document.querySelectorAll("a[href]")].map(a => ({ kind: "a", url: a.href })),
      ...[...document.querySelectorAll("img[src], script[src], link[href]")].map(n => ({ kind: n.tagName.toLowerCase(), url: n.src || n.href })),
    ]);
    for (const { kind, url } of found) {
      const target = new URL(url);
      if (target.origin !== server.url && target.origin !== "https://shipgang.dev") continue;
      if (target.origin === "https://shipgang.dev") {
        // canonical and sitemap links are absolute by design; links in the page should be paths.
        if (kind === "a") problems.push(`${from}: absolute link to own site ${url}; use a path`);
        continue;
      }
      if (kind === "a" && target.pathname === from) {
        links++;
        if (target.hash.length > 1 && !own.has(decodeURIComponent(target.hash.slice(1)))) problems.push(`${from}: ${target.hash} has no such anchor`);
        continue;
      }
      links++;
      const code = await check(target.pathname + target.search);
      if (code !== 200) problems.push(`${from}: ${kind} ${target.pathname} answers ${code}`);
      else if (kind === "a" && target.hash.length > 1 && !(await anchorsOf(target.pathname)).has(decodeURIComponent(target.hash.slice(1)))) {
        problems.push(`${from}: ${target.pathname}${target.hash} has no such anchor`);
      }
    }
  }
  // The sitemap must list only addresses that answer 200, with no build time.
  const index = await (await fetch(server.url + "/sitemap-index.xml")).text();
  for (const [, sitemap] of index.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const xml = await (await fetch(server.url + new URL(sitemap).pathname)).text();
    if (/<lastmod>/.test(xml)) problems.push(`${sitemap}: has lastmod`);
    for (const [, loc] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const code = await check(new URL(loc).pathname);
      if (code !== 200) problems.push(`sitemap: ${loc} answers ${code}`);
    }
  }
  report("links", problems, `${list.length} pages, ${links} internal references`);
} finally {
  await chrome?.close();
  server.stop();
}
