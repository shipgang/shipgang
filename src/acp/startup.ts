import { basename } from "node:path";
import type { AgentSpec } from "../config.ts";

const hints = {
  permission: "CLI did not consistently advertise and confirm the selected permission mode. Review launch defaults. No fallback used.",
  auto: "agy did not offer Auto. Check the signed-in profile and OS sandbox support. No fallback used.",
  catalog: "agy returned incomplete or conflicting mode information. Refresh the CLI and check its Auto support. No fallback used.",
  socket: "Grok could not verify a runtime socket for sandboxing. Check socket links; use GROK_HOME, not a substitute OS home, for test profiles. No fallback used.",
  bubblewrap: "Grok sandbox startup failed. Check Bubblewrap and user namespace support on this host. No fallback used.",
};

// Raised before a CLI runs or as a fixed diagnostic, so its text is ShipGang's own and may reach the pane.
export class Refusal extends Error {}

// Only fixed diagnostics can cross the pane boundary, never CLI stderr or local paths.
export class StartupIssue extends Refusal {
  constructor(issue: keyof typeof hints) { super(hints[issue]); }
}

export function sandboxIssue(spec: AgentSpec, sandbox: string | undefined, tail: string[]) {
  if (!sandbox || spec.sandboxEnv !== "GROK_SANDBOX" || !spec.command || basename(spec.command) !== "grok") return;
  if (tail.some(line => line.includes("runtime-socket deny path") || line.includes("socket deny resolution failed"))) {
    return new StartupIssue("socket");
  }
  if (tail.some(line => /\b(?:bwrap|bubblewrap)\b/i.test(line) && /not found|not installed|denied|failed|missing|no permissions|not permitted|requires|unavailable|cannot|can't/i.test(line))) {
    return new StartupIssue("bubblewrap");
  }
}
