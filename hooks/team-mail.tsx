import type { EngineInterface, RenderInput } from "claude-code";
import type { TeamEvent, TeamTask, TeamUI } from "../types";
import { MAX_TEXT } from "./team-forms";
import { apply, change, field, getTeam, openTask } from "./team-state";
import { readable } from "./team-wire";
import { workerId, workerName } from "./team-workers";

type Pane = RenderInput<"Pane">;

function recipient(ui: TeamUI, id: number, instance: string, promptId: string) {
  const c = ui.snapshot?.current;
  if (ui.pendingReceipt || ui.uncertain || c?.mode !== "owner" || c.remaining === 0) return;
  return ui.snapshot?.pool?.rows.find(w => w.instance === instance && w.promptId === promptId && w.task === id
    && w.mcp === "available" && (w.state === "running" || w.state === "needs_input"));
}

export function mailTask($: EngineInterface, e: Pane, ui: TeamUI, t: TeamTask) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const { current, pool, run } = ui.snapshot!;
  const { form } = ui;
  const id = t.id;
  const matched = run && t.state === "running" && t.assignee === run.instance && run.id === id && run.attempt === t.attempt
    && run.generation === t.generation && run.epoch === current?.epoch && run.deadline === ui.deadline
    && current?.mode === "owner" && current.remaining !== 0 && !ui.pendingReceipt && !ui.uncertain;
  const worker = matched && run.mcp ? recipient(ui, id, run.instance, run.promptId) : undefined;
  if (form) {
    if (form.kind !== "run_message") return;
    const body = form.text ?? "";
    const edit = (text: string) => field($, ui, { text });
    const { promptId, replyTo } = form;
    const valid = !!body.trim() && readable(body) && body.length <= MAX_TEXT;
    return <Box flexDirection="column">
      <Button key="team-discard" onPress={() => change($, ui, { form: undefined })}>Cancel</Button>
      {!worker || !run || worker.deadline !== run.deadline || !promptId || promptId !== run.promptId || form.instance !== run.instance
        || form.id !== id || form.taskRevision !== t.revision
        ? <Text color="warning">Run or board changed · cancel and review before messaging</Text>
        : <Box flexDirection="column">
          <Text bold>To {workerName(worker)} · #{id} · attempt {t.attempt}{replyTo ? " · reply to " + replyTo : ""}</Text>
          <Text dimColor>Inbox only · no new turn. The worker may not read this before the run ends.</Text>
          <Input key="team-text" label="Message" value={body} rows={2} submitLabel="edit" onInput={edit} onSubmit={edit} />
          {form.revision !== current?.revision ? <Box flexDirection="column">
            <Text color="warning">Board changed · check this draft and recipient.</Text>
            <Button key="team-review-mail" onPress={() => field($, ui, { revision: current!.revision })}>Review draft</Button>
          </Box> : valid ? <Button key="team-confirm-run-message" onPress={() => apply($, ui, {
            op: "run_message", id, promptId, body, ...(replyTo && { replyTo }),
          })}>Send to worker</Button> : <Text dimColor>Enter a visible message up to 4096 characters</Text>}
        </Box>}
    </Box>;
  }
  if (t.state !== "running" || current?.mode !== "owner") return;
  if (!worker || !run || worker.deadline !== run.deadline) {
    const target = matched && pool?.rows.find(w => w.instance === run.instance && w.promptId === run.promptId
      && w.task === id && w.deadline === run.deadline && (w.state === "running" || w.state === "needs_input"));
    const status = !target || !run ? "unavailable" : !run.mcp ? "off · plain run"
      : target.mcp === "pending" ? "waiting for probe" : "unavailable";
    return <Text dimColor>Worker inbox · {status}</Text>;
  }
  return <Button key="team-run-message" onPress={() => change($, ui, { form: {
    kind: "run_message", id, revision: current.revision, taskRevision: t.revision, promptId: run.promptId, instance: run.instance,
  } })}>Message worker…</Button>;
}

async function reply($: EngineInterface, ui: TeamUI, event: TeamEvent) {
  const { id, instance, promptId, seq } = event;
  const origin = ui.snapshot?.current;
  if (!id || !instance || !promptId || !origin) return;
  await openTask($, ui, id);
  const page = await getTeam($);
  const current = page.snapshot?.current;
  if (page.error || page.loading || page.form || page.query.tab !== "board" || page.query.id !== id || !current
    || current.board !== origin.board || current.cwd !== origin.cwd || current.epoch !== origin.epoch) return;
  // Keep the inbox identity even if opening the task fetched a replacement run.
  const task = page.snapshot?.tasks.find(t => t.id === id);
  await change($, page, { form: {
    kind: "run_message", revision: current.revision, taskRevision: task?.revision, id, instance, promptId, replyTo: seq,
  } });
}

export function mailEvent($: EngineInterface, e: Pane, ui: TeamUI, event: TeamEvent) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { kind, seq, id, instance, promptId, delivered, undelivered } = event;
  if (ui.query.tab !== "inbox") return;
  if (kind === "worker.sent") return <Box flexDirection="column">
    <Text color={undelivered ? "warning" : "inactive"}>
      {undelivered ? "Undelivered · binding ended" : delivered ? "Read by worker" : "Stored · not yet read"}
    </Text>
    {event.body && <Text>{event.body}</Text>}
  </Box>;
  if (kind !== "worker.message") return;
  const live = event.actor === "team" && !event.superseded && id && instance && promptId && recipient(ui, id, instance, promptId);
  return <Box flexDirection="column">
    <Text color="warning">Untrusted message · worker{instance ? " " + workerId(instance) : ""}</Text>
    <Text>{event.body ?? ""}</Text>
    {live && <Button key={"team-worker-reply:" + seq} onPress={() => reply($, ui, event)}>Reply to worker…</Button>}
  </Box>;
}
