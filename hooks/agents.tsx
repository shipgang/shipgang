import type { EngineInterface, RenderInput } from "claude-code";
import { diagnostics, recovery, report } from "./diagnostics";
import { leavePermission } from "./permission-state";
import { permissionReview } from "./permission";
import { managerPage } from "./manager";
import { getView, selectedId } from "./state";

export async function agentsPage($: EngineInterface, e: RenderInput<"Pane">) {
  const { Text } = $.ui.resolve(e);
  const [view, health] = await Promise.all([getView($), diagnostics($)]);
  const { rows, notice, manager } = view;
  const selected = await selectedId($);
  const chosen = rows.find(r => r.id === selected);
  if (!health && !notice && chosen?.pending?.kind === "permission" && chosen.revision && chosen.instance) return permissionReview($, e, chosen);
  leavePermission();
  if (health) return report($, e, view, health);
  if (notice) return recovery($, e, notice);
  if (manager) return managerPage($, e, manager, view, chosen);
  // A list read for another page carries no manager; the next refresh for this page does.
  return <Text dimColor>Refreshing sessions…</Text>;
}
