import type { EngineInterface, RenderInput } from "claude-code";
import { clipLabel, ink, labelCells, marker, spacious } from "./appearance";
import { planning } from "./team-goal";
import type { TeamEvent, TeamState, TeamTab, TeamTask, TeamTopic, TeamUI } from "../types";
import { apply, board, boardReviews, change, checkReceipt, dismissUnknown, findOriginal, getTeam, go, openTask, recoverBoard, refreshTeam, visitRuns } from "./team-state";
import { acceptsQuietly, chooser, form, numberOf, start, taskNumbers } from "./team-forms";
import { leaveTeamPermission } from "./permission-state";
import { workerId, workerTask, workers } from "./team-workers";
import { claims, claimTask } from "./team-claims";
import { mailEvent, mailTask } from "./team-mail";
import { batchPicker, batchReview, batchSummary, pickTask } from "./team-batch";
import { runDetails, runPanel } from "./team-run";
import { STATES, TOPICS } from "./team-wire";
import { clean, quotedPath } from "./model";
export { enterTeam } from "./team-state";

type Pane = RenderInput<"Pane">;
const MIN_TITLE = 6;
const SHORT = 12;
const TIME_WIDTH = 8;
// Files, Watches and Feed open from a task or the Inbox instead.
const TABS: TeamTab[] = ["board", "inbox", "workers"];
const FILTERS: TeamState[] = ["ready", "waiting", "blocked", "running", "unknown", "failed", "cancelled", "needs_changes", "done"];
const TITLES: Record<TeamTab, string> = { claims: "Files", board: "Tasks", inbox: "Inbox", feed: "Feed", rules: "Watches", workers: "Workers" };
const LABELS: Record<TeamState, string> = {
  in_review: "Review", needs_changes: "Changes", ready: "Ready", waiting: "Waiting", blocked: "Blocked",
  running: "Running", done: "Done", failed: "Failed", cancelled: "Cancelled", unknown: "Unknown",
};

function tone(state: TeamState) {
  if (state === "done" || state === "running") return ink.running;
  if (state === "failed" || state === "unknown") return "error";
  if (state === "blocked" || state === "needs_changes") return "warning";
  return state === "waiting" || state === "cancelled" ? ink.quiet : "text";
}

function pages($: EngineInterface, e: Pane, ui: TeamUI) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { query, offsets, snapshot, back } = ui;
  const previous = offsets.at(-1);
  if (!snapshot || (previous === undefined && !snapshot.more)) return;
  return <Box gap={1} flexWrap="wrap">
    {previous !== undefined && <Button key="team-prev" onPress={() => go($, { ...query, offset: previous }, offsets.slice(0, -1), back)}>Previous</Button>}
    <Text dimColor>Page {offsets.length + 1}</Text>
    {snapshot.more && <Button key="team-next" onPress={() => go($, { ...query, offset: snapshot.next }, [...offsets, query.offset ?? 0], back)}>Next</Button>}
  </Box>;
}

