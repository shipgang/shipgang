import { randomUUID } from "node:crypto";
import { lstat, opendir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isOffer, matchCode, MAX_OFFERS, OFFER_MS, type PairOffer } from "../../plugin/shared/channel.ts";
import { directory } from "../messaging/registry.ts";
import { isErrno } from "../platform/errno.ts";

const PERMISSIONS = 0o7777;
const SCAN_LIMIT = 512;
const filename = (o: PairOffer) => ["pair", o.code, o.app, o.alias, o.pid, o.expires].join("!");

// Only public fields in an empty marker. Never open a file supplied by a client.
export async function advertise(dir: string, app: string, alias: string, code: string) {
  const offer = { app, alias, code, expires: Date.now() + OFFER_MS, pid: process.pid };
  if (!isOffer(offer)) throw new Error("Invalid app request");
  await directory(dir, true);
  const path = join(dir, filename(offer));
  await writeFile(path, "", { mode: 0o600, flag: "wx" });
  const cancel = async () => {
    clearTimeout(timer);
    if (await directory(dir)) await unlink(path).catch(() => undefined);
  };
  const timer = setTimeout(() => void cancel().catch(() => undefined), OFFER_MS).unref();
  return { match: matchCode(code), expires: offer.expires, cancel };
}

async function available(path: string, offer: PairOffer) {
  const info = await lstat(path).catch(() => undefined);
  if (!info?.isFile() || info.size || info.nlink !== 1 || info.uid !== process.geteuid!()
    || (info.mode & PERMISSIONS) !== 0o600) return false;
  const left = offer.expires - Date.now();
  if (left > 0 && left <= OFFER_MS) {
    try { process.kill(offer.pid, 0); return true; }
    catch (error) {
      if (!isErrno(error, "ESRCH")) return false;
    }
  }
  await unlink(path).catch(() => undefined);
  return false;
}

export async function discover(dir: string) {
  const offers: PairOffer[] = [];
  if (!await directory(dir)) return { offers };
  let scanned = 0;
  for await (const entry of await opendir(dir)) {
    if (++scanned > SCAN_LIMIT || offers.length === MAX_OFFERS) return { offers, truncated: true };
    if (!entry.name.startsWith("pair!")) continue;
    const [, code, app, alias, pid, expires] = entry.name.split("!");
    const offer = { app, alias, code, pid: Number(pid), expires: Number(expires) };
    if (isOffer(offer) && filename(offer) === entry.name && !offers.some(item => item.code === code)
      && await available(join(dir, entry.name), offer)) offers.push(offer);
  }
  return { offers };
}

// Exactly one session can consume this request, even when two panes show it.
export async function claim(dir: string, offer: PairOffer) {
  if (!isOffer(offer) || !await directory(dir)) return false;
  const path = join(dir, filename(offer));
  if (!await available(path, offer)) return false;
  // Move to a unique name: concurrent unlink can report two successes on macOS.
  const taken = join(dir, "claimed!" + randomUUID());
  try { await rename(path, taken); } catch { return false; }
  await unlink(taken).catch(() => undefined);
  return true;
}
