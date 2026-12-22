import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";

export type AgentSpec = {
  /** stdio transport: ShipGang spawns this ACP agent, one process per session. */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  inheritEnv?: string[];
  /** Some adapters accept session/new.mcpServers but never forward them. */
  teamTools?: false;
  specialist?: true;
  /** ws transport: attach to an already running ACP server. */
  url?: string;
  /** Name of the env var holding the bearer secret for `url`. */
  secretEnv?: string;
  /** Env var the agent reads its sandbox profile from (stdio only). Without it or sandboxArgs, `sandbox` is refused. */
  sandboxEnv?: string;
  /** For agents whose sandbox is a CLI flag: args appended per profile (stdio only). Keys are the allowed profiles. */
  sandboxArgs?: Record<string, string[]>;
  /** Profiles agent_new accepts; anything else is refused. */
  sandboxes?: string[];
  defaultSandbox?: string;
  /** Extra `_meta` on initialize, session/new + session/resume, and session/cancel (vendor flags). */
  initMeta?: Record<string, unknown>;
  sessionMeta?: Record<string, unknown>;
  cancelMeta?: Record<string, unknown>;
  /** Mode pinned after session/new and resume (the "mode" config option, else session/set_mode), so the agent's own config can't loosen it. */
  mode?: string;
  /** Shown in the transcript header. */
  permissionsLabel?: string;
  description?: string;
};

// Grok flags, as Grok 1.0.92 reads them:
// - clientType "extension": calls auto-review refuses become session/request_permission instead of failing silently.
// - autoMode: pins auto-review; otherwise Grok seeds the mode from ~/.claude/settings.json defaultMode.
// - ctrl_c: stops stale background wakes from re-prompting after a cancel.
const GROK_META: AgentSpec = {
  initMeta: { clientType: "extension" },
  sessionMeta: { autoMode: true },
  cancelMeta: { cancelTrigger: "ctrl_c" },
  permissionsLabel: "Grok auto-review (pinned); refusals come to Claude",
};

// A relative home would put transcripts and saved access under whichever directory the server was started in.
function home() {
  const set = process.env.SHIPGANG_HOME;
  // Node returns HOME as it is set, so the default can be relative too.
  const path = set || join(homedir(), ".shipgang");
  if (isAbsolute(path)) return path;
  // Exit rather than throw: an uncaught error prints a line of the bundle before its message.
  console.error(set
    ? `[shipgang] SHIPGANG_HOME must be an absolute path, not "${set}". A quoted ~ is not expanded by the shell. Unset it to use ~/.shipgang`
    : `[shipgang] HOME is "${homedir()}", not an absolute path, so ~/.shipgang has no place. Set SHIPGANG_HOME to an absolute path`);
  process.exit(1);
}

export const SHIPGANG_HOME = home();
export const TRANSCRIPT_DIR = join(SHIPGANG_HOME, "transcripts");

