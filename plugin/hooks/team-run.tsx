import type { EngineInterface, RenderInput } from "claude-code";
import type { TeamRun, TeamTask, TeamUI, TeamUIForm, TeamWorker } from "../types";
import { elevatedAccess } from "./access";
import { ink, labelCells, primaryAction } from "./appearance";
import { permissionOf } from "../shared/access";
import { teamPrompt } from "../shared/team-prompt";
import { ALLOW_DWELL_MS, beginTeamPermission, leaveTeamPermission, teamPermissionFrame, teamStep, teamVisible } from "./permission-state";
import { permissionLines } from "./composer";
import { clean, PANE, quotedPath } from "./model";
import { moveRing } from "./form-focus";
import { fingerprint } from "./outbox";
import { MAX_REASON, MAX_TEXT } from "./team-forms";
import { apply, change, dispatch, field, go, refreshTeam, runWith, startingWorker } from "./team-state";
import { readable } from "./team-wire";
import { STATE, toolStatus, workerName } from "./team-workers";

type Pane = RenderInput<"Pane">;
type Pending = NonNullable<TeamWorker["pending"]>;
const MAX_ROWS = 12;
const TIME_WIDTH = 8;
const SHOW_DEADLINE = 30;
const MIN_WIDTH = 24;
const FULL_NAV = "Reject Prev Next  Allow once".length;
const active = (run: TeamRun, t: TeamTask) => run.id === t.id && run.instance === t.assignee
  && run.generation === t.generation && run.attempt === t.attempt;

export function runDetails($: EngineInterface, e: Pane, ui: TeamUI, t: TeamTask) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const run = ui.snapshot?.run;
  if (!run) return;
  const result = run.result;
  const proposal = ui.snapshot?.proposal;
  const expanded = ui.runDetails === run.promptId;
  const unknown = t.state === "unknown";
  return <Box flexDirection="column">
    {(!active(run, t) || t.state === "ready" || t.state === "waiting") && <Text color="warning">Previous run · generation {run.generation} · {workerName(run)} · not current evidence</Text>}
    {proposal?.reason && <Text color="warning">Worker blocker · {proposal.reason}</Text>}
    {proposal?.evidence && <Text>Worker evidence · {proposal.evidence}</Text>}
    {(unknown || expanded) && run.pid && <Text dimColor>Local PID {run.pid} at launch · may have been reused</Text>}
    {result && <Box flexDirection="column">
      <Text bold>Team result · {result.stop}{result.truncated ? " · truncated · check transcript" : ""}</Text>
      {result.error && <Text color="error">{result.error}</Text>}
      {result.text && <Text>{result.text}</Text>}
    </Box>}
    {(unknown || expanded || result?.truncated) && <Text>Transcript · {quotedPath(run.transcript)}</Text>}
    <Button plain key="team-run-details" onPress={() => change($, ui, { runDetails: expanded ? undefined : run.promptId })}>
      {expanded ? "Hide run details" : "Run details"}
    </Button>
    {expanded && <Box flexDirection="column">
      <Text bold>Attempt {run.attempt} · {workerName(run)}</Text>
      <Text>Model · {run.model ?? "not reported"} · sandbox · {run.sandbox ?? "none specified"}</Text>
      <Text color="warning">{run.policy}</Text>
      <Text dimColor>Prompt {run.promptId} · epoch {run.epoch}</Text>
      <Text>Deadline · {new Date(run.deadline).toLocaleString()}</Text>
      {result?.usage && <Text dimColor>Usage · {JSON.stringify(result.usage)}</Text>}
    </Box>}
  </Box>;
}

const offersTools = (worker: TeamWorker) => worker.mcp === "available" || worker.mcp === "pending";

