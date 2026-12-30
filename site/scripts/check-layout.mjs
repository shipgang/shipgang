// No horizontal page scroll from 320 to 1440 px, with scripts on (motion allowed and reduced) and off; no terminal
// frame cut off unless it is a scroll region; frames drawn in their own font; every page and code block on a dark
// ground; the replay holds its still, four finished sessions, without scripts or motion and plays with both; the skip link is a docs
// page's first Tab stop; no CSP violation, console error or page error; docs search runs under the CSP and indexes
// page text only.
import { browser, docsPages, NOT_FOUND, pages, report, serve } from "./lib.mjs";

const WIDTHS = [320, 360, 600, 768, 1440];
const MODES = [
  { name: "", javaScriptEnabled: true, reducedMotion: "no-preference" },
  { name: " reduced motion", javaScriptEnabled: true, reducedMotion: "reduce" },
  { name: " no-JS", javaScriptEnabled: false, reducedMotion: "no-preference" },
];
const server = await serve();
// Started inside try, so wrangler is stopped even when Chrome fails to launch.
let chrome;
const problems = [];
let runs = 0;

/** The replay's pane text, read twice a little apart. */
const replayState = page => page.evaluate(() => {
  const root = document.querySelector(".sg-replay");
  return root && { pane: root.querySelector(".sg-replay__pane")?.textContent ?? "" };
});