function list($: EngineInterface, e: Pane, ui: TeamUI) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const { tasks, current } = ui.snapshot!;
  const { state: filter, queue } = ui.query;
  const compact = e.props.placement === "inline" || e.props.scroll.bodyRows < SHORT;
  const lookup = (value: string) => change($, ui, { lookup: value });
  const id = numberOf(ui.lookup);
  const reviews = boardReviews(current);
  const width = e.props.bodyColumns - 2;
  const select = (state?: TeamState) => go($, { tab: "board", ...(state && { state }), ...(queue && { queue }) });
  const reviewLabel = "Review " + (reviews ?? "");
  const findable = ui.offsets.length > 0 || ui.snapshot!.more || (!!filter && filter !== "in_review");
  const filters = findable && (ui.filters || !compact);
  const unfinished = tasks.some(t => t.state !== "done" && t.state !== "cancelled");
  const taskButton = (t: TeamTask) => {
    const status = LABELS[t.state];
    const number = "#" + t.id + " ";
    const space = width - number.length - status.length - 2;
    const needs = t.missing.length ? "Needs " + taskNumbers(t.missing) : "";
    const info = t.assignee ? "worker " + workerId(t.assignee) : "";
    const meta = [needs, info].filter(Boolean).join(" · ");
    const suffix = compact ? [meta, info, needs].find(s => s && labelCells(s) <= space - MIN_TITLE) : undefined;
    const title = clipLabel(clean(t.title), space - (suffix ? labelCells(suffix) + 2 : 0));
    const action = t.state === "in_review" ? "Evidence ›" : t.state === "running" ? "Run details ›" : "Details ›";
    return <Box key={String(t.id)} flexDirection="column" marginTop={compact ? 0 : 1}>
      <Box hover={{ backgroundColor: ink.surface }}>
        <Button key={"team-task:" + t.id} plain onPress={() => openTask($, ui, t.id)}>
          <Box flexDirection="column" width={width}>
            <Box justifyContent="space-between">
              <Text bold hover={{ color: ink.focus }}>{number}{title}</Text>
              {suffix && <Text dimColor>{suffix}</Text>}
              <Text bold={t.state === "in_review"} color={tone(t.state)}>{status}</Text>
            </Box>
            {!compact && <Box justifyContent="space-between">
              <Text color={ink.quiet}>{clipLabel(meta, width - action.length - 2)}</Text>
              <Text color={ink.focus}>{action}</Text>
            </Box>}
          </Box>
        </Button>
      </Box>
      {pickTask($, e, ui, t.id)}
      {!compact && !!t.reason && <Text color="warning" maxLines={2}>{clean(t.reason)}</Text>}
    </Box>;
  };
  return <Box flexDirection="column">
    {queue && batchPicker($, e, ui)}
    <Box flexWrap="wrap" gap={1} justifyContent="space-between">
      {filter === "in_review" ? <Button plain key="team-filter:all" onPress={() => select()}>‹ All · {reviewLabel}</Button>
        : !!reviews && <Button plain key="team-filter:in_review" onPress={() => select("in_review")}><Text bold color={ink.focus}>{reviewLabel} ›</Text></Button>}
      {compact && findable && <Button plain key="team-filters" onPress={() => change($, ui, { filters: !ui.filters })}>
        {filters ? "Hide filters" : filter && filter !== "in_review" ? "Filter: " + LABELS[filter] : "Filter / Find"}
      </Button>}
      {!queue && !ui.uncertain && current?.mode === "owner" && current.remaining !== 0 && <Button key="team-new" plain onPress={() => start($, ui, "plan")}><Text bold color={ink.focus}>+ Task</Text></Button>}
      {!queue && unfinished && batchPicker($, e, ui)}
    </Box>
    {filters && <Box columnGap={1} flexWrap="wrap">
      {[undefined, ...FILTERS].map(state => {
        if (!state && filter === "in_review") return;
        const label = state ? LABELS[state] : "All";
        return state === filter ? <Text bold color={ink.focus}>● {label}</Text>
          : <Button plain dimColor key={"team-filter:" + (state ?? "all")} onPress={() => select(state)}>{label}</Button>;
      })}
    </Box>}
    {filters && <Box gap={1}>
      <Box flexGrow={1} flexShrink={1}>
        <Input key="team-lookup" label="Find" value={ui.lookup} placeholder="Task #" submitLabel="edit" onInput={lookup} onSubmit={lookup} />
      </Box>
      {id && <Button key="team-find" onPress={() => openTask($, ui, id)}>Open</Button>}
    </Box>}
    {!tasks.length && <Text dimColor>{filter || ui.query.offset ? "No tasks on this page" : "No tasks yet"}</Text>}
    {STATES.flatMap(state => tasks.filter(t => t.state === state)).map(taskButton)}
  </Box>;
}

