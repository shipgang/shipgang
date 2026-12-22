import type { EngineInterface, RenderInput } from "claude-code";
import { accessPicker } from "./access";
import { ink, labelCells, primaryAction } from "./appearance";
import type { TeamUI, TeamWorker } from "../types";
import { change, confirmWorker, openTask } from "./team-state";
import { startable } from "./team-wire";
import { quotedPath } from "./model";

export const STATE: Record<TeamWorker["state"], string> = {
  running: "Running", needs_input: "Needs input", quarantined: "Quarantined",
  idle: "Idle", starting: "Starting", offline: "Offline", failed: "Start failed", unavailable: "Unavailable", closing: "Closing",
};
const SUFFIX = 8;
export const workerId = (instance: string) => instance.slice(-SUFFIX);
export const workerName = (w: Pick<TeamWorker, "agent" | "instance">) => w.agent + " · " + workerId(w.instance);
const closable = (w: TeamWorker) => !["closing", "running", "needs_input"].includes(w.state);

export function toolStatus(worker: TeamWorker) {
  const active = worker.state === "running" || worker.state === "needs_input";
  if (!active && worker.state !== "idle") return;
  switch (worker.mcp) {
    case "available": return "Team tools · available";
    case "pending": return active ? "Team tools · waiting for probe" : "Team tools · unverified until probe";
    case "unsupported": return active ? "Team tools unavailable for this run" : "Tools unavailable · plain runs only";
    default: return "Plain run · Team tools off";
  }
}

export function workerTask($: EngineInterface, e: RenderInput<"Pane">, ui: TeamUI, worker: TeamWorker, inbox = false) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { task, instance, state, deadline } = worker;
  if (!task) return;
  const ask = state === "needs_input";
  const width = e.props.bodyColumns - 2;
  const status = STATE[state];
  const action = "Task #" + task + " ›";
  const room = width - action.length - 2;
  const label = workerName(worker);
  const tight = room < status.length + labelCells(label) + 4;
  return <Box key={"worker-card:" + instance} hover={{ backgroundColor: ink.surface }}>
    <Button plain key={(inbox ? "team-attention:" : "team-worker-task:") + instance} onPress={() => openTask($, ui, task)}>
      <Box flexDirection="column" width={width}>
        <Box justifyContent="space-between">
          {ask && <Text color="warning">▌ </Text>}
          {!tight && <Text bold hover={{ color: ink.focus }}>{label}</Text>}
          <Text color={state === "running" ? ink.running : "warning"}>{status}</Text>
          <Text color={ink.focus}>{action}</Text>
        </Box>
        {tight && <Text bold>{label}</Text>}
        {deadline && <Text dimColor>Deadline · {new Date(deadline).toLocaleString()}</Text>}
      </Box>
    </Button>
  </Box>;
}

export function workers($: EngineInterface, e: RenderInput<"Pane">, ui: TeamUI) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { pool, current } = ui.snapshot!;
  if (current?.mode !== "owner" || !pool) return <Text dimColor>Open Workers in the owner session.</Text>;
  const choice = ui.workerChoice;
  const launch = pool.launch;
  const offer = choice && "agent" in choice && choice.launch === launch && startable(pool, choice);
  const target = choice && "instance" in choice && pool.rows.find(w => w.instance === choice.instance && closable(w));
  if (choice) return <Box flexDirection="column">
    {offer ? <Box flexDirection="column">
      <Text bold>Start a dedicated {offer.agent} session?</Text>
      <Text>{quotedPath(current.cwd)}</Text>
      {offer.permission && "agent" in choice ? <Box flexDirection="column">
        {accessPicker($, e, offer, choice, patch => change($, ui, { workerChoice: { ...choice, ...patch } }))}
        <Text dimColor>This worker only · defaults in Settings</Text>
      </Box> : <Box flexDirection="column">
        <Text color="warning">{offer.policy}</Text>
        <Text>Sandbox · {offer.sandbox ?? "none specified"}</Text>
      </Box>}
      <Text dimColor>Startup may use your vendor account and network. Costs may apply. No task or prompt yet.</Text>
      {offer.teamTools === false
        ? <Text dimColor>Plain runs only · this adapter cannot connect Team tools. No worker mailbox or worker file claims.</Text>
        : "agent" in choice && <Box flexDirection="column">
        <Button key="team-worker-mcp" onPress={() => change($, ui, { workerChoice: { ...choice, mcp: choice.mcp ? undefined : true } })}>
          {choice.mcp ? "Team tools: On" : "Team tools: Off"}
        </Button>
        <Text dimColor>{choice.mcp ? "Offers a local MCP server. After a successful probe: assigned task, messages, file claims and proposals during a run only." : "Turn on to offer worker mail and file claims."}</Text>
      </Box>}
    </Box> : target ? <Box flexDirection="column">
      <Text bold>Close {workerName(target)}?</Text>
      {target.reason && <Text color="warning">{target.reason}</Text>}
      <Text dimColor>Stops this worker only. The board stays open.</Text>
    </Box> : <Text color="warning">Worker selection changed · review again</Text>}
    <Box flexWrap="wrap" gap={1}>
      <Button key="team-worker-cancel" onPress={() => change($, ui, { workerChoice: undefined })}>Cancel</Button>
      {offer ? <Button plain key="team-worker-confirm" onPress={() => confirmWorker($, ui)}><Text {...primaryAction}> Start worker </Text></Button>
        : target && <Button key="team-worker-confirm" onPress={() => confirmWorker($, ui)}>Close worker</Button>}
    </Box>
  </Box>;
  return <Box flexDirection="column">
    <Text bold color={ink.focus}>Dedicated workers · {pool.rows.length}</Text>
    {pool.rows.map(w => <Box key={w.instance} flexDirection="column" marginTop={1}>
      {w.task && workerTask($, e, ui, w)}
      <Box flexWrap="wrap" gap={1} justifyContent="space-between">
        {!w.task && <Text bold>{workerName(w)}</Text>}
        {!w.task && <Text color={w.state === "idle" ? ink.quiet : w.state === "failed" ? "error" : "warning"}>{STATE[w.state]}</Text>}
        {closable(w) && <Button plain dimColor key={"team-worker-close:" + w.instance}
          onPress={() => change($, ui, { workerChoice: { instance: w.instance } })}>Close</Button>}
      </Box>
      <Text dimColor>{w.model ?? "Model not reported"} · {w.sandbox ?? "no sandbox specified"}</Text>
      {toolStatus(w) && <Text color={w.mcp === "available" ? "success" : w.mcp ? "warning" : "inactive"}>{toolStatus(w)}</Text>}
      {w.reason && <Text color="warning">{w.reason}</Text>}
    </Box>)}
    <Box flexDirection="column" marginTop={1}>
      <Text dimColor>Assign and review a run from task details. Stop active runs before closing.</Text>
      <Text bold color={ink.accent}>{launch ? "New worker" : "Close a worker to free a slot"}</Text>
      {launch && <Box flexWrap="wrap" gap={1}>
        {pool.catalog?.map(item => <Button plain key={"team-worker-start:" + item.agent}
          onPress={() => change($, ui, { workerChoice: { agent: item.agent, launch, ...(item.permission && { permission: item.permission, sandbox: item.sandbox }) } })}>{item.agent}{item.teamTools === false ? " · plain" : ""} ›</Button>)}
      </Box>}
    </Box>
  </Box>;
}
