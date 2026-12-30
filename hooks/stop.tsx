import type { EngineInterface, RenderInput } from "claude-code";
import type { AgentRow, StopReceipt } from "../types";
import { refresh, refreshSnapshot } from "./activity";
import { cancelFromPane } from "./manage";
import { active, clean, short } from "./model";
import { location } from "./peers";
import { ALLOW_DWELL_MS, leavePermission, reconcileStops, saveStop, stopKey, stopReceipt } from "./permission-state";
import { getView, selectedId } from "./state";

export const stopStatus = { stopping: "Stopping…", refused: "Stop refused", unsent: "Stop not sent", requested: "Cancel requested",
  reset: "Connection reset", unknown: "Stop unknown", retry: "Still pending" };
const acting = new Set<string>();

export async function selected($: EngineInterface, row: AgentRow) {
  const [id, view, nav] = await Promise.all([selectedId($), getView($), location($)]);
  const live = view.rows.find(r => r.id === id);
  return nav.page === "agents" && view.shown && !view.notice && live && active(live)
    && live.revision === row.revision && stopKey(live) === stopKey(row)
    && live.agent === row.agent && live.cwd === row.cwd && live.sandbox === row.sandbox
    && live.origin === row.origin && live.label === row.label && live.alias === row.alias
    && JSON.stringify(live.pending) === JSON.stringify(row.pending) && live.accessWarning === row.accessWarning;
}

export function needsCheck(state?: StopReceipt["state"]) {
  return state === "unknown" || state === "requested" || state === "reset";
}

export async function stopTurn($: EngineInterface, row: AgentRow, prior?: StopReceipt) {
  const id = stopKey(row);
  if (acting.has(id) || prior?.state === "stopping") return;
  acting.add(id);
  try {
    if (!await selected($, row) || (await stopReceipt($, id))?.token !== prior?.token) return;
    if (needsCheck(prior?.state)) {
      const fresh = await refreshSnapshot($, false, true);
      if (fresh?.manager && fresh.rows.some(r => r.revision === row.revision && stopKey(r) === id) && await selected($, row)) {
        await saveStop($, id, prior, "retry");
      } else $.ui.toast("Stop not retried · check Sessions");
      return;
    }
    if (prior?.at !== undefined && (await $.clock.now()) - prior.at < ALLOW_DWELL_MS) {
      $.ui.toast("Review before retrying Stop"); return;
    }
    leavePermission();
    const pending = await saveStop($, id, prior, "stopping");
    if (!pending) { $.ui.toast("Stop not sent · check session"); return; }
    const state = await cancelFromPane($, row);
    if (await saveStop($, id, pending, state)) $.ui.toast(clean(short(row)) + " · " + stopStatus[state]);
    await refresh($);
    const view = await getView($);
    if (view.manager && !view.graph && !view.notice) await reconcileStops($, view.rows);
  } finally { acting.delete(id); }
}

export async function turnControl($: EngineInterface, e: RenderInput<"Pane">, row: AgentRow, key: string, brief = false) {
  const { Button, Box, Text } = $.ui.resolve(e);
  const prior = await stopReceipt($, stopKey(row));
  const state = prior?.state;
  const check = needsCheck(state);
  return <Box gap={1} flexWrap="wrap">
    {state && <Text color="warning">{stopStatus[state]}</Text>}
    {state !== "stopping" && <Button plain key={check ? "check-" + key : key} onPress={() => stopTurn($, row, prior)}>
      <Text color="error">{check ? "Check" : state ? "Retry Stop" : brief ? "Stop" : "Stop turn"}</Text>
    </Button>}
  </Box>;
}
