import { access, realpath, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, dirname } from "node:path";
import { launchPath } from "../acp/path.ts";
import { builtin, type AgentSpec } from "../config.ts";
import { vendors } from "../../plugin/shared/vendors.ts";
import type { CliCheck } from "../../plugin/types/index.d.ts";
import { isErrno } from "../platform/errno.ts";

const MAX_DIRS = 128;
const PI_MAJOR = 22;
const PI_MINOR = 19;

type Detection = "found" | "missing" | "unknown";
async function detect(dirs: string[], name: string): Promise<Detection> {
  for (const dir of dirs.slice(0, MAX_DIRS)) {
    const candidate = dir + "/" + name;
    try {
      const file = await stat(candidate);
      if (!file.isFile()) continue;
      await access(candidate, constants.X_OK);
      const target = await realpath(candidate);
      if ((file.mode | (await stat(dir)).mode | (await stat(dirname(target))).mode) & 2) return "unknown";
      return "found";
    } catch (e) {
      if (!isErrno(e, "ENOENT", "ENOTDIR", "EACCES")) return "unknown";
    }
  }
  return dirs.length > MAX_DIRS ? "unknown" : "missing";
}

// Only probe fixed names, never commands, URLs or environment overrides from a custom profile.
export async function inventory(agents: Record<string, AgentSpec>, path = process.env.PATH, node = process.versions.node) {
  const dirs = [...new Set(launchPath(path).split(delimiter))];
  const npx = detect(dirs, "npx");
  const [major, minor] = node.split(".").map(Number);
  // An agent refused for a bad agents.json entry is not configured, so it gets no check.
  const checks = await Promise.all(vendors.filter(agent => agents[agent]).map(async (agent): Promise<CliCheck> => {
    const spec = agents[agent];
    if (!builtin(agent, spec)) return { agent, status: spec?.url ? "attached" : "custom" };
    const status = await detect(dirs, agent);
    if (agent === "pi" && (major < PI_MAJOR || (major === PI_MAJOR && minor < PI_MINOR))) return { agent, status: "node-version" };
    if (spec.command === "npx") {
      const launcher = await npx;
      if (launcher !== "found") return { agent, status: launcher === "unknown" ? launcher : "no-npx" };
      if (status === "missing") return { agent, status: "npx-only" };
    }
    return { agent, status };
  }));
  return { checks, note: "PATH only, not login or operational readiness. Codex and Pi CLI files are hints only: npx may download separate adapters and runtimes." };
}
