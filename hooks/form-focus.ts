import type { EngineInterface } from "claude-code";
import { place } from "./activity";
import { PANE } from "./model";

// A click may leave the composer focused. The host retains the right to keep its draft.
export async function focusField($: EngineInterface, key: string) {
  try {
    if (!(await place($, true)).isPlaced) return;
    if ((await $.ui.focus({ requestId: PANE, key })).deny === undefined) return;
  } catch { /* A missing focus API also requires a click. */ }
  if (key.startsWith("role-brief:")) $.ui.toast("Click the task text to type");
}
