export const autoCLIs = ["agy", "codex", "grok", "muse", "opencode", "claude"] as const;
export type AutoCLI = typeof autoCLIs[number];
export const pairingCLIs: readonly string[] = autoCLIs.filter(cli => cli !== "claude");

export function orcaCli(agent: string) {
  if (agent === "antigravity") return "agy";
  if (agent === "opencode2") return "opencode";
  return agent;
}

export type InstructionTarget = {
  cli: AutoCLI;
  name: string;
  activation: string;
} & (
  | { path: string; reason?: never }
  | { path?: never; reason: string }
);

export type AutoAction = "enable" | "disable" | "update";
export type AutoRequest =
  | { op: "list" }
  | { op: "preview"; cli: AutoCLI; action: AutoAction }
  | { op: "apply"; cli: AutoCLI; action: AutoAction; token: string };

export type AutoRow = {
  cli: AutoCLI;
  name: string;
  activation: string;
  path?: string;
  state: "on" | "off" | "outdated" | "blocked" | "unsupported";
  reason?: string;
};

// Only the exact changed bytes (UTF-8), never the rest of the user's instructions.
export type AutoPreview = {
  op: "preview";
  cli: AutoCLI;
  action: AutoAction;
  path: string;
  activation: string;
  creates: boolean;
  added: string;
  removed: string;
  token: string;
};
export type AutoResult =
  | { op: "list"; rows: AutoRow[] }
  | AutoPreview
  | { op: "applied"; row: AutoRow; backup?: string }
  | { op: "unconfirmed"; recovery?: string }
  | { op: "error"; message: string; stale?: true };
