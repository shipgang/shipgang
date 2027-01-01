import type { AgentRow } from "../types";
import { ink } from "./appearance";

export const PANE = "shipgang";
export const SERVER = "plugin:shipgang:shipgang";
const ID_SUFFIX = 8;
export const active = (r: AgentRow) => r.status === "running" || r.status === "needs_input";
export const short = (r: AgentRow) => r.id.replace(/-/g, "").slice(-ID_SUFFIX);
export const clean = (s: string) => s.replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, " ").trim();

export function isAsk(row: AgentRow) {
  const kind = row.requestKind ?? row.pending?.kind;
  return !!row.instance && row.origin !== "team" && row.status === "needs_input"
    && (kind === "permission" || kind === "question" && !row.accessWarning);
}

// A normalized label can name a different worktree. Keep quoted paths reversible even at line wraps.
const HEX = 16;
export function quotedPath(path: string) {
  return JSON.stringify(path).replace(/ {2,}|(?! )[\p{Cc}\p{Z}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, value =>
    value.split("").map(unit => "\\u" + unit.charCodeAt(0).toString(HEX).padStart(4, "0")).join(""));
}

export function badge(r: AgentRow) {
  if (r.status === "needs_input") return { text: "? Needs input", color: "warning", rank: 0 };
  if (r.status === "closed") return { text: "Closed", color: "inactive", rank: 4 };
  if (r.status === "lost") return { text: "× Lost", color: "error", rank: 1 };
  if (r.status === "running") return { text: "● Running", color: ink.running, rank: 2 };
  if (r.status === "failed" || r.stop === "error") return { text: "× Failed", color: "error", rank: 1 };
  if (r.stop === "cancelled") return { text: "– Cancelled", color: "inactive", rank: 3 };
  if (r.stop && r.stop !== "end_turn") return { text: "! " + clean(r.stop).replace(/_/g, " "), color: "warning", rank: 1 };
  if (r.stop) return { text: "✓ Done", color: "success", rank: 3 };
  return { text: "○ Idle", color: "inactive", rank: 4 };
}

export function duration(s: number) {
  if (s < 60) return s + "s";
  const mins = Math.floor(s / 60);
  return mins < 60 ? mins + "m " + (s % 60) + "s" : Math.floor(mins / 60) + "h " + (mins % 60) + "m";
}
