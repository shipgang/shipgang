// A copied plugin has no node_modules; each CLI must be self-contained.
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

// Bundle minification strips licence headers; distribute third-party licences beside the bundles.
function writeNotices(metafile, file, bundled) {
  const dirs = new Set(Object.keys(metafile.inputs).map(input => input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1]).filter(Boolean));
  if (!dirs.size) return;
  const parts = [...dirs].map(dir => {
    const at = join(root, dir);
    const { name, version, license } = JSON.parse(readFileSync(join(at, "package.json"), "utf8"));
    const texts = readdirSync(at).filter(f => /^(licen[cs]e|copying|notice)(\.|$)/i.test(f)).sort();
    if (!texts.some(f => !/^notice/i.test(f))) throw new Error(`${name} has no licence file to ship with ${bundled}`);
    return { name, text: [`${name} ${version} (${license})`, ...texts.map(f => readFileSync(join(at, f), "utf8").trim())].join("\n\n") };
  }).sort((a, b) => (a.name < b.name ? -1 : 1));
  writeFileSync(file, `Third-party packages bundled into ${bundled}, with their licences.\n\n` + parts.map(p => "=".repeat(72) + "\n" + p.text).join("\n\n") + "\n");
}

export async function bundle(outdir) {
  const { metafile } = await build({
    entryPoints: { web: "src/web/main.ts", channel: "src/channel/main.ts", server: "src/index.ts", watch: "src/watch.ts", intent: "src/intent.ts", report: "src/report-native.ts", worker: "src/worker.ts", relay: "src/relay/main.ts", orca: "orca/worker.ts" },
    outdir,
    absWorkingDir: root,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    minify: true,
    legalComments: "none",
    // Some dependencies are CommonJS and call require() on Node built-ins.
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    logLevel: "warning",
    metafile: true,
  });
  writeNotices(metafile, join(outdir, "THIRD_PARTY_NOTICES.txt"), "the .mjs files in this directory");
  // The SDK package ships relay.mjs alone, so it needs the licences of what that one file bundles.
  const [, relay] = Object.entries(metafile.outputs).find(([path]) => basename(path) === "relay.mjs");
  writeNotices({ inputs: relay.inputs }, join(outdir, "relay.mjs.LICENSE.txt"), "relay.mjs");
}

export async function bundleMessage(outfile) {
  const { metafile } = await build({ absWorkingDir: root, entryPoints: ["src/message.ts"], bundle: true, platform: "node", format: "esm", target: "node22", minify: true, outfile, metafile: true });
  writeNotices(metafile, outfile + ".LICENSE.txt", "message.mjs");
}

export async function bundleLive(outfile) {
  const { metafile } = await build({ absWorkingDir: root, entryPoints: ["src/channel/live.ts"], bundle: true, platform: "node", format: "esm", target: "node22", minify: true, outfile, metafile: true,
    define: { "process.env.WS_NO_BUFFER_UTIL": '"1"', "process.env.WS_NO_UTF_8_VALIDATE": '"1"' },
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
  writeNotices(metafile, outfile + ".LICENSE.txt", "live.mjs");
}

/** The board page both doors serve: Orca's panel and /shipgang web. Readable, since it runs in a person's browser. */
export async function bundleBoard(outdir) {
  await build({ absWorkingDir: root, entryPoints: ["src/board/page/main.ts"], bundle: true, platform: "browser", format: "esm", target: "es2022", outfile: join(outdir, "board.js"), legalComments: "none", logLevel: "warning" });
  mkdirSync(outdir, { recursive: true });
  for (const f of ["index.html", "board.css"]) copyFileSync(join(root, "src/board/page", f), join(outdir, f));
}

if (process.argv[1] && process.argv[1] !== "-" && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  await bundle(process.argv[2] ?? join(root, "plugin/dist"));
  await bundleLive(process.argv[2] ? join(process.argv[2], "live.mjs") : join(root, "plugin/skills/live-chat/scripts/live.mjs"));
  await bundleMessage(process.argv[2] ? join(process.argv[2], "message.mjs") : join(root, "plugin/skills/relay-message/scripts/message.mjs"));
  await bundleBoard(join(process.argv[2] ?? join(root, "plugin/dist"), "board"));
}