function consent($: EngineInterface, e: Pane, ui: TeamUI, t: TeamTask, worker: TeamWorker) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { board, epoch, revision, cwd } = ui.snapshot!.current!;
  const { instance, offer } = worker;
  if (!offer) return;
  const tools = offersTools(worker);
  const prompt = teamPrompt(t, cwd, tools ? offer : undefined);
  const policy = worker.policy ?? "";
  const elevated = elevatedAccess({ agent: worker.agent, policy }, worker.sandbox, permissionOf(worker.agent, policy));
  return <Box flexDirection="column">
    <Text bold>Review one run · #{t.id} · {workerName(worker)}</Text>
    <Text>{quotedPath(cwd)}</Text>
    <Text>Model · {worker.model ?? "not reported"}</Text>
    <Text>Sandbox · {worker.sandbox ?? "none specified"}</Text>
    <Text color="warning">{worker.policy}</Text>
    {elevated && <Text bold color="warning">▲ Elevated access</Text>}
    <Text color="warning">One turn · 30 minute deadline. Uses your vendor account and network; costs may apply. Reuses session context, including previous tasks.</Text>
    <Text>Only you can answer. Team stores the result on this board for review.</Text>
    <Text color="warning">{toolStatus(worker)} · {tools
      ? "Mail, claims and proposals require a working connection."
      : "Task and result only. No worker mail, claims or proposals."}</Text>
    <Text bold>Exact prompt</Text>
    <Text>{prompt}</Text>
    <Button key="team-confirm-run" plain onPress={async () => dispatch($, ui, {
      op: "dispatch", board, epoch, revision, id: t.id, instance, offer, promptHash: await fingerprint(prompt), generation: t.generation, taskRevision: t.revision,
    })}><Text {...primaryAction}> Run once </Text></Button>
  </Box>;
}

function resolution($: EngineInterface, e: Pane, ui: TeamUI, t: TeamTask, run: TeamRun, draft: TeamUIForm) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const { board, epoch, revision } = ui.snapshot!.current!;
  const { instance, promptId, id } = run;
  const reason = draft.reason ?? "";
  const evidence = draft.text ?? "";
  const issue = !readable(reason) || !readable(evidence) ? "Remove hidden or control characters"
    : !reason.trim() || reason.includes("\n") || reason.length > MAX_REASON ? "Explain why · one line, up to 512 characters"
    : evidence && (!evidence.trim() || evidence.length > MAX_TEXT) ? "Enter evidence up to 4096 characters or leave empty" : "";
  const explain = (reason: string) => field($, ui, { reason });
  const prove = (text: string) => field($, ui, { text });
  return <Box flexDirection="column">
    <Text bold>Resolve #{id} · attempt {run.attempt} · {workerName(run)}</Text>
    {t.reason && <Text color="warning">{t.reason}</Text>}
    {runDetails($, e, ui, t)}
    <Text color="warning">Check processes, transcript and side effects. Closing the worker does not prove all work stopped. This cannot undo changes.</Text>
    <Input key="team-reason" label="Reason" value={reason} submitLabel="edit" onInput={explain} onSubmit={explain} />
    <Input key="team-text" label="Evidence" placeholder="Optional · send for review instead of marking failed" value={evidence}
      rows={2} submitLabel="edit" onInput={prove} onSubmit={prove} />
    {issue ? <Text dimColor>{issue}</Text> : <Button key="team-confirm-resolve" onPress={() => dispatch($, ui, {
      op: "resolve_run", board, epoch, revision, instance, id, promptId, stopped: true, reason, ...(evidence && { evidence }),
    })}>{evidence ? "I verified it stopped · submit for review" : "I verified it stopped · mark failed"}</Button>}
  </Box>;
}

function geometry(e: Pane) {
  const { bodyColumns, placement, scroll } = e.props;
  const rows = Math.min(MAX_ROWS, scroll.bodyRows - (placement === "dock" ? 4 : 3));
  return { rows, columns: bodyColumns - 4, placement, height: scroll.bodyRows };
}

