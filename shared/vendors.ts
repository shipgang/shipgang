import type { CliCheck, VendorId } from "../types/index.d.ts";

export const vendors: VendorId[] = ["codex", "grok", "agy", "opencode", "pi", "muse"];
export const availability: Record<CliCheck["status"], string> = {
  found: "CLI found", missing: "Not on PATH", "npx-only": "npx only", "no-npx": "Needs npx",
  "node-version": "Needs Node 22.19+", custom: "Custom · unchecked", attached: "Attached · unchecked", unknown: "Unchecked",
};
