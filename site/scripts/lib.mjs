import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";
import { createServer } from "node:net";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("..", import.meta.url));
export const dist = join(root, "dist");
export const NOT_FOUND = "/this-address-does-not-exist/";

export async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

/** Every built page as the address it answers on, plus an unknown address for the 404 page. */
export async function pages() {
  const found = [];
  for await (const file of walk(dist)) {
    if (!file.endsWith(".html")) continue;
    const path = "/" + relative(dist, file).split(sep).join("/");
    if (path === "/404.html") continue;
    found.push(path.slice(0, -"index.html".length));
  }
  return [...found.sort(), NOT_FOUND];
}

export const docsPages = list => list.filter(path => path.startsWith("/docs/"));

const freePort = () => new Promise((resolve, reject) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  }).on("error", reject);
});

/** Serves dist through Wrangler's local Workers runtime, so headers, redirects and 404s match Cloudflare. */
export async function serve({ upstream } = {}) {
  const port = await freePort();
  const args = ["dev", "--port", String(port), "--ip", "127.0.0.1", "--log-level", "error"];
  if (upstream) args.push("--local-upstream", upstream);
  const child = spawn(join(root, "node_modules/.bin/wrangler"), args, {
    cwd: root, detached: true, stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
  });
  const url = `http://127.0.0.1:${port}`;
  const stop = () => { try { process.kill(-child.pid, "SIGTERM"); } catch {} };
  for (const started = Date.now(); Date.now() - started < 60_000;) {
    if (child.exitCode !== null) throw new Error("wrangler dev exited with " + child.exitCode);
    try {
      if ((await fetch(url + "/robots.txt")).ok) return { url, stop };
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  stop();
  throw new Error("wrangler dev did not answer within 60 s");
}

/** Installed Google Chrome by default; CHROME_PATH points at another build. */
export async function browser() {
  const { chromium } = await import("playwright-core");
  const path = process.env.CHROME_PATH;
  return chromium.launch(path ? { executablePath: path } : { channel: "chrome" });
}

export function report(name, problems, checked) {
  if (problems.length) {
    console.error(`${name}: ${problems.length} problem(s)\n` + problems.map(p => "  - " + p).join("\n"));
    process.exitCode = 1;
  } else {
    console.log(`${name}: ok (${checked})`);
  }
}
