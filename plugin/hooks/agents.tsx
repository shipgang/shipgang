import type { EngineInterface, RenderInput } from "claude-code";
import { diagnostics, recovery, report } from "./diagnostics";
import { leavePermission } from "./permission-state";
import { permissionReview } from "./permission";
import { managerPage } from "./manager";
import { getView, selectedId } from "./state";
import { getManager } from "./manage";

// Screens below Sessions draw their own way back, so the page tabs give way to them.
export async function sessionScreen($: EngineInterface) {
  const [view, health, selected, ui] = await Promise.all([getView($), diagnostics($), selectedId($), getManager($)]);
  if (health) return true;
  if (!view.shown || view.notice) return false;
  const chosen = view.rows.find(r => r.id === selected);
  if (chosen?.pending?.kind === "permission" && chosen.revision && chosen.instance) return true;
  return !!view.manager && (!!chosen || (ui.page !== "list" && !ui.busy));
}

export async function agentsPage($: EngineInterface, e: RenderInput<"Pane">) {
  const { Text } = $.ui.resolve(e);
  const [view, health] = await Promise.all([getView($), diagnostics($)]);
  const { rows, notice, manager } = view;
  const selected = await selectedId($);
  const chosen = rows.find(r => r.id === selected);
  if (!health && !notice && chosen?.pending?.kind === "permission" && chosen.revision && chosen.instance) return permissionReview($, e, chosen);
  leavePermission();
  if (health) return report($, e, view, health);
  if (view.starting) return <Text dimColor>Starting…</Text>;
  if (notice) return recovery($, e, notice);
  if (manager) return managerPage($, e, manager, view, chosen);
  // A list read for another page carries no manager; the next refresh for this page does.
  return <Text dimColor>Refreshing sessions…</Text>;
}