try {
  chrome = await browser();
  const list = await pages();
  for (const mode of MODES) {
    for (const width of WIDTHS) {
      const context = await chrome.newContext({ viewport: { width, height: 800 }, javaScriptEnabled: mode.javaScriptEnabled, reducedMotion: mode.reducedMotion, colorScheme: "light" });
      const page = await context.newPage();
      const where = path => `${path} @${width}px${mode.name}`;
      let current = "";
      page.on("console", msg => {
        // The 404 page itself arrives with status 404, which Chrome logs; that is the point of the page.
        if (msg.type() !== "error" || (current === NOT_FOUND && msg.location().url === server.url + NOT_FOUND)) return;
        problems.push(`${where(current)}: console error: ${msg.text()} (${msg.location().url})`);
      });
      page.on("pageerror", error => problems.push(`${where(current)}: page error: ${error.message}`));
      for (const path of list) {
        current = path;
        await page.goto(server.url + path, { waitUntil: "load" });
        const { scroll, client } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
        if (scroll > client) problems.push(`${where(path)}: page scrolls sideways (${scroll} > ${client})`);
        const look = await page.evaluate(async () => {
          await document.fonts.ready;
          const screens = [...document.querySelectorAll(".sg-terminal__screen")];
          const lum = color => { const [r, g, b] = color.match(/\d+/g).map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
          const code = document.querySelector(".expressive-code pre");
          return {
            light: lum(getComputedStyle(document.body).backgroundColor) > 0.5,
            codeLight: code ? lum(getComputedStyle(code).backgroundColor) > 0.5 : false,
            cut: [
              ...screens.filter(s => !s.querySelector("pre[tabindex]") && s.scrollWidth > s.clientWidth + 1)
                .map(s => `${s.closest("figure").dataset.frame} ${s.scrollWidth}/${s.clientWidth}`),
              // A phone shows the replay 48 columns at a time, so only a letter its edge cuts through is cut off.
              ...[...document.querySelectorAll(".sg-replay__screen pre")].flatMap(pre => {
                const screen = pre.closest(".sg-replay__screen"), style = getComputedStyle(screen), outer = screen.getBoundingClientRect();
                // A phone clips the screen to its content box, so the slide never shows a sliver of the other half.
                const box = { left: outer.left + parseFloat(style.paddingLeft), right: outer.right - parseFloat(style.paddingRight) };
                const range = document.createRange();
                const walk = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
                for (let node; (node = walk.nextNode());) for (let i = 0; i < node.length; i++) {
                  // Rules are drawn the full width; clipping one cuts no word.
                  if (/^[\s\u2500-\u257f]$/.test(node.data[i])) continue;
                  range.setStart(node, i); range.setEnd(node, i + 1);
                  const r = range.getBoundingClientRect();
                  if ((r.left < box.right - 1 && r.right > box.right + 1) || (r.right > box.left + 1 && r.left < box.left - 1)) return ["sg-replay text cut at the window edge: " + JSON.stringify(node.data[i])];
                }
                return [];
              }),
              // The permission card sizes its text to fit, and what spills is clipped.
              ...[...document.querySelectorAll(".sg-perm__card pre")].flatMap(pre => {
                const frame = pre.closest(".sg-perm__card");
                if (!pre.offsetParent) return [];
                const box = frame.getBoundingClientRect(), pad = parseFloat(getComputedStyle(frame).paddingRight);
                const over = pre.getBoundingClientRect().left + pre.scrollWidth - (box.right - pad);
                return over > 1 ? [`${frame.className.split(" ")[0]} text ${Math.round(over)} px past its frame`] : [];
              }),
            ],
            font: !screens.length || [...document.fonts].some(f => f.family.replaceAll('"', "") === "ShipGang Term" && f.status === "loaded"),
          };
        });
        // The site is dark only; a light system setting must not change that.
        if (look.light) problems.push(`${where(path)}: page ground is light`);
        if (look.codeLight) problems.push(`${where(path)}: code blocks are light`);
        for (const frame of look.cut) problems.push(`${where(path)}: terminal frame cut off without a scroll stop: ${frame}`);
        if (!look.font) problems.push(`${where(path)}: terminal frames are not in the ShipGang Term font`);
        const replay = await replayState(page);
        if (replay && (!mode.javaScriptEnabled || mode.reducedMotion === "reduce")) {
          await page.waitForTimeout(1500);
          const later = await replayState(page);
          if (replay.pane.split("✓ Done").length !== 5) problems.push(`${where(path)}: replay does not show its still, four finished sessions`);
          if (later.pane !== replay.pane) problems.push(`${where(path)}: replay moves although it should stand still`);
        }
        runs++;
      }
      await context.close();
    }
  }

  // With scripts and motion the replay plays: the pane leaves the finished list within one round.
  const withReplay = [];
  {
    const page = await chrome.newPage({ viewport: { width: 1440, height: 900 } });
    for (const path of list) {
      await page.goto(server.url + path, { waitUntil: "load" });
      if (await page.locator(".sg-replay").count()) withReplay.push(path);
    }
    for (const path of withReplay) {
      await page.goto(server.url + path, { waitUntil: "load" });
      await page.locator(".sg-replay").scrollIntoViewIfNeeded();
      const first = await replayState(page);
      const moved = await page.waitForFunction(text => document.querySelector(".sg-replay__pane")?.textContent !== text, first.pane, { timeout: 15_000 }).then(() => true, () => false);
      if (!moved) problems.push(`${path} @1440px: replay does not play with scripts and motion on`);
    }
    await page.close();
  }

  const docs = docsPages(list);
  const page = await chrome.newPage();
  page.on("console", msg => { if (msg.type() === "error") problems.push(`search: console error: ${msg.text()}`); });
  for (const path of docs) {
    await page.goto(server.url + path);
    await page.keyboard.press("Tab");
    const first = await page.evaluate(() => document.activeElement?.classList.contains("sl-skip-link"));
    if (!first) problems.push(`${path}: the first Tab stop is not "Skip to content"`);
  }
  // On a short laptop screen the current page's link shows in the column without moving the page.
  const short = await chrome.newPage({ viewport: { width: 1024, height: 640 } });
  for (const path of docs) {
    await short.goto(server.url + path, { waitUntil: "load" });
    const seen = await short.evaluate(() => {
      const pane = document.querySelector(".sidebar-pane");
      const link = pane?.querySelector('[aria-current="page"]');
      if (!link) return "no current link";
      const r = link.getBoundingClientRect(), p = pane.getBoundingClientRect();
      if (scrollY !== 0) return "the page scrolled";
      return r.top >= p.top && r.bottom <= Math.min(p.bottom, innerHeight) ? "" : `link at y=${Math.round(r.top)}-${Math.round(r.bottom)}`;
    });
    if (seen) problems.push(`${path} @1024x640: sidebar does not show the current page: ${seen}`);
  }
  await short.close();
  await page.goto(server.url + "/docs/");
  await page.getByRole("button", { name: /search/i }).first().click();
  await page.locator("#starlight__search input").fill("ShipGang");
  const result = page.locator("#starlight__search .pagefind-ui__result-link").first();
  await result.waitFor({ timeout: 10_000 }).catch(() => problems.push("search: no result for ShipGang"));
  await page.locator("#starlight__search input").fill("permission");
  const excerpt = page.locator("#starlight__search .pagefind-ui__result-excerpt").first();
  await excerpt.waitFor({ timeout: 10_000 }).catch(() => problems.push("search: no result for permission"));
  const words = (await page.locator("#starlight__search .pagefind-ui__result-excerpt").allTextContents()).join(" ");
  if (/Download this page as/.test(words)) problems.push("search: excerpts include the Markdown link");
  if (/(^|\s)>\s/.test(words)) problems.push("search: excerpts show Markdown quote marks");
  await page.close();
  report("layout", problems, `${runs} page renders at ${WIDTHS.join("/")} px with scripts, with reduced motion and without scripts; ${withReplay.length} replay(s) played`);
} finally {
  await chrome?.close();
  server.stop();
}
