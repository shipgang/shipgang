import type { EngineInterface, RenderInput } from "claude-code";
import type { TeamBatchAction, TeamBatchItem, TeamBatchOffer, TeamUI } from "../types";
import { primaryAction } from "./appearance";
import { quotedPath } from "./model";
import { fingerprint } from "./outbox";
import { taskNumbers } from "./team-forms";
import { batchAction, change, go, openTask, refreshTeam } from "./team-state";
import { activeBatch } from "./team-wire";

type Pane = RenderInput<"Pane">;
const available = (ui: TeamUI) => {
  const c = ui.snapshot?.current;
  return c?.mode === "owner" && c.batches === true && !activeBatch(c.batch) && c.remaining !== 0;
};

function pick($: EngineInterface, ui: TeamUI, queue?: number[]) {
  const { tab, offset, state } = ui.query;
  return go($, { tab, ...(offset && { offset }), ...(state && { state }), ...(queue && { queue }) }, ui.offsets, ui.back);
}

export function pickTask($: EngineInterface, e: Pane, ui: TeamUI, id: number) {
  const queue = ui.query.queue;
  if (!queue || !available(ui)) return;
  const { Button, Text } = $.ui.resolve(e);
  const position = queue.indexOf(id);
  if (position >= 0) return <Text color="suggestion">Queued · {position + 1}</Text>;
  if (queue.length < 3) return <Button key={"team-pick:" + id} onPress={() => pick($, ui, [...queue, id])}>Pick #{id}</Button>;
}

export function batchPicker($: EngineInterface, e: Pane, ui: TeamUI) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const queue = ui.query.queue;
  if (!queue) return available(ui) && <Button plain key="team-batch" onPress={() => pick($, ui, [])}>Batch…</Button>;
  const { preview, batchIssue } = ui.snapshot!;
  const review = async () => {
    if (preview && ui.deadline) await change($, ui, { batchReview: await fingerprint(JSON.stringify(preview)) });
  };
  return <Box flexDirection="column">
    <Text bold>Pick 1–3 tasks in run order · {queue.length}/3</Text>
    <Box gap={1} flexWrap="wrap">
      {queue.map((id, i) => <Button key={"team-remove:" + id} onPress={() => pick($, ui, queue.filter(n => n !== id))}>
        {i + 1}. Remove #{id}
      </Button>)}
      <Button key="team-cancel-batch" onPress={() => pick($, ui)}>Cancel batch</Button>
    </Box>
    {!available(ui) ? <Text color="warning">Batch unavailable</Text>
      : batchIssue ? <Text color="warning">{batchIssue}</Text>
      : preview && (ui.deadline ? <Button key="team-review-batch" onPress={review}>Review batch…</Button>
        : <Text color="warning">Preview expired · refresh to review again</Text>)}
  </Box>;
}

function reviewItem($: EngineInterface, e: Pane, item: TeamBatchItem, index: number) {
  const { Box, Text } = $.ui.resolve(e);
  return <Box key={item.promptId} flexDirection="column" marginTop={1}>
    <Text bold>{index + 1}. #{item.id} · {item.title}</Text>
    <Text>Depends on: {taskNumbers(item.depends)}</Text>
    <Text>Agent · {item.agent} · instance {item.instance}</Text>
    <Text>Profile · {item.profile}</Text>
    <Text>Model · {item.model ?? "not reported"} · mode · {item.mode ?? "not reported"} · effort · {item.effort ?? "not reported"}</Text>
    <Text>Sandbox · {item.sandbox ?? "none specified"} · Team tools · {item.tools ? "enabled" : "off"}</Text>
    <Text color="warning">Access · {item.policy}</Text>
    <Text bold>Exact prompt · {item.promptId}</Text>
    <Text>{item.prompt}</Text>
  </Box>;
}

export function batchReview($: EngineInterface, e: Pane, ui: TeamUI, offer: TeamBatchOffer, digest: string) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { board, epoch, revision, batch, limit, items, deadline } = offer;
  const first = items[0]!.id;
  const confirm = () => batchAction($, ui, { op: "grant_batch", board, epoch, revision, batch, digest });
  return <Box flexDirection="column">
    <Box flexWrap="wrap" gap={1}>
      <Button key="team-back-batch" onPress={() => pick($, ui, ui.query.queue)}>‹ Change selection</Button>
      <Button key="team-refresh" onPress={() => refreshTeam($, true)}>Refresh</Button>
    </Box>
    <Text bold>Review batch · {board} · r{revision} · epoch {epoch}</Text>
    <Text>Workspace · {quotedPath(offer.cwd)}</Text>
    <Text bold>{limit} total {limit === 1 ? "turn" : "turns"} · one turn per task · one slot across the board</Text>
    <Text>All turns end by {new Date(deadline).toISOString()} · 30 minutes from preview.</Text>
    <Text color="warning">Starts #{first} now. Clicking Accept on a result automatically starts the next task. Only you can approve results or answer requests.</Text>
    <Text>Edits, rejection, worker changes or failure stop future turns. No retry after restart. Results stay on this board for review.</Text>
    <Text color="warning">Uses your vendor account and network. Costs may apply; the turn limit is not a spending cap. Sessions reuse context, including previous tasks.</Text>
    {items.map((item, index) => reviewItem($, e, item, index))}
    {ui.deadline === deadline && available(ui)
      ? <Button key="team-confirm-batch" plain onPress={confirm}><Text {...primaryAction}> Grant {limit} {limit === 1 ? "turn" : "turns"} · start #{first} now </Text></Button>
      : <Text color="warning">Preview expired · refresh and review again</Text>}
  </Box>;
}

export function batchSummary($: EngineInterface, e: Pane, ui: TeamUI) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const c = ui.snapshot?.current;
  const b = c?.batch;
  if (!c || c.mode !== "owner" || !b) return;
  const { board, epoch, revision } = c;
  const { batch, version, status, ids, spent, reason } = b;
  const act = (op: Exclude<TeamBatchAction["op"], "grant_batch">) => batchAction($, ui, { op, board, epoch, revision, batch, version });
  const controls = <Box flexWrap="wrap" gap={1}>
    <Text bold>Batch · {status} · {spent}/{ids.length} turns used</Text>
    {activeBatch(b) && c.batches === true && <Box gap={1} flexWrap="wrap">
      <Button plain key="team-stop-batch" onPress={() => act("stop_batch")}>Stop batch</Button>
      {!ui.pendingReceipt && (status === "paused"
        ? <Box gap={1} flexWrap="wrap">
          <Text color="warning">May start a paid turn</Text>
          <Button plain key="team-resume-batch" onPress={() => act("resume_batch")}><Text {...primaryAction}> Resume batch </Text></Button>
        </Box>
        : <Button plain key="team-pause-batch" onPress={() => act("pause_batch")}>Pause batch</Button>)}
    </Box>}
  </Box>;
  const details = <Box flexDirection="column">
    {reason && <Text color="warning">{reason}</Text>}
    <Box flexWrap="wrap" gap={1}>
      {ids.map(id => !ui.form && !ui.pendingReceipt
        ? <Button plain key={"team-batch-task:" + id} onPress={() => openTask($, ui, id)}>Task #{id}</Button>
        : <Text key={String(id)}>#{id}</Text>)}
    </Box>
    {activeBatch(b) && <Box flexDirection="column">
      <Text>Deadline · {new Date(b.deadline).toISOString()} · manual runs disabled</Text>
      <Text color="warning">Pause holds future turns only. Stop cancels the current turn and revokes the queue. Side effects may remain.</Text>
    </Box>}
  </Box>;
  return { controls, details };
}