function actions($: EngineInterface, e: Pane, ui: TeamUI, t: TeamTask) {
  const { Button, Box, Text } = $.ui.resolve(e);
  const { state, id, revision } = t;
  const { readyNotice, watches } = ui.snapshot!;
  const watching = watches.includes(id);
  const review = state === "in_review";
  return <Box gap={1} flexDirection={review ? "column" : "row"} flexWrap={review ? "nowrap" : "wrap"}>
    {["waiting", "ready", "blocked", "needs_changes", "failed", "cancelled"].includes(state) &&
      <Button key="team-edit" onPress={() => start($, ui, "edit", revision)}>Edit</Button>}
    {state === "ready" && !t.missing.length && <Button key="team-submit" onPress={() => start($, ui, "submit", revision)}>Add evidence</Button>}
    {review && <Box width="100%" justifyContent="space-between">
      <Button key="team-reject" onPress={() => start($, ui, "reject", revision)}>Reject</Button>
      {!!t.evidence.trim() && !t.missing.length && <Button key="team-accept" onPress={() => ui.snapshot?.current && acceptsQuietly(ui.snapshot.current)
        ? apply($, ui, { op: "accept", id }) : start($, ui, "accept", revision)}>Accept</Button>}
    </Box>}
    {state === "done" && <Button key="team-reopen" onPress={() => start($, ui, "reopen", revision)}>Reopen</Button>}
    {(state === "ready" || state === "waiting") && <Button key="team-block" onPress={() => start($, ui, "block", revision)}>Block</Button>}
    {state === "blocked" && <Button key="team-unblock" onPress={() => apply($, ui, { op: "unblock", id })}>Unblock</Button>}
    {["needs_changes", "failed", "cancelled"].includes(state) &&
      <Button key="team-retry" onPress={() => apply($, ui, { op: "retry", id })}>Reset for retry</Button>}
    {state === "ready" ? readyNotice === "missing"
      ? <Button key="team-watch" onPress={() => apply($, ui, { op: "watch", id })}>Add ready notice to Inbox</Button>
      : <Text dimColor>Already ready{readyNotice ? " · Inbox notice " + readyNotice : ""}</Text> : watching ? <Button key="team-unwatch" onPress={() => apply($, ui, { op: "unwatch", id })}>Unwatch</Button>
      : <Button key="team-watch" onPress={() => apply($, ui, { op: "watch", id })}>Watch ready once</Button>}
  </Box>;
}

async function detail($: EngineInterface, e: Pane, ui: TeamUI) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { tasks, current, dependents } = ui.snapshot!;
  const t = tasks.find(row => row.id === ui.query.id);
  if (!t) return <Text color="warning">Task unavailable · return to Board</Text>;
  return <Box flexDirection="column">
    <Text bold color={ink.focus}>#{t.id} {clean(t.title)}</Text>
    <Text color={tone(t.state)}>{LABELS[t.state]}{t.attempt ? " · attempt " + t.attempt : ""}{t.generation ? " · generation " + t.generation : ""}</Text>
    {t.reason && <Text color="warning">Reason: {clean(t.reason)}</Text>}
    {ui.form ? runDetails($, e, ui, t) : await runPanel($, e, ui, t)}
    {!ui.form && mailTask($, e, ui, t)}
    {!ui.form && claimTask($, e, ui, t)}
    {!!t.missing.length && <Text color="warning">Waiting for {taskNumbers(t.missing)}</Text>}
    {!!t.depends.length && <Text>Depends on: {taskNumbers(t.depends)}</Text>}
    {!!dependents.length && <Text>Required by: {taskNumbers(dependents)}</Text>}
    {t.brief && <Box flexDirection="column"><Text bold>Brief</Text><Text>{t.brief}</Text></Box>}
    <Text bold>Criteria</Text>
    <Text>{t.criteria || "Not specified"}</Text>
    {t.evidence && (t.submittedBy !== "team" || !ui.snapshot?.run?.result) && <Box flexDirection="column" marginTop={1}>
      <Text bold>{t.submittedBy === "team" ? "Team evidence" : "External evidence · " + (t.submittedBy ?? "source unknown")}</Text>
      <Text>{t.evidence}</Text>
    </Box>}
    {t.state === "in_review" && !t.evidence.trim() && <Text color="warning">Cannot accept without evidence.</Text>}
    {t.acceptedBy && <Text color="success">Accepted by you</Text>}
    {ui.form ? form($, e, ui, t) : <Box flexDirection="column" marginTop={1}>
      {current?.mode === "owner" && current.remaining !== 0 && actions($, e, ui, t)}
      <Button plain key="team-timeline" onPress={() => go($, { tab: "feed", id: t.id }, [], ui.back)}>Task history</Button>
    </Box>}
  </Box>;
}

