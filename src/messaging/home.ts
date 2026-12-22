import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

const OTHER_WRITE = 0o022;

export function trustedParent(parent: string, canonical: string) {
  if (parent === canonical) return true;
  if (process.platform === "darwin" && /^\/(tmp|var)(\/|$)/.test(parent) && canonical === "/private" + parent) return true;
  // Only HOME may be an alias. Links below it must still fail the canonical path check.
  const home = resolve(homedir());
  if (parent !== home && !parent.startsWith(home + "/")) return false;
  const target = realpathSync.native(home);
  const stat = lstatSync(target);
  return stat.isDirectory() && stat.uid === process.geteuid!() && !(stat.mode & OTHER_WRITE)
    && canonical === target + parent.slice(home.length);
}
