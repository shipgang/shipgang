import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { permissionLabel, permissions } from "../../plugin/shared/access.ts";
import type { LaunchAccess } from "../../plugin/types/index.d.ts";
import { SHIPGANG_HOME, builtin, resolveSandbox, type AgentSpec } from "../config.ts";
import { lockDirectory } from "../platform/lock.ts";

const MAX_BYTES = 4096;
const MASK = 0o777;
const DIR = 0o700;
const FILE = 0o600;
const folder = join(SHIPGANG_HOME, "access");
const path = join(folder, "defaults.json");
const choice = z.strictObject({ permission: z.string(), sandbox: z.string().optional() });
const schema = z.strictObject({ version: z.literal(1), revision: z.uuid(), agents: z.record(z.string(), choice) });
type Values = z.infer<typeof schema>["agents"];
type Snapshot = { key: string; agents: Values; invalid?: true };
const invalid = { key: "invalid", agents: {}, invalid: true } as const;

function directory() {
  const stat = lstatSync(folder, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.uid !== process.geteuid!() || (stat.mode & MASK) !== DIR) throw new Error();
  return true;
}

function read(): Snapshot {
  try {
    if (!directory() || !lstatSync(path, { throwIfNoEntry: false })) return { key: "empty", agents: {} };
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.geteuid!() || (stat.mode & MASK) !== FILE || stat.size > MAX_BYTES) return invalid;
      const raw = readFileSync(fd, "utf8");
      const { agents } = schema.parse(JSON.parse(raw));
      for (const [agent, entry] of Object.entries(agents)) {
        if (!permissionLabel(agent, entry.permission) || (agent === "grok"
          ? !["workspace", "read-only", "strict", "off"].includes(entry.sandbox ?? "") : entry.sandbox !== undefined)) return invalid;
      }
      return { key: createHash("sha256").update(raw).digest("hex"), agents };
    } finally { closeSync(fd); }
  } catch { return invalid; }
}

function configurable(agent: string, spec: AgentSpec) {
  return builtin(agent, spec) && permissions(agent).length > 0;
}

export function access(agent: string, spec: AgentSpec, defaults: Snapshot, input: LaunchAccess = {}) {
  if (!configurable(agent, spec)) {
    if (input.permission !== undefined) throw new Error("This profile controls its own permissions");
    return { spec, permission: undefined };
  }
  if (defaults.invalid) throw new Error("Check private access/defaults.json before launching");
  const saved = defaults.agents[agent];
  const permission = input.permission ?? saved?.permission ?? spec.mode ?? "auto";
  const policy = permissionLabel(agent, permission);
  if (!policy) throw new Error("Invalid permission profile");
  const defaultSandbox = resolveSandbox(agent, spec, input.sandbox || saved?.sandbox);
  const profile: AgentSpec = { ...spec, permissionsLabel: policy, defaultSandbox };
  if (agent === "grok") {
    profile.sessionMeta = permission === "always-approve" ? { yoloMode: true } : { autoMode: true };
  } else {
    profile.mode = permission;
    if (agent === "agy" && permission !== "auto") profile.args = ["acp"];
  }
  return { spec: profile, permission };
}

// Serialize edits across local MCP processes and reject a form based on an older file.
export class Defaults {
  snapshot = read();

  refresh() {
    this.snapshot = read();
    return this.snapshot;
  }

  async save(key: string, agent: string, spec: AgentSpec, value: Values[string]) {
    if (!configurable(agent, spec) || (agent === "grok" ? !value.sandbox : value.sandbox !== undefined)) throw new Error("Invalid launch profile.");
    access(agent, spec, this.snapshot, value);
    try {
      if (!directory()) mkdirSync(folder, { recursive: true, mode: DIR });
      if (!directory()) throw new Error();
      const lock = await lockDirectory(folder);
      try {
        const current = this.refresh();
        if (current.invalid || current.key !== key) throw new Error();
        const revision = randomUUID();
        const tmp = join(folder, revision);
        const data = { version: 1, revision, agents: { ...current.agents, [agent]: value } };
        const fd = openSync(tmp, "wx", FILE);
        try {
          try { writeFileSync(fd, JSON.stringify(data)); fsyncSync(fd); }
          finally { closeSync(fd); }
          renameSync(tmp, path);
        } catch (error) { unlinkSync(tmp); throw error; }
        if (this.refresh().invalid) throw new Error();
      } finally { await lock.close(); }
    } catch { throw new Error("Access defaults changed or unavailable. Refresh before saving again."); }
  }
}