function entry($: EngineInterface, e: Pane, ui: TeamUI, event: TeamEvent) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { seq, id, kind, actor, read, superseded, replyTo } = event;
  const inbox = ui.query.tab === "inbox";
  const message = inbox && kind === "message.received";
  const writable = inbox && ui.snapshot?.current?.mode === "owner";
  return <Box key={String(seq)} flexDirection="column" marginTop={1}>
    <Text bold color={superseded ? ink.quiet : writable && !read ? ink.accent : "text"}>
      {writable && !read ? "● Unread · " : ""}{clean(kind)}{id ? " #" + id : ""}{superseded ? " · superseded" : ""}
    </Text>
    <Text dimColor>{seq} · {actor} · {new Date(event.at).toTimeString().slice(0, TIME_WIDTH)} · r{event.revision}
      {replyTo ? " · reply to " + replyTo : ""}{event.generation ? " · generation " + event.generation : ""}
    </Text>
    {message && <Text>{event.body ?? ""}</Text>}
    {mailEvent($, e, ui, event)}
    <Box flexWrap="wrap" gap={1}>
      {!inbox && !ui.query.kind && <Button plain key={"team-kind:" + seq}
        onPress={() => go($, { ...ui.query, offset: 0, kind }, [], ui.back)}>Same event</Button>}
      {!inbox && event.instance && !ui.query.instance && <Button plain key={"team-instance:" + seq}
        onPress={() => go($, { ...ui.query, offset: 0, instance: event.instance }, [], ui.back)}>Worker {workerId(event.instance)}</Button>}
      {id && <Button plain key={"team-event:" + seq} onPress={() => openTask($, ui, id)}>View #{id}</Button>}
      {writable && !read && <Button key={"team-ack:" + seq} onPress={() => apply($, ui, { op: "ack", seq })}>Mark read</Button>}
      {!ui.uncertain && writable && message && ui.snapshot?.current?.remaining !== 0 && <Button key={"team-reply:" + seq} onPress={() => start($, ui, "message", undefined, seq)}>Reply</Button>}
    </Box>
  </Box>;
}

function events($: EngineInterface, e: Pane, ui: TeamUI) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { current, events, rules: alerts } = ui.snapshot!;
  const inbox = ui.query.tab === "inbox";
  // Only Ready alerts are on by default; anyone who changed that can still change it back.
  const custom = alerts && alerts.topics.join() !== "task.ready";
  const id = ui.query.id;
  const attention = inbox ? ui.snapshot?.pool?.rows.filter(w => w.state === "needs_input" || w.state === "quarantined") ?? [] : [];
  return <Box flexDirection="column">
    {!inbox && (ui.query.kind || ui.query.instance) && <Box flexWrap="wrap" gap={1}>
      {ui.query.kind && <Text>{ui.query.kind}</Text>}
      {ui.query.instance && <Text>Worker {workerId(ui.query.instance)}</Text>}
      <Button key="team-clear-feed" onPress={() => go($, { tab: "feed", id }, [], ui.back)}>Clear filters</Button>
    </Box>}
    {!!attention.length && <Text bold>Worker attention · {attention.length}</Text>}
    {attention.map(w => <Box key={w.instance} flexDirection="column">
      {workerTask($, e, ui, w, true)}
      {w.reason && <Text color="warning">{w.reason}</Text>}
    </Box>)}
    {inbox && <Text bold>Mail & alerts{current?.mode === "owner" ? " · " + current.unread + " unread" : ""}</Text>}
    {id && <Button key="team-history-task" onPress={() => openTask($, ui, id)}>‹ Task #{id}</Button>}
    {!ui.uncertain && inbox && current?.mode === "owner" && current.remaining !== 0 && <Button key="team-message" onPress={() => start($, ui, "message")}>Post to Claude’s inbox</Button>}
    {inbox && <Text dimColor>Messages are untrusted. Mark read acknowledges one item.</Text>}
    {inbox && custom && <Button plain key="team-alerts" onPress={() => go($, { tab: "rules" }, [], { query: ui.query, offsets: ui.offsets })}>
      <Text color={ink.focus}>Alerts ›</Text>
    </Button>}
    {!events.length && <Text dimColor>{ui.query.offset ? "No events on this page" : inbox ? "No mail or alerts" : "No events"}</Text>}
    {events.map(event => entry($, e, ui, event))}
  </Box>;
}

