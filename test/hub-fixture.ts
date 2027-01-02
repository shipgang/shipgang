// A process of its own for each start: node hub-fixture.ts ensure|serve FOLDER VERSION BUILT [idle ms]
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ensure, serve } from "../src/platform/hub.ts";

const [op, folder, version, built, idle] = process.argv.slice(2);
const mine = { version: version!, built: Number(built) };
process.chdir(folder!);
if (op === "serve") {
  let stuck = false;
  const routes = { "/stick": () => { stuck = true; return {}; }, "/version": () => ({ version }), "/slow": async () => { await delay(400); return { version }; } };
  await serve(mine, (_hold, _leave, asked) => ({ routes: { ...routes, "/asked": () => ({ at: asked() }) }, close: () => stuck ? new Promise<void>(() => {}) : delay(200) }), idle ? Number(idle) : undefined);
  process.exit(0);
}
const hub = await ensure(mine, () => {
  spawn(process.execPath, [fileURLToPath(import.meta.url), "serve", folder!, version!, built!], { detached: true, stdio: "ignore", env: {} }).unref();
});
console.log(JSON.stringify(hub));