type Frame = NonNullable<ReturnType<typeof teamPermissionFrame>>;
function permission($: EngineInterface, e: Pane, ui: TeamUI, p: Pending, frame: Frame, send: (answer: string) => Promise<void> | undefined) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { rows: space, columns } = geometry(e);
  const { run, current } = ui.snapshot!;
  // Same rule as a session's review: Allow once only beside where the command runs and under which sandbox.
  const rows = space - 1;
  const page = frame.page;
  const enough = rows > 0 && e.props.bodyColumns >= MIN_WIDTH;
  const access = !run!.sandbox ? "sandbox not specified" : run!.sandbox === "none" ? "no sandbox" : "sandbox " + clean(run!.sandbox);
  const folder = quotedPath(current!.cwd);
  // A folder cut to its ending could match another one, so a cut folder is also printed whole after the request.
  const cut = labelCells(access + " · " + folder) > e.props.bodyColumns;
  const lines = enough ? [...permissionLines(p.text, columns), ...(cut ? ["Folder", ...permissionLines(folder, columns)] : [])] : [];
  const total = enough ? Math.ceil(lines.length / rows) : 0;
  const visible = lines.slice(page * rows, (page + 1) * rows);
  const canAllow = visible.length > 0 && page === total - 1 && !!p.text.trim() && p.choices?.includes("allow");
  const back = () => {
    leaveTeamPermission();
    return change($, ui, { form: undefined });
  };
  async function act(action: number | "allow" | "reject") {
    const now = await $.clock.now();
    if (!teamVisible(frame, now, action === "reject")) {
      if (now >= frame.expires) $.ui.toast("Review expired · go back and review again");
      return;
    }
    if (typeof action === "number") {
      // Same reason as a session's review: Returns that arrive together would press Allow once once it takes Next's focus.
      await $.ui.focus({ requestId: PANE, key: "team-discard" }).catch(() => {});
      moveRing("team-discard");
      if (teamStep(frame, action)) await field($, ui, { step: action });
      return;
    }
    if (action === "allow" && (!canAllow || now - frame.at < ALLOW_DWELL_MS)) {
      $.ui.toast("Read the request before allowing");
      return;
    }
    leaveTeamPermission();
    return send(action);
  }
  return <Box flexDirection="column">
    <Box gap={1}>
      <Button plain key="team-discard" onPress={back}>Back</Button>
      <Box flexGrow={1} flexShrink={1}><Text wrap="truncate-end">#{ui.query.id} · {run!.agent}</Text></Box>
      {e.props.bodyColumns >= SHOW_DEADLINE && <Text>by {new Date(run!.deadline).toTimeString().slice(0, TIME_WIDTH)}</Text>}
      {enough && <Text bold>{page + 1}/{total}</Text>}
    </Box>
    {enough && <Box gap={1}>
      <Box flexShrink={0}><Text color={ink.quiet}>{access} ·</Text></Box>
      <Box flexShrink={1}><Text color={ink.quiet} wrap="truncate-start">{folder}</Text></Box>
    </Box>}
    {enough ? <Box key="team-permission"><Text color="warning">{visible.join("\n")}</Text></Box> : <Text>Enlarge pane to review</Text>}
    <Box justifyContent="space-between">
      <Box key="team-permission-nav" gap={1}>
        {p.choices?.includes("reject") && <Button plain key="team-deny" onPress={() => act("reject")}>Reject</Button>}
        {page > 0 && <Button plain key="team-prev-request" onPress={() => act(page - 1)}>{e.props.bodyColumns < FULL_NAV ? "‹" : "Prev"}</Button>}
        {page + 1 < total && <Button plain key="team-next-request" onPress={() => act(page + 1)}>Next</Button>}
      </Box>
      {canAllow && <Button plain key="team-allow" onPress={() => act("allow")}>Allow once</Button>}
      {!p.choices?.length && <Text dimColor>No options</Text>}
    </Box>
  </Box>;
}

