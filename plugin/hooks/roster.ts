import type { AgentRow, MapNode, View } from "../types";
import { short } from "./model";
import { summary } from "./map-data";

export type Member = MapNode & { source: "Claude" | "ACP" | "Board"; row?: AgentRow };
function session(row: AgentRow): Member {
  const state = row.accessWarning ? "blocked" : row.status !== "done" ? row.status : !row.stop ? "idle"
    : row.stop === "end_turn" ? "completed" : row.stop === "cancelled" ? "killed" : "failed";
  const detail = [row.alias && row.agent, row.specialist && "Restricted", row.telemetry?.model].filter(Boolean).join(" · ");
  return { key: "acp:" + (row.instance || row.id), source: "ACP", row, state, detail,
    name: (row.alias || row.agent) + " · " + summary(short(row)) };
}

export function roster(view: View): Member[] {
  return [
    ...(view.graph?.native ?? []).map(n => ({ ...n, source: "Claude" as const })),
    ...view.rows.map(session),
    ...(view.graph?.workers ?? []).map(n => ({ ...n, source: "Board" as const })),
  ];
}

export function attention(m: Member) {
  return !m.reported && ["needs_input", "blocked", "failed", "lost", "quarantined", "unavailable", "offline"].includes(m.state);
}

export function title(m: Member) { return m.name.split(" · ")[0]; }
