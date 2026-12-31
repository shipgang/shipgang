import type { EngineInterface } from "claude-code";
import type { TeamSnapshot } from "../types";

// Expiry alone does not change the journal cursor.
export function claimExpiry($: EngineInterface, page: TeamSnapshot, now: number, refresh: () => Promise<void>) {
  let next = Infinity;
  for (const row of page.claims ?? []) {
    if (row.expires <= now) row.stale = true;
    if (!row.stale) next = Math.min(next, row.expires);
  }
  if (Number.isFinite(next)) return $.clock.after(next - now, refresh);
}
