// axe (WCAG 2.2 A/AA and best practices) on every page in light and dark.
import { AxeBuilder } from "@axe-core/playwright";
import { browser, pages, report, serve } from "./lib.mjs";

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];
const server = await serve();
const chrome = await browser();
const problems = [];
let runs = 0;
try {
  const list = await pages();
  for (const colorScheme of ["light", "dark"]) {
    const context = await chrome.newContext({ colorScheme, viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    for (const path of list) {
      await page.goto(server.url + path);
      const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
      for (const v of violations) {
        problems.push(`${path} ${colorScheme}: ${v.id} (${v.impact}) ${v.help} → ${v.nodes.slice(0, 3).map(n => n.target.join(" ")).join(", ")}`);
      }
      runs++;
    }
    await context.close();
  }
  report("a11y", problems, `${runs} page checks`);
} finally {
  await chrome.close();
  server.stop();
}