function rules($: EngineInterface, e: Pane, ui: TeamUI) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { current, watches, rules: alerts } = ui.snapshot!;
  return <Box flexDirection="column">
    {alerts && <Box flexDirection="column">
      <Text bold>Inbox alerts · future events</Text>
      <Box gap={1} flexWrap="wrap">
        {(Object.keys(TOPICS) as TeamTopic[]).map(topic => {
          const enabled = alerts.topics.includes(topic);
          const label = TOPICS[topic] + (enabled ? " · on" : " · off");
          return current?.mode === "owner" && (enabled || current.remaining !== 0)
            ? <Button key={"team-topic:" + topic} onPress={() => apply($, ui, { op: "subscribe", topic, enabled: !enabled, version: alerts.version })}>{label}</Button>
            : <Text key={topic}>{label}</Text>;
        })}
      </Box>
      <Text dimColor>{alerts.topics.includes("task.ready") ? "All ready tasks enter your Inbox." : "Ready notices only for watched tasks."} Messages and review requests always arrive.</Text>
    </Box>}
    <Text bold>Ready once · {watches.length} active</Text>
    <Text dimColor>Watches track one transition, never send duplicates or start work.</Text>
    {watches.map(id => <Box key={String(id)} flexWrap="wrap" gap={1}>
      <Button key={"team-task:" + id} plain onPress={() => openTask($, ui, id)}>Task #{id}</Button>
      {current?.mode === "owner" && <Button key={"team-unwatch:" + id} onPress={() => apply($, ui, { op: "unwatch", id })}>Unwatch</Button>}
    </Box>)}
  </Box>;
}

function detachControls($: EngineInterface, e: Pane, ui: TeamUI) {
  const { Box, Text, Button } = $.ui.resolve(e);
  return <Box flexDirection="column">
    {ui.recovery && ui.pendingReceipt && <Text color="warning">The request may have been stored. Detaching loses the receipt. Check before retrying.</Text>}
    {ui.recovery && <Text color="warning">Detach {ui.recovery.board} and discard pane edits? All Team workers stop. Unsaved results can be lost. Restore storage and use Close first if possible. Check for side effects. Board files and ordinary agents stay intact.</Text>}
    <Button key={ui.recovery ? "team-confirm-detach" : "team-recover"} onPress={() => recoverBoard($, ui)}>
      {ui.recovery ? "Detach board" : "Recover selection…"}
    </Button>
    {ui.recovery && <Button key="team-keep" onPress={() => change($, ui, { recovery: undefined })}>Keep open</Button>}
  </Box>;
}

function uncertainNotice($: EngineInterface, e: Pane, ui: TeamUI) {
  const { Text, Box, Button } = $.ui.resolve(e);
  const lost = ui.uncertain;
  if (!lost) return;
  const selected = ui.snapshot?.current?.board === lost.board;
  const match = selected && ui.match && ui.match !== "unknown" ? ui.match : undefined;
  return <Box flexDirection="column">
    {match ? <Text color="success">{match.task ? "Task #" + match.task + " created" : "Message stored"} · event #{match.seq} · {lost.board}</Text>
      : <Text color="warning">{lost.kind === "plan" ? "Task creation" : "Message"} outcome unknown · {lost.board} · epoch {lost.epoch}</Text>}
    <Text dimColor>Request {lost.requestId}</Text>
    {match ? <Text>Do not resend. This confirms storage, not acceptance.</Text>
      : !selected ? <Text>Open the original board to check before retrying.</Text>
      : <Box flexDirection="column">
        {ui.match === "unknown" && <Text color="warning">No confirmed match. The request may still have been stored.</Text>}
        <Button key="team-find-original" onPress={() => findOriginal($, ui)}>Find original request</Button>
      </Box>}
    <Button key="team-dismiss-unknown" onPress={() => dismissUnknown($, ui)}>I checked · dismiss warning</Button>
  </Box>;
}

