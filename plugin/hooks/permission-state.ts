import { atom, read, update, type EngineInterface } from "claude-code";
import type { AgentRow, StopReceipt } from "../types";

const stops = atom({ plugin: "shipgang", key: "permissionStops" } as const,
  {} as Record<string, StopReceipt>, { shape: "permission-stops-1" });
const LIMIT = 64;
const REVIEW_MS = 300_000;
export { ALLOW_DWELL_MS } from "../shared/limits";

// Consent is deliberately transient. A return to identical geometry must not resurrect it.
type Review = { fingerprint: string; page: number; at: number; expires: number; expired?: boolean };
let current: Review | undefined;
let team: (Review & { token: string }) | undefined;
export function leaveTeamPermission() { team = undefined; }
export function leaveAgentPermission() { current = undefined; }
export function leavePermission() { leaveAgentPermission(); leaveTeamPermission(); }

export function beginTeamPermission(fingerprint: string) {
  team = { fingerprint, token: crypto.randomUUID(), page: 0, at: 0, expires: 0 };
  return team.token;
}

export function teamPermissionFrame(token: string | undefined, fingerprint: string, now: number) {
  if (!team || team.token !== token || team.fingerprint !== fingerprint || (team.expires && now >= team.expires)) {
    leaveTeamPermission();
    return;
  }
  if (!team.expires || team.at === Infinity) team = { ...team, at: now, expires: team.expires || now + REVIEW_MS };
  return team;
}

export function teamVisible(frame: Review, now: number, safety = false) {
  return frame === team && (safety || now < frame.expires);
}

export function teamStep(frame: Review, page: number) {
  if (team !== frame) return false;
  team = { ...team, page, at: Infinity };
  return true;
}
export function permissionFrame(fingerprint: string, now: number) {
  if (!current || current.fingerprint !== fingerprint || now >= current.expires) {
    const expired = current?.fingerprint === fingerprint;
    current = { fingerprint, page: -1, at: now, expires: now + REVIEW_MS, expired };
  }
  return current;
}
export function visible(frame: Review, now: number, safety = false) {
  return frame === current && (safety || now < frame.expires);
}
export function advance(frame: Review, now: number, page: number) {
  if (!visible(frame, now)) return false;
  current = { ...frame, at: now, page, expired: false };
  return true;
}

export function stopKey(row: AgentRow) {
  return JSON.stringify([row.id, row.instance, row.pending?.id ?? null, row.pending ? null : row.revision]);
}
export async function stopReceipt($: EngineInterface, key: string) { return (await read($, stops))[key]; }
export async function saveStop($: EngineInterface, key: string, before: StopReceipt | undefined, state: StopReceipt["state"]) {
  const token = crypto.randomUUID();
  const at = await $.clock.now();
  const after = await update($, stops, all => {
    if (all[key]?.token !== before?.token) return all;
    const entries = Object.entries(all).filter(([id]) => id !== key);
    if (entries.length >= LIMIT) {
      const i = entries.findIndex(([, value]) => value.state === "refused");
      if (i < 0) return all;
      entries.splice(i, 1);
    }
    return { ...Object.fromEntries(entries), [key]: { state, token, at } };
  });
  return after[key]?.token === token ? after[key] : undefined;
}
// Only a healthy manager snapshot can retire closed sessions or superseded requests.
export async function reconcileStops($: EngineInterface, rows: AgentRow[]) {
  const all = await read($, stops);
  if (!Object.keys(all).length) return;
  const live = new Map(rows.map(row => [row.instance, row]));
  const retired = Object.keys(all).filter(key => {
    if (all[key]?.state === "stopping") return false;
    const [, instance] = JSON.parse(key);
    const row = live.get(instance);
    return !row || (row.revision && stopKey(row) !== key) || !["needs_input", "running"].includes(row.status);
  });
  if (retired.length) await update($, stops, latest => {
    const next = { ...latest };
    for (const key of retired) if (next[key]?.token === all[key]?.token) delete next[key];
    return next;
  });
}

export function recoverStops($: EngineInterface) {
  leavePermission();
  return update($, stops, all => Object.fromEntries(Object.entries(all).map(([key, r]) => [key,
    r.state === "stopping" || r.state === "retry" ? { state: "unknown" as const, token: crypto.randomUUID() } : r])));
}
