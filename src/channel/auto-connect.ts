import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { autoCLIs, type AutoRequest, type AutoResult } from "../../plugin/shared/auto-connect.ts";
import { autoPolicy, safeHelper } from "./auto-policy.ts";
import { instructionTargets } from "./instruction-targets.ts";
import { managedInstructions } from "./managed-instructions.ts";
import { isRecord } from "../../sdk/src/protocol.ts";

function request(value: unknown): AutoRequest | undefined {
  if (!isRecord(value)) return;
  const { op, action, token } = value;
  const keys = Object.keys(value).length;
  if (op === "list" && keys === 1) return { op };
  const cli = autoCLIs.find(id => id === value.cli);
  if (!cli || (action !== "enable" && action !== "disable" && action !== "update")) return;
  if (op === "preview" && keys === 3) return { op, cli, action };
  if (op === "apply" && keys === 4 && typeof token === "string" && token) return { op, cli, action, token };
}

export async function autoConnect(lines: AsyncIterable<unknown>): Promise<AutoResult> {
  let input: AutoRequest | undefined;
  const invalid = { op: "error", message: "Invalid Auto-connect request. Refresh Settings." } as const;
  // Do not apply the first of multiple concatenated requests.
  for await (const line of lines) {
    if (input) return invalid;
    input = request(line);
    if (!input) return invalid;
  }
  if (!input) return invalid;
  const home = homedir();
  const helper = fileURLToPath(new URL("../skills/live-chat/scripts/live.mjs", import.meta.url));
  // This path becomes literal Markdown and a single-quoted command argument.
  if (!safeHelper(helper) || await realpath(helper).catch(() => "") !== helper
    || !(await lstat(helper)).isFile()) {
    return { op: "error", message: "Auto-connect needs the installed live.mjs in a trusted path without links or special characters." };
  }
  const targets = await instructionTargets(home, process.env);
  return managedInstructions(home, targets, target => autoPolicy(helper, target.name), input);
}