export async function teamPage($: EngineInterface, e: Pane) {
  const { Box } = $.ui.resolve(e);
  const ui = await getTeam($);
  if (ui.form?.kind !== "answer" || ui.busy || ui.error || ui.loading || ui.notice || !ui.deadline) leaveTeamPermission();
  const summary = !ui.loading && !ui.busy && !ui.error && batchSummary($, e, ui);
  const body = await teamBody($, e, ui);
  if (!summary) return body;
  // Keep the permission viewport intact. On short lists, lead with controls, not the entire batch history.
  const { controls, details } = summary;
  if (ui.form?.kind === "answer") return <Box flexDirection="column">{body}{controls}{details}</Box>;
  const split = e.props.scroll.bodyRows < SHORT && !ui.form && !ui.query.id;
  return <Box flexDirection="column">{controls}{!split && details}{body}{split && details}</Box>;
}

async function teamBody($: EngineInterface, e: Pane, ui: Awaited<ReturnType<typeof getTeam>>) {
  const { Box, Button, Text, Progress } = $.ui.resolve(e);
  const { snapshot, query, back, error, notice } = ui;
  const c = snapshot?.current;
  const plan = <Button key="plan" plain onPress={() => planning($, true)}><Text color={ink.focus}>Plan roles ›</Text></Button>;
  if (ui.busy) return <Progress label="Saving to board" />;
  if (ui.loading) return <Box flexDirection="column"><Progress label="Loading board" />{plan}</Box>;
  const refresh = <Button plain dimColor key="team-refresh" onPress={() => refreshTeam($, true)}>Refresh</Button>;
  if (error) return <Box flexDirection="column">
    <Text color="warning">Stale · {error}</Text>
    {notice && <Text>{notice}</Text>}
    <Box gap={1} flexWrap="wrap">{refresh}{plan}</Box>
    {ui.heldPage && <Button key="team-resume-receipt" onPress={() => visitRuns($, ui, true)}>Return to receipt</Button>}
    {detachControls($, e, ui)}
    {!ui.pendingReceipt && <Button key="team-back" onPress={() => go($, back?.query ?? { tab: "board" }, back?.offsets)}>
      {ui.form ? "Discard draft and go back" : "‹ " + TITLES[back?.query.tab ?? "board"]}
    </Button>}
  </Box>;
  if (!snapshot) return <Box flexDirection="column">{refresh}{plan}</Box>;
  if (!c) return <Box flexDirection="column">
    {uncertainNotice($, e, ui)}{notice && <Text color="warning">{notice}</Text>}
    {chooser($, e, ui, <Box gap={1} flexWrap="wrap">{plan}{refresh}</Box>)}
  </Box>;
  const pending = ui.pendingReceipt;
  if (pending && ui.heldPage) {
    const task = query.tab === "board" && snapshot.tasks.find(t => t.id === query.id && t.state === "running");
    if (task && ui.form) return runPanel($, e, ui, task);
    return <Box flexDirection="column">
      <Button key="team-resume-receipt" onPress={() => visitRuns($, ui, true)}>Return to receipt</Button>
      {notice && <Text color="warning">{notice}</Text>}
      {refresh}
      {query.tab !== "workers" && <Button key="team-visit-runs" onPress={() => visitRuns($, ui)}>Active runs</Button>}
      {task ? await runPanel($, e, ui, task) : query.tab !== "workers" ? <Text>Run ended · check the task after receipt recovery</Text>
        : snapshot.pool?.rows.filter(w => w.state === "running" || w.state === "needs_input").map(w =>
          <Box key={w.instance}>{workerTask($, e, ui, w)}</Box>)}
    </Box>;
  }
  if (pending) return <Box flexDirection="column">
    {refresh}
    <Text color="warning">{pending.action.op === "plan" ? "Task creation" : "Message"} outcome unknown · {pending.board}</Text>
    {notice && <Text>{notice}</Text>}
    <Text dimColor>Check the receipt. If not stored, cancel the original request and keep the draft.</Text>
    {!!c.workerCount && !ui.recovery && <Button key="team-visit-runs" onPress={() => visitRuns($, ui)}>Active runs · answer or stop</Button>}
    {!ui.recovery && <Button key="team-receipt" onPress={() => checkReceipt($, ui)}>Check receipt</Button>}
    {detachControls($, e, ui)}
  </Box>;
  if (snapshot.preview && ui.batchReview) return batchReview($, e, ui, snapshot.preview, ui.batchReview);
  const task = query.tab === "board" && !!query.id;
  if (task && (ui.form?.kind === "claim" || ui.form?.kind === "run_message")) {
    const t = snapshot.tasks.find(t => t.id === query.id);
    return <Box flexDirection="column">{refresh}{notice && <Text color="warning">{notice}</Text>}
      {t ? ui.form.kind === "claim" ? claimTask($, e, ui, t) : mailTask($, e, ui, t)
        : <Button key="team-discard" onPress={() => change($, ui, { form: undefined })}>Discard draft</Button>}
    </Box>;
  }
  if (ui.form && ["run", "answer", "stop", "resolve"].includes(ui.form.kind)) {
    const t = task && snapshot.tasks.find(t => t.id === query.id);
    if (t) return runPanel($, e, ui, t);
    return <Button key="team-discard" onPress={() => change($, ui, { form: undefined })}>Task unavailable · discard draft</Button>;
  }
  const dock = spacious(e) && !task && !ui.form && !ui.workerChoice && !query.queue && c.mode !== "pending";
  const title = (tab: TeamTab) => TITLES[tab] + (tab === "workers" && c.workerCount ? " " + c.workerCount
    : tab === "inbox" && c.mode === "owner" && c.unread ? " " + c.unread : "");
  return <Box flexDirection="column">
    <Box gap={1} flexWrap="wrap" justifyContent="space-between">
      <Text bold>{c.board}</Text>
      {!ui.form && !ui.workerChoice && plan}
      {refresh}
    </Box>
    {dock && <Text dimColor wrap="truncate-end">{quotedPath(c.cwd)}</Text>}
    {notice && <Text>{notice}</Text>}
    {uncertainNotice($, e, ui)}
    {c.remaining !== undefined && <Text color="warning">{c.remaining ? c.remaining + " events left" : "Journal full"} · back up and start a new board</Text>}
    {c.mode === "reader" && <Text color="warning">Read only · acknowledge messages in the owner session</Text>}
    {c.mode === "pending" && <Box flexDirection="column">
      <Text color="warning">{ui.deadline ? "Take ownership within 30s? This replaces the previous owner epoch." : "Takeover expired · reopen the board"}</Text>
      <Text>{quotedPath(c.cwd)}</Text>
      <Box gap={1} flexWrap="wrap">
        <Button key="team-cancel" onPress={() => board($, ui, "leave")}>Cancel</Button>
        {!!ui.deadline && <Button key="team-takeover" onPress={() => board($, ui, "confirm")}>Confirm takeover</Button>}
      </Box>
    </Box>}
    {!ui.form && <Box columnGap={1} flexWrap="wrap" marginBottom={dock ? 1 : 0}>
      {back && <Button plain key="team-back" onPress={() => go($, back.query, back.offsets)}>‹ {TITLES[back.query.tab]}</Button>}
      {TABS.filter(tab => tab !== back?.query.tab && (tab !== "workers" || c.workerCount !== undefined)).map(tab => tab === query.tab && !query.id ? <Text bold color={ink.focus}>{marker}{title(tab)}</Text>
        : <Button key={"team-tab:" + tab} plain onPress={() => go($, { tab })}><Text color={ink.focus}>{title(tab)}</Text></Button>)}
    </Box>}
    {ui.form?.kind === "leave" ? form($, e, ui) : query.tab === "claims" ? claims($, e, ui) : ui.form && !task ? form($, e, ui) : task ? await detail($, e, ui)
      : query.tab === "board" ? list($, e, ui) : query.tab === "workers" ? workers($, e, ui) : query.tab === "rules" ? rules($, e, ui) : events($, e, ui)}
    {!ui.form && pages($, e, ui)}
    {!ui.form && c.mode !== "pending" && <Box marginTop={1}><Button plain key="team-leave" onPress={() => start($, ui, "leave")}><Text color={ink.focus}>Leave board…</Text></Button></Box>}
  </Box>;
}
