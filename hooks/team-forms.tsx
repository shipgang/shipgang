import type { EngineInterface, RenderElement, RenderInput } from "claude-code";
import { ink, panel, primaryAction, spacious } from "./appearance";
import type { TeamAction, TeamSummary, TeamTask, TeamUI, TeamUIForm } from "../types";
import { hiddenCharacters } from "../shared/characters";
import { apply, board, change, field, getTeam, reattach } from "./team-state";
import { activeBatch, SLUG } from "./team-wire";
import { quotedPath } from "./model";
import { focusField } from "./form-focus";

type Pane = RenderInput<"Pane">;
type Kind = Exclude<TeamUIForm["kind"], "run" | "answer" | "resolve" | "stop">;
const SHORT_ROWS = 10;
const MAX_TITLE = 120;
const MAX_OWNER = 64;
export const MAX_TEXT = 4096;
export const MAX_REASON = 512;
const MAX_EDGES = 1000;
const LABELS: Record<Kind, string> = {
  claim: "Reserve files", revoke_claim: "Revoke", run_message: "Send to worker",
  plan: "Create task", edit: "Save changes", submit: "Submit evidence", accept: "Accept result", reject: "Request changes",
  block: "Block task", reopen: "Reopen task", message: "Send to Claude", leave: "Leave board",
};

