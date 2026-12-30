// Renders the pictures GitHub shows, from the built site and the brand files.
// The README's two go to ../assets. The repository's social picture and the organisation's avatar are uploaded by
// hand and not kept here: they go to the folder given as the argument, and are skipped without one.
// Run from site/ after a build: node brand/render-github.mjs [folder]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { browser, serve } from "../scripts/lib.mjs";
import { pictureOnly } from "./webp.mjs";

const here = path => fileURLToPath(new URL(path, import.meta.url));
const uploads = process.argv[2] && resolve(process.argv[2]);

// GitHub shows a README picture about 830 px wide. Both are 1600 px wide with terminal text of 21 px or more, so it
// still reads at 11 px there. Rounded, see-through corners sit on GitHub's light and dark pages alike.
const hero = `
  html, body { background: none !important; }
  .lp-hero { block-size: 1506px; padding: 0; overflow: clip; border-radius: 28px; background: var(--sg-sea); }
  .lp-hero::after { content: ""; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px #ffffff1f; }
  .lp-act { display: none; }
  .lp-scene--port { inset-block-start: -125px; }
  .lp-pitch { inset-block-start: 62px; inline-size: 1500px; }
  .lp-pitch h1 { font-size: 82px; }
  .lp-pitch h1 br { display: none; }
  .lp-lede { max-inline-size: none; margin-block-start: 14px; font-size: 26px; }
  .lp-show { inline-size: 1500px; margin-block-start: 348px; }
  .lp-show .sg-replay__under { margin-block-start: 14px; font-size: 21px; }
  .lp-show .sg-replay__steps { display: none; }
  .lp-show .sg-replay__stage { --pixel: 2px; }
  .lp-show .sg-replay__tag { font-size: 21px; }
`;
// The card's text is held at 17 px so the side notes clear the picture's edges; the room below is for the longest note.
const permission = `
  html { font-size: 18px; }
  html, body { background: none !important; }
  .lp-review { inline-size: 1280px; margin: 0; padding-block-start: 48px; overflow: clip; border-radius: 22px; background: var(--sg-sea); box-shadow: inset 0 0 0 1px #ffffff1f; }
  .lp-review .lp-hgroup { display: none; }
  .lp-review .sg-perm { padding-block-end: 92px; }
  .lp-review .sg-perm__figure { --fs: 17px; }
  .lp-review .sg-perm__notes b { font-size: 19px; }
  .lp-review .sg-perm__cap { font-size: 17px; }
`;

const chrome = await browser();
try {
  const blank = await chrome.newPage();
  /** Lossy WebP, as for the scene pictures: a lossless hero is several times the size. */
  const webp = async png => {
    const url = await blank.evaluate(async png => {
      const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
      const canvas = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height });
      canvas.getContext("2d").drawImage(bitmap, 0, 0);
      return canvas.toDataURL("image/webp", 0.9);
    }, png.toString("base64"));
    return pictureOnly(Buffer.from(url.split(",")[1], "base64"));
  };

  const site = await serve();
  try {
    await mkdir(here("../../assets/"), { recursive: true });
    for (const shot of [
      { file: "readme-hero.webp", keep: ".lp-hero", css: hero, width: 1600, scale: 1 },
      { file: "readme-permission.webp", keep: ".lp-review", css: permission, width: 1280, scale: 1.25 },
    ]) {
      // Reduced motion gives the still frame of the replay: the answer, with four sessions done. The page's own policy
      // would refuse the style sheet added here.
      const context = await chrome.newContext({
        viewport: { width: shot.width, height: 900 }, deviceScaleFactor: shot.scale, reducedMotion: "reduce", bypassCSP: true,
      });
      const page = await context.newPage();
      await page.goto(site.url, { waitUntil: "networkidle" });
      await page.addStyleTag({ content: shot.css });
      await page.evaluate(async keep => {
        const kept = document.querySelector(keep);
        for (const el of document.body.querySelectorAll("*")) {
          if (!el.contains(kept) && !kept.contains(el)) el.style.display = "none";
        }
        await document.fonts.ready;
        await Promise.all([...kept.querySelectorAll("img")].map(img => img.decode()));
      }, shot.keep);
      const png = await page.locator(shot.keep).screenshot({ omitBackground: true });
      await writeFile(here("../../assets/" + shot.file), await webp(png));
      await context.close();
    }
  } finally {
    site.stop();
  }

  if (uploads) {
    await mkdir(uploads, { recursive: true });
    // The site's social picture at GitHub's size, 1280 x 640, with the port drawn for that width.
    const scene = "data:text/javascript;base64," + (await readFile(here("../src/port/scene.js"))).toString("base64");
    const social = await chrome.newPage({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 1 });
    await social.goto(new URL("./social.html", import.meta.url).href);
    await social.addStyleTag({ content: "body { width: 1280px; height: 640px; } .harbour { width: 1280px; }" });
    await social.evaluate(async scene => {
      const { drawScene } = await import(scene);
      const canvas = document.createElement("canvas");
      drawScene(canvas, "port", 1280)?.(0, 2);
      const harbour = document.querySelector(".harbour");
      harbour.src = canvas.toDataURL("image/png");
      await harbour.decode();
      await document.fonts.ready;
    }, scene);
    await social.screenshot({ path: resolve(uploads, "social-1280x640.png"), type: "png" });

    const mark = "data:image/svg+xml;base64," + (await readFile(here("../public/favicon.svg"))).toString("base64");
    const avatar = await chrome.newPage({ viewport: { width: 512, height: 512 }, deviceScaleFactor: 1 });
    await avatar.setContent(
      `<body style="margin:0;height:100vh;display:grid;place-items:center;background:radial-gradient(circle at 50% 46%,#12282c,#050f12 72%)">` +
      `<img src="${mark}" width="330" height="330" alt=""></body>`,
    );
    await avatar.locator("img").evaluate(img => img.decode());
    await avatar.screenshot({ path: resolve(uploads, "avatar-512.png"), type: "png" });
  }
} finally {
  await chrome.close();
}
