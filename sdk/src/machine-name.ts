import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const SCUTIL_MS = 500;
const NAME_MAX = 32;

// Accents go first, so "Máy Của Tôi" is may-cua-toi rather than m-y-c-a-t-i.
const normalized = (raw: string) => raw.normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/g, "d").toLowerCase()
  .replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, NAME_MAX);

export const machineName = (raw: unknown) => normalized(typeof raw === "string" ? raw : "") || "machine";

export function givenMachineName(dir: string) {
  try {
    const given = readFileSync(join(dir, "name"), "utf8").trim();
    return given ? machineName(given) : undefined;
  } catch { return undefined; }
}

// DHCP can supply an address as the hostname. Check it before shortening a DNS name.
export function systemName(host: string, local = "") {
  for (const raw of [local, host]) {
    const value = raw.trim();
    if (!value || value.includes(":") || /^[\d.]+$/.test(value)) continue;
    const name = normalized(value.split(".")[0]!);
    if (name && name !== "localhost") return name;
  }
  return "machine";
}

export async function defaultMachineName() {
  let local = "";
  if (process.platform === "darwin") {
    try {
      const result = await promisify(execFile)("/usr/sbin/scutil", ["--get", "LocalHostName"], { timeout: SCUTIL_MS });
      local = result.stdout;
    } catch { /* unavailable: use the hostname */ }
  }
  return systemName(hostname(), local);
}
