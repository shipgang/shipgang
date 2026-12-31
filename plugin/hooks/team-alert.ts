import { atom, read, update, type EngineInterface, type Timer } from "claude-code";
import type { TeamSummary } from "../types";
import { getView } from "./state";
import { onBoard } from "./peers";
import { readStatus } from "./team-wire";

type Refresh = () => Promise<void>;
const INTERVAL_MS = 5000;
const MAX_DELAY_MS = 60_000;
const alert = atom({ plugin: "shipgang", key: "teamAlert" } as const,
  { enabled: false, unread: 0, attention: 0 }, { shape: "team-alert-1" });
let stopped = false;
let timer: Timer | undefined;
let notificationGeneration = 0;
let skip = 0;
let backoff = 1;
let checkingStatus = false;
let lastVersion = "";
// team_status has no review count. Never restore one from a persisted alert or a different revision.
let verified: TeamSummary | undefined;
const version = (c?: TeamSummary) => c ? [c.board, c.epoch, c.revision, c.latest, c.unread, c.presence, c.attention ?? 0].join(":") : "";

export async function teamAlert($: EngineInterface, current?: TeamSummary) {
  const value = await read($, alert);
  const reviews = value.enabled ? verifiedReviews(current) : undefined;
  return { ...value, attention: value.attention ?? 0, reviews };
}

export function verifiedReviews(current?: TeamSummary) {
  return verified === current ? verified?.reviews : undefined;
}

export function invalidateReviews() { verified = undefined; }

export function stopNotifications() {
  invalidateReviews();
  stopped = true;
  notificationGeneration++;
  timer?.cancel();
  timer = undefined;
  skip = 0;
  backoff = 1;
}

function schedule($: EngineInterface, refreshTeam: Refresh) {
  if (timer || stopped) return;
  timer = $.clock.every(INTERVAL_MS, async () => {
    if (checkingStatus || stopped) return;
    if (skip > 0) { skip--; return; }
    checkingStatus = true;
    const current = notificationGeneration;
    try {
      const value = await readStatus($);
      if (current !== notificationGeneration) return;
      backoff = 1;
      if (verified && (!value.enabled || verified.board !== value.board || verified.epoch !== value.epoch || verified.revision !== value.revision)) {
        verified = undefined;
        $.ui.invalidate("ui.render");
      }
      await save($, value.enabled, value.unread, value.attention);
      if (version(value.enabled ? value : undefined) !== lastVersion &&
        (await getView($)).shown && await onBoard($)) await refreshTeam();
    } catch {
      if (current === notificationGeneration) {
        if (verified) { invalidateReviews(); lastVersion = ""; $.ui.invalidate("ui.render"); }
        backoff = Math.min(MAX_DELAY_MS / INTERVAL_MS, backoff * 2);
        skip = backoff - 1;
      }
    } finally {
      checkingStatus = false;
    }
  });
}

async function save($: EngineInterface, enabled: boolean, unread: number, attention = 0) {
  if (!enabled) stopNotifications();
  const old = await teamAlert($);
  if (old.enabled !== enabled || old.unread !== unread || old.attention !== attention) await update($, alert, () => ({ enabled, unread, attention }));
}

export async function trackBoard($: EngineInterface, refreshTeam: Refresh, current?: TeamSummary) {
  notificationGeneration++;
  verified = current?.mode === "owner" && current.reviews !== undefined ? current : undefined;
  lastVersion = version(current);
  await save($, !!current, current?.unread ?? 0, current?.attention);
  if (current) { stopped = false; schedule($, refreshTeam); }
}

export async function resumeAlerts($: EngineInterface, refreshTeam: Refresh) {
  stopped = false;
  if ((await teamAlert($)).enabled) schedule($, refreshTeam);
}
