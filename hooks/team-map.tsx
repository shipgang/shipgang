import type { EngineInterface, RenderInput } from "claude-code";
import type { Planner, View } from "../types";
import { paneGrid } from "./appearance";
import { review } from "./member-review";
import { availability } from "../shared/vendors";
import { proposed } from "./suggest-draft";
import { teamGoal } from "./team-goal";
import { live } from "./live-map";
import { getView } from "./state";
import { acknowledge, getPlan, revise, suggest } from "./planner";

type Pane = RenderInput<"Pane">;

function inventory($: EngineInterface, e: Pane, p: Planner, view: View) {
  const { Box, Text, Button } = $.ui.resolve(e);
  const { inset } = paneGrid(e);
  return <Box flexDirection="column" paddingX={inset}>
    <Box justifyContent="space-between" marginBottom={inset}>
      <Button plain key="inventory-back" onPress={() => revise($, { inventory: false })}>‹ Draft</Button>
      <Button plain key="check-again" onPress={() => suggest($)}>Check again</Button>
    </Box>
    <Text bold>Claude background · {view.graph?.background ? "enabled" : view.graph?.background === false ? "disabled" : "unknown"}</Text>
    <Text dimColor>CLI · SHIPGANG PATH</Text>
    {p.server === view.manager?.server ? p.checks?.map(c => <Box key={c.agent} justifyContent="space-between">
      <Text>{c.agent}</Text><Text color={c.status === "found" ? "success" : "inactive"}>{availability[c.status]}</Text>
    </Box>) : <Text color="warning">ShipGang changed · check again</Text>}
    {p.checkingClis ? <Text dimColor>Checking CLIs…</Text> : p.notice && <Text color="warning">{p.notice}</Text>}
    <Text dimColor>Not a login or version check. Only Codex and Grok offer restricted profiles here. Codex uses npx, not the detected binary. Other agents: Sessions → New agent.</Text>
  </Box>;
}

export async function mapPage($: EngineInterface, e: Pane, plan = false) {
  const [p, view] = await Promise.all([getPlan($), getView($)]);
  if (!plan) return live($, e, view, p);
  if (p.busy || (p.uncertain && !p.checkingResult)) {
    const { Box, Text, Button } = $.ui.resolve(e);
    return <Box flexDirection="column" paddingX={paneGrid(e).inset}><Text bold color="warning">{p.busy ? "Starting member…" : "Outcome unknown"}</Text>
      <Text wrap="truncate-end">{p.busy ? "Review stays locked" : p.notice || "Check Map and /tasks."}</Text>{!p.busy && <Button plain key="suggest-team" onPress={() => suggest($)}>Check launch ›</Button>}</Box>;
  }
  if (p.uncertain && p.checkingResult) {
    const { Box, Text, Button } = $.ui.resolve(e);
    const { id, role, agent } = p.uncertain;
    return <Box flexDirection="column" paddingX={paneGrid(e).inset}>
      <Text bold color="warning">Outcome unknown</Text>
      <Text>{p.uncertain.alias ?? role ?? "Member"} · {agent ?? "interrupted"}</Text>
      <Text>{p.evidence || "No fresh evidence"}</Text>
      <Box justifyContent="space-between">
        <Button plain key="result-back" onPress={() => revise($, { checkingResult: false })}>‹ Team</Button>
        {p.evidence ? <Button plain key="result-checked" onPress={() => acknowledge($, id)}>Risk duplicate</Button>
          : <Button plain key="result-retry" onPress={() => suggest($)}>Recheck</Button>}
      </Box>
    </Box>;
  }
  if (p.offer) return review($, e, p.offer, p);
  return p.inventory ? inventory($, e, p, view) : p.slots ? proposed($, e, p, view) : teamGoal($, e, p);
}