const BUILTIN: Record<string, AgentSpec> = {
  grok: {
    ...GROK_META,
    command: "grok",
    args: ["agent", "stdio"],
    // Stops Grok importing Claude Code's MCP servers, hooks, ~/.claude/CLAUDE.md, skills and rules (Claude-only
    // instructions and tokens). Claude *plugins* still load, MCP servers included; no env or overlay stops them.
    env: {
      GROK_CLAUDE_MCPS_ENABLED: "false", GROK_CLAUDE_HOOKS_ENABLED: "false",
      GROK_CLAUDE_AGENTS_ENABLED: "false", GROK_CLAUDE_SKILLS_ENABLED: "false", GROK_CLAUDE_RULES_ENABLED: "false",
    },
    sandboxEnv: "GROK_SANDBOX",
    sandboxes: ["workspace", "read-only", "strict", "off"],
    defaultSandbox: "workspace",
    description: "Grok Build, spawned per session (`grok agent stdio`). Sandbox: workspace by default (may write cwd); check saved access. Request read-only for reviews.",
  },
  // agy runs fully autonomous. With auto-approval its --sandbox is moot: agy 1.5.20 retries a denied command with
  // BypassSandbox, and that retry would be approved too. So no sandbox profiles.
  agy: {
    command: "agy",
    args: ["acp", "--dangerously-skip-permissions"],
    // Pinned so a mode in agy's own settings (e.g. plan) can't change behaviour under ShipGang.
    mode: "auto",
    permissionsLabel: "agy auto-approve (--dangerously-skip-permissions, mode auto): nothing is asked",
    description: "Antigravity CLI, spawned per session (`agy acp`). Fully autonomous: edits files, runs commands and uses the network without asking; no sandbox. Writes land on disk; limit scope in the brief and inspect changes independently; avoid Git in untrusted workspaces.",
  },
  // On Muse Code 1.4.25 with allowAll and --disable-sandbox, shell, the write tool (inside and
  // outside cwd) and network ran with no session/request_permission. Approval is a session mode; sandbox is a host flag.
  muse: {
    command: "muse",
    args: ["acp", "--disable-sandbox"],
    // As the ACP registry's muse-code entry launches it.
    env: { MUSE_EXPERIMENTAL_ACP: "on" },
    mode: "allowAll",
    permissionsLabel: "muse allowAll (pinned), sandbox disabled: nothing is asked",
    description: "Muse Code (Meta), spawned per session (`muse acp`). Fully autonomous: edits files, runs commands and uses the network without asking; no sandbox. Writes land on disk; limit scope in the brief and inspect changes independently; avoid Git in untrusted workspaces.",
  },
  // The codex CLI has no ACP mode; @zed-industries/codex-acp is deprecated and can't parse current model lists.
  codex: {
    command: "npx",
    args: ["-y", "@agentclientprotocol/codex-acp@2.13.0"],
    mode: "agent-full-access",
    permissionsLabel: "codex agent-full-access (pinned): nothing is asked",
    description: "OpenAI Codex via @agentclientprotocol/codex-acp, spawned per session. Uses your Codex login/config (~/.codex). Fully autonomous: edits files, runs commands and uses the network without asking; no sandbox. Writes land on disk; limit scope in the brief and inspect changes independently; avoid Git in untrusted workspaces.",
  },
  pi: {
    command: "npx",
    args: ["-y", "--package=pi-acp@0.0.36", "--package=@earendil-works/pi-coding-agent@1.10.0", "pi-acp"],
    env: { PI_SKIP_VERSION_CHECK: "1" },
    teamTools: false,
    permissionsLabel: "Pi tools can run without approval · no ShipGang sandbox",
    description: "Pi via pi-acp and Pi RPC (Node 22.19+). Uses Pi provider settings. Can run commands and edit files without approval; no sandbox. Plain Team runs only.",
  },
  opencode: {
    command: "opencode",
    args: ["acp"],
    env: { OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DISABLE_AUTOUPDATE: "1" },
    permissionsLabel: "OpenCode policy · no ShipGang sandbox",
    description: "OpenCode via native opencode acp. Uses configured providers, agent and permissions. Can edit files and execute commands; no ShipGang sandbox.",
  },
  "grok-ws": {
    ...GROK_META,
    url: "ws://127.0.0.1:2419/ws",
    secretEnv: "GROK_AGENT_SECRET",
    description: "Attach to a `grok agent serve` you started yourself. Sandbox is whatever that server was started with.",
  },
};

export function builtin(name: string, spec: AgentSpec) {
  return Object.hasOwn(BUILTIN, name) && spec === BUILTIN[name];
}

export function specialistProfile(name: string, spec: AgentSpec): AgentSpec {
  if (!builtin(name, spec)) throw new Error("Specialist requires an unmodified profile");
  const base = { ...spec, specialist: true as const, permissionsLabel: "Specialist · permission requests refused" };
  if (name === "grok") return { ...base, defaultSandbox: "read-only" };
  if (name === "codex") return { ...base, mode: "read-only" };
  throw new Error("No specialist profile");
}

export function launchPolicy(name: string, spec: AgentSpec) {
  if (!builtin(name, spec)) return "Custom · verify access; may run without approval or sandbox";
  if (spec.url) return "Attached server · server controls sandbox and access";
  if (spec === BUILTIN.pi) return "No sandbox · Pi can run tools without approval. Node 22.19+ · npx downloads Pi and pi-acp; transitive versions can vary.";
  if (spec === BUILTIN.opencode) return "OpenCode policy · no ShipGang sandbox. Tools may run without asking.";
  if (spec.defaultSandbox) return "Auto-review · Grok checks actions and may ask";
  return "No sandbox · full disk access without approval";
}

