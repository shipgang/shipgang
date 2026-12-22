// Renders brand/social.html to public/social.png (1200 x 630). Run from site/: node brand/render-social.mjs
// The PNG must carry no text, date or EXIF chunk; check:private fails the build if it does.
import { chromium } from "playwright-core";

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
  await page.goto(new URL("./social.html", import.meta.url).href);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: new URL("../public/social.png", import.meta.url).pathname, type: "png" });
} finally {
  await browser.close();
}
