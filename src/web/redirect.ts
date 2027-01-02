import { createHash } from "node:crypto";
import { existsSync, readdirSync, rmSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";

const REDIRECT_MS = 3000;

// Keep the socket protocol (a URL) compatible. The path in the opener's argv cannot redeem it.
export function redirectPath(folder: string, url: string) {
  return join(folder, "open-" + createHash("sha256").update(url).digest("hex") + ".html");
}

export function redirect(folder: string, url: string) {
  const path = redirectPath(folder, url);
  const html = '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
    '<meta http-equiv="refresh" content="0;url=' + url + '"><title>ShipGang</title>' +
    '<a href="' + url + '">Open the board</a>';
  writeFileSync(path, html, { flag: "wx", mode: 0o600 });
  return () => {
    // An expired ticket stays invalid even if the folder went read-only. Retry on next startup.
    try { rmSync(path, { force: true }); } catch {}
  };
}

// No previous listener can still be using a file when the new one owns the socket.
export function clearRedirects(folder: string) {
  for (const name of readdirSync(folder)) {
    if (/^open-[a-f0-9]{64}\.html$/.test(name)) rmSync(join(folder, name), { force: true });
  }
}

// A confined browser can report success yet be unable to read a hidden folder.
export function redeemed(path: string) {
  return new Promise<boolean>(resolve => {
    if (!existsSync(path)) return resolve(true);
    const watcher = watch(path, () => { if (!existsSync(path)) finish(); });
    const timer = setTimeout(finish, REDIRECT_MS);
    function finish() {
      clearTimeout(timer);
      watcher.close();
      resolve(!existsSync(path));
    }
    watcher.once("error", finish);
    if (!existsSync(path)) finish();
  }).catch(() => !existsSync(path));
}
