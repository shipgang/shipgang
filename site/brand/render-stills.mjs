// Draws the scenes of src/port/scene.js in Chrome and saves them as the pictures shown before, or without, scripts.
// Run from site/ after the scene changes: node brand/render-stills.mjs
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { pictureOnly } from "./webp.mjs";

const scene = "data:text/javascript;base64," + (await readFile(new URL("../src/port/scene.js", import.meta.url))).toString("base64");
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.setContent("<div><canvas></canvas></div>");
  // One picture per layout step of the scene; Scene.astro picks by viewport width and shows it at a whole-number scale.
  const widths = [390, 550, 760, 768, 900, 1024, 1200, 1440, 1680, 1920, 2560];
  for (const [kind, width] of ["port", "lighthouse"].flatMap(kind => widths.map(width => [kind, width]))) {
    const url = await page.evaluate(async ({ scene, kind, width }) => {
      const { drawScene } = await import(scene);
      const canvas = document.querySelector("canvas");
      // Two waiting requests, as in the still state of the replay: both crane lamps are lit.
      drawScene(canvas, kind, width)?.(0, 2);
      // Lossy on purpose: the lossless files are 200 to 480 kB each and this picture is the first large paint.
      return canvas.toDataURL("image/webp", 0.9);
    }, { scene, kind, width });
    await writeFile(new URL(`../src/assets/port/${kind}-${width}.webp`, import.meta.url), pictureOnly(Buffer.from(url.split(",")[1], "base64")));
  }
} finally {
  await browser.close();
}
