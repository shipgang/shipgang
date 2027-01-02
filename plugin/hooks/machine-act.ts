import type { EngineInterface } from "claude-code";
import { moveRing } from "./form-focus";
import { watchMachines } from "./machine-acts";
import { ctx, page, redraw, type Page } from "./machine-state";
import { PANE } from "./model";
import { location } from "./peers";

// Long enough for the host to draw the frame that holds the element focus moves to.
const FOCUS_MS = 50;

// When a button disappears the host can transfer focus to another destructive action.
export function act($: EngineInterface, change: Partial<Page>, then?: () => Promise<unknown>, focus?: () => string) {
  Object.assign(page, { notice: undefined }, change);
  $.ui.invalidate("ui.render");
  const done = then ? then().catch((error: Error) => { page.notice = error.message; }).finally(() => {
    $.ui.invalidate("ui.render");
    // An open board hears of it now, not at its next look.
    void watchMachines($, ctx, true).catch(() => undefined);
    return redraw($, change.joining);
  }) : Promise.resolve();
  if (focus) void done.then(() => focusOn($, focus())).catch(() => undefined);
  return then ? done : undefined;
}

export async function focusOn($: EngineInterface, key: string) {
  if (!key) return;
  await $.clock.sleep(FOCUS_MS);
  if ((await location($)).page !== "machines") return;
  if ((await $.ui.focus({ requestId: PANE, key }).catch(() => ({ deny: "" }))).deny === undefined) moveRing(key);
}