export async function runPanel($: EngineInterface, e: Pane, ui: TeamUI, t: TeamTask) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const { run, pool, current } = ui.snapshot!;
  if (!current) return;
  const { board, epoch, revision, remaining } = current;
  const owner = current.mode === "owner" && !!pool;
  const worker = pool?.rows.find(w => w.instance === t.assignee);
  const canAssign = owner && remaining !== 0 && ["waiting", "ready", "blocked", "needs_changes", "failed", "cancelled"].includes(t.state);
  const ready = canAssign && (remaining === undefined || remaining >= 3) && t.state === "ready" && !t.missing.length
    && !!t.brief.trim() && worker?.state === "idle" && !!worker.offer;
  const runnable = canAssign && (remaining === undefined || remaining >= 3) && t.state === "ready" && !t.missing.length && !!t.brief.trim();
  // Review run… already covers the assigned worker's agent.
  const agents = runnable ? [...new Set([...pool.rows.filter(w => w.state === "idle" && !w.task).map(w => w.agent),
    ...(pool.launch ? pool.catalog?.map(c => c.agent) ?? [] : [])])].filter(agent => !(ready && worker.agent === agent)) : [];
  const queued = ui.runWith?.task === t.id ? ui.runWith : undefined;
  const started = queued && pool?.rows.find(w => w.instance === queued.instance);
  const starting = !!queued && startingWorker(ui);
  const match = run && active(run, t) ? run : undefined;
  const live = match && owner && t.state === "running" && match.epoch === epoch && worker?.task === t.id
    && worker.promptId === match.promptId && worker.deadline === match.deadline && (worker.state === "running" || worker.state === "needs_input");
  const resolve = match && owner && t.state === "unknown" && !worker;
  const input = live && ui.deadline ? worker?.pending : undefined;
  // Older servers broadcast one reply across a possibly clipped set of questions.
  const pending = input?.kind === "question" && input.singleQuestion !== true ? undefined : input;
  const review = pending ? await fingerprint(JSON.stringify([match, pending, pending.kind === "permission" && geometry(e)])) : undefined;
  const target = match && { board, epoch, revision, id: t.id, instance: match.instance, promptId: match.promptId };
  const answer = (value: string) => target && pending && dispatch($, ui, { ...target, op: "reply_run", requestId: pending.id, answer: value });
  const draft = ui.form;
  const begin = (kind: "run" | "stop" | "answer" | "resolve") => change($, ui, { form: {
    kind, revision, taskRevision: t.revision, instance: t.assignee, ...(kind === "run" ? { offer: worker?.offer } : { promptId: match?.promptId }),
    ...(kind === "answer" && { requestId: pending?.id, review: pending?.kind === "permission" && review ? beginTeamPermission(review) : review }),
  } });
  const valid = draft && draft.instance === t.assignee && draft.taskRevision === t.revision
    && (draft.revision === revision || draft.kind === "stop" || draft.kind === "answer") && draft.promptId === (draft.kind === "run" ? undefined : match?.promptId);
  if (draft) {
    const exact = valid && draft.kind === "answer" && pending && draft.requestId === pending.id;
    const replying = exact && draft.review === review;
    if (exact && !ui.notice && pending.kind === "permission" && review) {
      const frame = teamPermissionFrame(draft.review, review, await $.clock.now());
      if (frame) return permission($, e, ui, pending, frame, answer);
    } else leaveTeamPermission();
    const edit = (text: string) => field($, ui, { text });
    const text = draft.text ?? "";
    return <Box flexDirection="column">
      <Box gap={1} flexWrap="wrap">
        <Button key="team-discard" onPress={() => change($, ui, { form: undefined })}>Cancel</Button>
        <Button plain key="team-refresh" onPress={() => refreshTeam($, true)}>Refresh</Button>
      </Box>
      {ui.notice && <Text color="warning">{ui.notice}</Text>}
      {valid && draft.kind === "run" && ready && worker.offer === draft.offer ? consent($, e, ui, t, worker)
        : valid && draft.kind === "stop" && live && target ? <Box flexDirection="column">
          <Text color="warning">Stop #{t.id} on {workerName(worker)}? Side effects may remain. Check the outcome before retrying.</Text>
          <Button key="team-confirm-stop" onPress={() => dispatch($, ui, { ...target, op: "stop_run" })}>Request stop</Button>
        </Box> : valid && draft.kind === "resolve" && resolve ? resolution($, e, ui, t, match, draft)
        : replying && pending.kind === "question" ? <Box flexDirection="column">
          <Text>#{t.id} · {workerName(worker!)} · deadline {new Date(match!.deadline).toLocaleString()}</Text>
          <Text color="warning">{pending.text}</Text>
          <Input key="team-text" label="Reply" value={text} rows={2} submitLabel="edit" onInput={edit} onSubmit={edit} />
          {text.trim() && text.length <= MAX_TEXT && readable(text) ? <Button key="team-confirm-answer" onPress={() => answer(text)}>Send answer</Button>
            : <Text dimColor>Enter a visible answer up to 4096 characters</Text>}
        </Box> : <Text color="warning">Review expired or changed · cancel and review again</Text>}
    </Box>;
  }
  return <Box flexDirection="column">
    {t.assignee && <Text>Worker · {worker ? workerName(worker) + " · " + STATE[worker.state] : t.assignee + (owner ? " · not connected" : "")}</Text>}
    {worker?.task && worker.task !== t.id && <Text>Worker on task #{worker.task}</Text>}
    {worker?.reason && <Text color="warning">{worker.reason}</Text>}
    {live && match && <Box flexDirection="column">
      <Text>Deadline · {new Date(match.deadline).toLocaleString()} · only you can answer</Text>
      {!ui.deadline ? <Text color="warning">Deadline passed · check outcome</Text> : pending ? <Box flexDirection="column">
        <Text color="warning" bold>▌ {pending.kind === "question" ? "Question" : "Permission required"}</Text>
        {pending.kind === "question" && <Text>{pending.text}</Text>}
        <Box gap={1} flexWrap="wrap">
          {pending.choices?.includes("reject") && <Button key="team-deny" onPress={() => answer("reject")}>Reject</Button>}
          <Button key="team-answer" onPress={async () => {
            await begin("answer");
            if (pending.kind !== "permission") return;
            await $.ui.focus({ requestId: PANE, key: "team-discard" }).catch(() => {});
            moveRing("team-discard");
          }}>{pending.kind === "permission" ? "Review permission" : "Answer"}</Button>
        </Box>
      </Box> : worker.state === "needs_input" && <Text color="warning">Incomplete or unsupported request · stop the run</Text>}
      <Button key="team-stop" onPress={() => begin("stop")}>Stop…</Button>
    </Box>}
    {owner && (t.state === "unknown" || (worker?.state === "quarantined" && worker.task === t.id)) && <Box flexDirection="column">
      {worker ? <Button key="team-close-first" onPress={() => go($, { tab: "workers" })}>Close worker in Workers first</Button>
        : resolve && <Button key="team-resolve" onPress={() => begin("resolve")}>Resolve unknown run…</Button>}
    </Box>}
    {canAssign && <Box flexDirection="column">
      {remaining !== undefined && remaining < 3 && <Text color="warning">A run needs three free events.</Text>}
      {queued && (!starting ? <Box flexDirection="column">
        <Text color="warning">{queued.agent + " worker did not start" + (started?.reason ? " · " + started.reason : "")}</Text>
        <Button key="team-run-with-workers" onPress={() => go($, { tab: "workers" })}>Workers ›</Button>
      </Box> : <Text dimColor>Starting {queued.agent} for #{t.id} · the run review opens when it is ready</Text>)}
      {ready && <Text dimColor>{toolStatus(worker)}</Text>}
      {ready && !starting && <Button key="team-run" onPress={() => begin("run")}>{offersTools(worker) ? "Review run…" : "Review plain run…"}</Button>}
      {t.state === "ready" && !t.brief.trim() && <Text dimColor>Add a brief before running.</Text>}
      {!starting && <Box gap={1} flexWrap="wrap">
        {t.assignee && <Button key="team-unassign" onPress={() => apply($, ui, { op: "assign", id: t.id, instance: null })}>Unassign</Button>}
        {pool.rows.filter(w => w.state === "idle" && w !== worker).map(w => <Button key={"team-assign:" + w.instance}
          onPress={() => apply($, ui, { op: "assign", id: t.id, instance: w.instance })}>Assign {workerName(w)}</Button>)}
      </Box>}
      {!starting && runnable && !!agents.length && <Box gap={1} flexWrap="wrap">
        {agents.map(agent => <Button key={"team-run-with:" + agent} onPress={() => runWith($, ui, t, agent)}>Run with {agent}</Button>)}
      </Box>}
      {!worker && !agents.length && !pool.rows.some(w => w.state === "idle") && <Text dimColor>Start an idle session in Workers to assign.</Text>}
    </Box>}
    {runDetails($, e, ui, t)}
  </Box>;
}