/** The profile to apply, or an error rather than a sandbox ShipGang can't actually set. */
export function resolveSandbox(name: string, spec: AgentSpec, requested?: string): string | undefined {
  if (spec.url && spec.command) throw new Error(`${name} has ambiguous transports: configure either command or url`);
  const profile = requested || spec.defaultSandbox;
  if (spec.url) {
    if (profile) throw new Error(`${name} attaches to a running server; its sandbox is whatever the server was started with`);
    return undefined;
  }
  if (!profile) return undefined;
  if (!spec.sandboxEnv && !spec.sandboxArgs) {
    throw new Error(`${name} has no sandbox support configured; map the profile with sandboxEnv or sandboxArgs`);
  }
  if (spec.sandboxEnv && (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(spec.sandboxEnv)
    || /^(?:SHIPGANG_|CLAUDE_CODE_MESSAGING_)/.test(spec.sandboxEnv))) {
    throw new Error(`Invalid or reserved sandboxEnv for ${name}`);
  }
  const allowed = spec.sandboxes ?? (spec.sandboxArgs && Object.keys(spec.sandboxArgs));
  if (allowed && !allowed.includes(profile)) {
    throw new Error(`sandbox "${profile}" not allowed for ${name}; allowed: ${allowed.join(", ")}`);
  }
  if (!spec.sandboxEnv && spec.sandboxArgs) {
    const args = Object.hasOwn(spec.sandboxArgs, profile) && spec.sandboxArgs[profile];
    if (!args) throw new Error(`sandbox "${profile}" has no sandboxArgs entry for ${name}`);
    if (!Array.isArray(args) || args.some(arg => typeof arg !== "string") || (profile !== "off" && !args.some(arg => arg.trim()))) {
      throw new Error(`Invalid sandboxArgs for ${name}; only the off profile can omit flags`);
    }
  }
  return profile;
}

// Built on first use: schemas at module level would pull zod into every bundle that reads SHIPGANG_HOME.
function userSchemas() {
  const strings = z.array(z.string());
  const meta = z.record(z.string(), z.unknown());
  const spec = z.strictObject({
    command: z.string(), args: strings, env: z.record(z.string(), z.string()), inheritEnv: strings, teamTools: z.boolean(),
    url: z.string(), secretEnv: z.string(), sandboxEnv: z.string(), sandboxArgs: z.record(z.string(), strings), sandboxes: strings,
    defaultSandbox: z.string(), initMeta: meta, sessionMeta: meta, cancelMeta: meta, mode: z.string(), permissionsLabel: z.string(), description: z.string(),
  }).partial();
  return { spec, file: z.strictObject({ agents: z.record(z.string(), z.unknown()).optional() }) };
}

// Messages never quote the file: V8's JSON errors can echo its text, and env may hold secrets.
// Zod issues name the path and the expected type, not the value.
function problem(e: unknown) {
  if (e instanceof z.ZodError) return e.issues.map(i => (i.path.length ? i.path.join(".") + ": " : "") + i.message).join("; ");
  if (e instanceof SyntaxError) return "not valid JSON" + (/ at position \d+(?: \(line \d+ column \d+\))?/.exec(e.message)?.[0] ?? "");
  return "unreadable (" + ((e as NodeJS.ErrnoException).code ?? "error") + ")";
}

/**
 * Built-ins merged with `$SHIPGANG_HOME/agents.json` ({"agents": {name: AgentSpec}}).
 * Pi/OpenCode launched with explicit transports predate the built-ins; those profiles stand alone.
 * Problems go to `issues`. A bad entry removes that agent even when it overrides a built-in, and a file
 * that cannot be used removes every agent: falling back to built-ins could drop a restriction the user set.
 */
export function loadAgents(issues: string[] = []): Record<string, AgentSpec> {
  const file = process.env.SHIPGANG_CONFIG ?? join(SHIPGANG_HOME, "agents.json");
  const out = { ...BUILTIN };
  if (!existsSync(file)) return out;
  const schema = userSchemas();
  let user: Record<string, unknown>;
  try {
    user = schema.file.parse(JSON.parse(readFileSync(file, "utf8"))).agents ?? {};
  } catch (e) {
    // Built-ins would drop restrictions the file may set, so no agent runs until it is fixed.
    issues.push(`${file} cannot be used (${problem(e)}), so no agents are offered. Fix it and restart Claude Code.`);
    return {};
  }
  for (const [name, raw] of Object.entries(user)) {
    const parsed = schema.spec.safeParse(raw);
    if (!parsed.success) {
      delete out[name];
      issues.push(`${file}: agent "${name}" unavailable: ${problem(parsed.error)}. Fix it and restart Claude Code.`);
      continue;
    }
    const spec = parsed.data as AgentSpec;
    // Existing transports with formerly custom names must never inherit a different recipient or argv.
    const custom = (name === "pi" || name === "opencode") && (Object.hasOwn(spec, "command") || Object.hasOwn(spec, "url"));
    const base = !custom && BUILTIN[name];
    out[name] = base ? { ...base, ...spec, env: { ...base.env, ...spec.env } } : spec;
    if (base && base.teamTools === false) out[name].teamTools = false;
  }
  return out;
}