export function numberOf(text: string) {
  if (!/^#?[1-9]\d*$/.test(text.trim())) return;
  const value = Number(text.trim().replace(/^#/, ""));
  return Number.isSafeInteger(value) ? value : undefined;
}

export function taskNumbers(ids: number[]) { return ids.map(id => "#" + id).join(", ") || "none"; }

function batchStamp(c: TeamSummary) {
  const b = c.batch;
  return JSON.stringify(b ? [b.batch, b.version, b.status, b.spent, b.ids] : null);
}

function nextTask(c: TeamSummary, id?: number) {
  const b = c.batch;
  return b && activeBatch(b) && b.ids[b.spent - 1] === id ? b.ids[b.spent] : undefined;
}

export async function start($: EngineInterface, ui: TeamUI, kind: Kind, taskRevision?: number, replyTo?: number) {
  const current = ui.snapshot?.current;
  const t = kind === "edit" ? ui.snapshot?.tasks.find(t => t.id === ui.query.id) : undefined;
  if (!current) return;
  await change($, ui, { form: { kind, revision: current.revision, taskRevision, replyTo,
    ...(kind === "accept" && { review: batchStamp(current) }),
    ...(t && { title: t.title, brief: t.brief, criteria: t.criteria, depends: t.depends.join(", "),
      owner: t.owner, priority: String(t.priority) }) } });
  if ((kind === "plan" || kind === "edit") && (await getTeam($)).form?.kind === kind) await focusField($, "team-title");
}

export function chooser($: EngineInterface, e: Pane, ui: TeamUI, refresh: RenderElement) {
  const { Box, Input, Button, Text } = $.ui.resolve(e);
  if (ui.attachment) return <Box flexDirection="column">
    <Text bold>Attach {ui.slug} to this project?</Text>
    <Text>Previous: {quotedPath(ui.attachment.previous)}</Text>
    <Text>Current: {quotedPath(ui.attachment.next)}</Text>
    {ui.attachment.previous === ui.attachment.next && <Text color="warning">Same path, different folder.</Text>}
    <Text>Save a backup beside the board. Keep tasks and mail. Review existing file claims again.</Text>
    <Box gap={1} flexWrap="wrap">
      <Button key="team-attach-cancel" onPress={() => change($, ui, { attachment: undefined })}>Cancel</Button>
      <Button key="team-attach-confirm" onPress={() => reattach($, ui)}>Back up &amp; attach</Button>
    </Box>
  </Box>;
  const input = (slug: string) => change($, ui, { slug });
  const framed = spacious(e);
  return <Box flexDirection="column">
    <Box flexDirection="column" {...(framed ? panel : {})} borderColor={ink.accent} marginBottom={framed ? 1 : 0}>
      <Box justifyContent="space-between" gap={1}>
        <Text bold color={ink.accent}>No board open</Text>{refresh}
      </Box>
      <Text dimColor>Use this workspace for manual tasks and messages. No automatic runs.</Text>
      <Text>{quotedPath(ui.cwd)}</Text>
    </Box>
    <Box flexDirection="column" paddingX={framed ? 2 : 0}>
      <Input key="team-slug" label="Board" placeholder="project-name" value={ui.slug} submitLabel="edit" onInput={input} onSubmit={input} />
      {SLUG.test(ui.slug) && ui.cwd.startsWith("/") ? <Box gap={1} flexWrap="wrap">
        {ui.notice?.startsWith("WORKSPACE: board or workspace changed") &&
          <Button key="team-attach-review" onPress={() => reattach($, ui)}>Review new folder…</Button>}
        <Button key="team-open" onPress={() => board($, ui, "open")}>Open board</Button>
        <Button key="team-create" onPress={() => board($, ui, "create")}>Create board</Button>
      </Box> : <Text dimColor>Start with a lowercase letter · a-z, 0-9 or hyphens · up to 48 characters</Text>}
    </Box>
  </Box>;
}

function draftAction(draft: TeamUIForm, task?: TeamTask): TeamAction | string {
  const { kind, replyTo } = draft;
  const text = draft.text ?? "";
  if ([draft.text, draft.title, draft.brief, draft.criteria].some(v => v && (hiddenCharacters(v) || /(?!\n)\p{Cc}/u.test(v)))) {
    return "Remove hidden or control characters";
  }
  if ([text, draft.brief, draft.criteria].some(value => value && value.length > MAX_TEXT)) return "Use up to " + MAX_TEXT + " characters per field";
  if (kind === "message") return text.trim() ? { op: kind, body: text, ...(replyTo && { replyTo }) } : "Enter a message";
  if (kind === "plan" || kind === "edit") {
    const title = draft.title?.trim();
    if (!title) return "Enter a title";
    if (title.length > MAX_TITLE || /\p{Cc}/u.test(title)) return "Title: one line, up to " + MAX_TITLE + " characters";
    const depends = new Set<number>();
    if (draft.depends?.trim()) {
      for (const part of draft.depends.trim().split(/\s*,\s*|\s+/)) {
        const id = numberOf(part);
        if (!id) return "Use task numbers, e.g. 2, 3";
        depends.add(id);
      }
    }
    if (depends.size > MAX_EDGES) return "Too many prerequisites";
    const { criteria = "", brief = "", owner = "" } = draft;
    if (owner.length > MAX_OWNER || hiddenCharacters(owner) || /\p{Cc}/u.test(owner)) return "Owner: up to 64 visible characters";
    const value = draft.priority || "0";
    if (!/^(?:[0-9]|10)$/.test(value)) return "Priority: integer from 0 to 10";
    const priority = Number(value);
    if (kind === "edit") {
      if (!task || task.revision !== draft.taskRevision) return "Task changed · cancel to review";
      if (depends.has(task.id)) return "A task cannot depend on itself";
      return { op: kind, id: task.id, patch: { title, criteria, brief, owner, priority, depends: [...depends] } };
    }
    return { op: kind, tasks: [{ title, ...(criteria && { criteria }), ...(brief && { brief }),
      ...(owner && { owner }), ...(priority > 0 && { priority }), depends: [...depends] }] };
  }
  if (!task || task.revision !== draft.taskRevision) return "Task changed · cancel to review the latest version";
  const id = task.id;
  if (kind === "accept") return { op: kind, id };
  if (kind === "submit") return text.trim() ? { op: kind, id, evidence: text } : "Add evidence from outside ShipGang";
  if (kind !== "block" && kind !== "reject" && kind !== "reopen") return "";
  if (text.length > MAX_REASON || /\p{Cc}/u.test(text)) return "Reason: one line, up to " + MAX_REASON + " characters";
  return text.trim() ? { op: kind, id, reason: text } : "Enter a reason";
}

function acceptance($: EngineInterface, e: Pane, ui: TeamUI, task: TeamTask) {
  const { Box, Text } = $.ui.resolve(e);
  const { current, dependents } = ui.snapshot!;
  const batch = current?.batch;
  const active = batch && activeBatch(batch);
  const next = current && nextTask(current, task.id);
  return <Box flexDirection="column">
    <Text>Mark #{task.id} done · {dependents.length} direct {dependents.length === 1 ? "dependent" : "dependents"}: {taskNumbers(dependents)}</Text>
    {!!dependents.length && <Text dimColor>Only tasks with all prerequisites met can become ready.</Text>}
    {next && batch ? <Text color="warning">{batch.status === "paused"
      ? "Batch paused · Accept leaves #" + next + " queued until Resume."
      : "Accept may automatically start #" + next + ". Costs may apply. Pause first to hold the queue."}</Text>
      : <Text>{active ? batch.ids[batch.spent - 1] === task.id ? "Last batch task · no further turn." : "Accepting outside the queue stops future batch turns."
        : "Manual · accepting does not start another task."}</Text>}
  </Box>;
}

export function form($: EngineInterface, e: Pane, ui: TeamUI, task?: TeamTask) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const draft = ui.form;
  const c = ui.snapshot?.current;
  if (!draft || !c) return;
  const { kind, replyTo } = draft;
  if (kind === "run" || kind === "answer" || kind === "resolve" || kind === "stop") return;
  const workers = kind === "leave" && !!c.workerCount;
  const rows = e.props.scroll.bodyRows < SHORT_ROWS ? 1 : 3;
  const input = (key: "title" | "brief" | "criteria" | "depends" | "text" | "owner" | "priority", label: string, placeholder: string, lines = 1) => {
    const edit = (value: string) => field($, ui, { [key]: value });
    return <Input key={"team-" + key} label={label} placeholder={placeholder} value={draft[key] ?? ""}
      rows={lines} submitLabel="edit" onInput={edit} onSubmit={edit} />;
  };
  const action = draftAction(draft, task);
  const stale = draft.revision !== c.revision;
  const changed = draft.taskRevision !== undefined && task?.revision !== draft.taskRevision;
  const invalid = kind === "accept" && (task?.state !== "in_review" || !task.evidence.trim() || task.missing.length > 0
    || c.mode !== "owner" || c.remaining === 0 || draft.review !== batchStamp(c));
  const paid = kind === "accept" && c.batch?.status === "running" ? nextTask(c, task?.id) : undefined;
  return <Box flexDirection="column" marginTop={1}>
    <Text bold color={ink.focus}>{LABELS[kind]}{task ? " #" + task.id : ""}{replyTo ? " · reply to " + replyTo : ""}</Text>
    {kind === "leave" ? <Text color="warning">{workers ? "Close all Team workers before leaving." : "Close " + c.board + " here? Tasks and inbox stay on disk."}</Text>
      : kind === "plan" || kind === "edit" ? <Box flexDirection="column">
        {input("title", "Title", "What needs doing?")}
        {input("depends", "Wait for", "IDs, e.g. 2, 3")}
        {input("owner", "Owner", "Optional label, not an agent binding")}
        {input("priority", "Priority", "0–10")}
        {input("brief", "Brief", "Scope and context", rows)}
        {input("criteria", "Criteria", "How to check the result", rows)}
        {kind === "edit" && typeof action !== "string" && action.op === "edit" && <Box flexDirection="column">
          <Text bold>After saving</Text>
          <Text>{action.patch.title} · {action.patch.owner || "Unassigned"} · priority {action.patch.priority}</Text>
          <Text>Depends on: {taskNumbers(action.patch.depends ?? [])}</Text>
          <Text dimColor>Changing inputs recalculates readiness. No worker starts.</Text>
        </Box>}
      </Box> : kind === "message" ? <Box flexDirection="column">
        <Text dimColor>Stored in Claude’s inbox · no model turn</Text>
        {input("text", "Message", "To Claude", rows)}
      </Box> : kind === "accept" && task ? acceptance($, e, ui, task)
      : kind === "submit" ? input("text", "External evidence", "Result and checks", rows)
      : <Box flexDirection="column">
        {kind === "reopen" && <Text color="warning">Downstream results may be invalidated. Affected: {taskNumbers(ui.snapshot!.impact)}</Text>}
        {input("text", "Reason", "Explain why")}
      </Box>}
    {invalid ? <Text color="warning">Task or batch changed · cancel and review again</Text>
      : changed ? <Text color="warning">Task changed · cancel to review the latest version</Text>
      : stale ? <Text color="warning">Board changed · check revision {c.revision} before continuing</Text>
      : kind !== "leave" && typeof action === "string" && <Text dimColor>{action}</Text>}
    <Box gap={1} flexWrap="wrap">
      <Button key="team-discard" onPress={() => change($, ui, { form: undefined })}>Cancel</Button>
      {!workers && !changed && !invalid && (stale ? <Button key="team-review" onPress={() => field($, ui, { revision: c.revision })}>Use current revision</Button>
        : kind === "leave" ? <Button key="team-confirm-leave" onPress={() => board($, ui, "leave")}>Leave board</Button>
        : paid && typeof action !== "string" ? <Button plain key="team-confirm-accept" onPress={() => apply($, ui, action)}>
          <Text {...primaryAction}> Accept · may run #{paid} </Text>
        </Button>
        : typeof action !== "string" && <Button key={"team-confirm-" + kind} variant="primary" onPress={() => apply($, ui, action)}>
          {LABELS[kind]}
        </Button>)}
    </Box>
  </Box>;
}
