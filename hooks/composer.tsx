import type { EngineInterface, RenderInput } from "claude-code";
import type { AgentRow } from "../types";
import { deliveryState, getDraft, getView, review, reviewingId, selectAgent, selectedId } from "./state";
import { ink, labelCells, primaryAction } from "./appearance";
import { selected } from "./stop";
import { location, navigate } from "./peers";
import { changeManager, getManager } from "./controls";
import { badge, clean, SERVER } from "./model";
import { refresh, refreshSnapshot } from "./activity";
import { focusField, onEnter } from "./form-focus";
import { clearDraft, deliver, draft, fingerprint, type Receipt } from "./outbox";
import { deliveryReceipt } from "./deadline";
import { handoff } from "./handoff";
import { intentFor } from "./intent";

const MAX_HINTS = 4;
const ACTION_COLUMNS = 35;
const MIN_EDITOR_ROWS = 10;
const ERROR_LENGTH = 180;

type Target = Pick<AgentRow, "id" | "revision" | "agent" | "pending">;
async function send($: EngineInterface, row: Target, value: string): Promise<Receipt> {
  const action = { session: row.id, revision: row.revision, message: value,
    ...(row.pending && { request: row.pending.id }) };
  let intent: string;
  try { intent = await intentFor($, action); }
  catch (error) { return { state: "error", message: (error as Error).message }; }
  const result = await deliveryReceipt($, $.mcp.call(SERVER, "agent_panel", { ...action, intent }));
  if (result.isError) return {
    state: "error", message: clean(result.content[0]?.text || "Submission refused").slice(0, ERROR_LENGTH),
  };
  return { state: "queued", message: row.pending ? "Answer submitted" : "Sent to " + row.agent };
}

export async function submit($: EngineInterface, row: Target, key: string, value: string, repaint = true) {
  await deliver($, key, value, () => send($, row, value));
  if (repaint) await refresh($);
}

// Pre-wrap conservatively: the terminal exposes no cell measurement and maxLines can elide text.
export function permissionLines(text: string, columns: number, words = false) {
  const lines: string[] = [];
  let line = "", used = 0;
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    const width = /^[ -~]$/.test(segment) ? 1 : 2;
    if (used + width > columns || segment === "\n") {
      const split = words && segment !== "\n" ? line.lastIndexOf(" ") + 1 : 0;
      lines.push(split ? line.slice(0, split) : line);
      line = split ? line.slice(split) : "";
      used = line.replace(/[^ -~]/gu, "xx").length;
      if (segment === "\n") continue;
    }
    line += segment;
    used += width;
  }
  lines.push(line);
  return lines;
}

export function turnProblem(row: AgentRow) {
  if (row.status !== "failed" && row.status !== "lost" && row.stop !== "error" && row.stop !== "cancelled") return;
  return badge(row).text + (row.turnError ? " · " + clean(row.turnError) : "");
}

const QUESTION_ROWS = 6;
const CHOICE_INDENT = 4;
const PAGER_WIDTH = 18;
const QUESTION_LABEL = "▌ Question · ";
const WIDE = 56;

async function question($: EngineInterface, e: RenderInput<"Pane">, row: AgentRow, key: string, room?: number) {
  const { Box, Text, Button } = $.ui.resolve(e);
  const pending = row.pending!;
  const { bodyColumns: width, scroll } = e.props;
  const short = scroll.bodyRows < MIN_EDITOR_ROWS;
  const asked = pending.questions;
  const legacy = short ? 1 : Math.min(QUESTION_ROWS, Math.max(1, scroll.bodyRows - MIN_EDITOR_ROWS));
  const inlinePager = !asked && short && width >= WIDE;
  const label = short && !inlinePager ? "▌ ? " : QUESTION_LABEL;
  const available = Math.max(2, width - label.length - 2);
  const items = asked ? choices($, e, row, key, asked) : [];
  // A structured question takes every row above the reply box, so it pages only when it really does not fit.
  const fit = asked && room !== undefined ? Math.max(1, room - (short ? 1 : 2) - 1) : legacy;
  const lines = asked ? items : permissionLines(pending.text, available, true);
  const paged = lines.length > fit;
  const rows = asked && paged ? Math.max(1, fit - 1) : fit;
  const body = paged && inlinePager ? permissionLines(pending.text, available - PAGER_WIDTH, true) : lines;
  const total = Math.ceil(body.length / rows);
  const binding = await fingerprint(JSON.stringify([row.id, row.instance, row.revision, pending, width, rows]));
  const reading = await reviewingId($);
  const page = Math.min(total - 1, reading.startsWith(binding + ":") ? Number(reading.slice(binding.length + 1)) : 0);
  const move = async (to: number) => {
    if (await selected($, row) && await reviewingId($) === reading) await review($, binding + ":" + to);
  };
  const pager = paged && <Box gap={1}>
    {page > 0 && <Button plain key={"prev:" + pending.id} onPress={() => move(page - 1)}>‹</Button>}
    {page + 1 < total && <Button plain key={"next:" + pending.id} onPress={() => move(page + 1)}><Text color={ink.focus}>Read more ›</Text></Button>}
    <Text color={ink.quiet}>{page + 1}/{total}</Text>
  </Box>;
  if (asked) return <Box flexDirection="column">
    <Box key="question-text" flexDirection="column">{items.slice(page * rows, (page + 1) * rows)}</Box>
    {pager}
  </Box>;
  return <Box flexDirection={inlinePager ? "row" : "column"} justifyContent="space-between">
    <Box><Text color="warning" bold>{label}</Text><Box key="question-text"><Text>{(body as string[]).slice(page * rows, (page + 1) * rows).join("\n")}</Text></Box></Box>
    {pager}
  </Box>;
}

// One row per item, so paging never splits a line. A choice fills the reply only when it can answer just one question.
function choices($: EngineInterface, e: RenderInput<"Pane">, row: AgentRow, key: string, asked: NonNullable<NonNullable<AgentRow["pending"]>["questions"]>) {
  const { Text, Button } = $.ui.resolve(e);
  const width = e.props.bodyColumns;
  const pickable = asked.length === 1 && !asked[0]!.multiSelect;
  const labels = asked.flatMap(q => q.options?.map(o => o.label) ?? []);
  const fill = async (label: string) => {
    const [value, same] = await Promise.all([getDraft($, key), selected($, row)]);
    if (!same) return;
    if (value.trim() && !labels.includes(value)) return $.ui.toast("Reply already has text");
    await draft($, key, label);
    await focusField($, key);
  };
  const items = [];
  for (const q of asked) {
    for (const line of permissionLines(q.question + (q.multiSelect ? " (one or more)" : ""), Math.max(2, width - 2), true)) {
      items.push(<Text wrap="truncate-end"><Text color="warning" bold>▌ </Text>{line}</Text>);
    }
    const options = q.options ?? [];
    const pad = Math.max(0, ...options.map(o => labelCells(o.label)));
    // A narrow pane gives descriptions their own full-width lines; a side column there leaves one word per row.
    const side = pad + CHOICE_INDENT <= width / 3;
    const indent = side ? pad + CHOICE_INDENT : 2;
    options.forEach((o, i) => {
      const names = permissionLines(o.label, Math.max(2, width - 2), true);
      const notes = o.description ? permissionLines(o.description, Math.max(2, width - indent), true) : [];
      const color = pickable ? ink.focus : undefined;
      const head = <Text wrap="truncate-end"><Text color={color}>{(pickable ? "› " : "· ") + names[0]}</Text>
        {side && notes[0] && <Text dimColor>{" ".repeat(pad - labelCells(o.label) + 2) + notes[0]}</Text>}</Text>;
      items.push(pickable ? <Button plain key={"choice:" + row.pending!.id + ":" + i} onPress={() => fill(o.label)}>{head}</Button> : head);
      for (const name of names.slice(1)) items.push(<Text color={color} wrap="truncate-end">{"  " + name}</Text>);
      for (const note of side ? notes.slice(1) : notes) items.push(<Text dimColor wrap="truncate-end">{" ".repeat(indent) + note}</Text>);
    });
  }
  if (asked.length > 1) items.push(<Text dimColor wrap="truncate-end">One answer applies to every question.</Text>);
  return items;
}

const chatKey = (row: AgentRow) => "acp:" + row.instance + ":" + (row.pending?.id ?? "prompt");

export async function openChat($: EngineInterface, target: AgentRow, from: "agents" | "team" | "peers", server?: string) {
  if ((await location($)).page !== from) return false;
  await changeManager($, { selected: target.instance, page: "list", tab: "chat", picker: "", filter: "", offset: 0,
    rename: "", option: "", confirm: "", notice: "" });
  await selectAgent($, target.id);
  if (from !== "agents") await navigate($, { page: "agents", peer: "" });
  return loadChatAndFocus($, target, server);
}

export async function loadChatAndFocus($: EngineInterface, target: AgentRow, server?: string) {
  const view = await refreshSnapshot($, false, true);
  if (!view?.manager || (server && view.manager.server !== server)) return false;
  const row = view.rows.find(r => r.id === target.id && r.instance === target.instance);
  if (!row?.revision) return false;
  if (row.accessWarning || row.handoff || row.origin === "team" || (row.pending ? row.pending.kind !== "question" : !row.canSend)) return true;
  const key = chatKey(row);
  const [ui, nav, id, receipt] = await Promise.all([getManager($), location($), selectedId($), deliveryState($, key)]);
  if (nav.page === "agents" && ui.page === "list" && ui.tab === "chat" && !ui.busy && id === row.id && ui.selected === row.instance
    && receipt?.state !== "sending" && receipt?.state !== "unknown" && !(row.pending && receipt?.state === "queued")) {
    await focusField($, key);
  }
  return true;
}

// size.room is the chat's height; size.rows reports the rows drawn below a question so the chat can give way to the box and its Send.
export async function agentComposer($: EngineInterface, e: RenderInput<"Pane">, row: AgentRow, size: { rows: number; room?: number } = { rows: 0 }) {
  const { Box, Button, Text, Input } = $.ui.resolve(e);
  if (!row.instance || !row.revision) return <Text dimColor>Waiting for session details…</Text>;
  const key = chatKey(row);
  const last = await deliveryState($, key);
  const pending = row.pending;
  const shortPane = e.props.scroll.bodyRows < MIN_EDITOR_ROWS;
  if (pending?.kind === "permission") return null;
  if (row.accessWarning) return null;
  const value = await getDraft($, key);
  const stale = last?.handoffFrom && (!value || last.draftHash !== await fingerprint(value));
  const delegated = last?.handoffFrom && last.handoffFrom === row.delegatedFrom;
  const superseded = turnProblem(row) && (delegated || (!last?.handoffFrom && last?.state === "queued"));
  const receipt = stale || superseded ? undefined : delegated
    ? { ...last, state: "queued" as const, message: "Claude started the delegated turn" } : last;
  const enhanced = !!(await getView($)).manager;
  const manager = !pending && enhanced;
  const tight = e.props.bodyColumns < ACTION_COLUMNS;
  const reserved = manager && row.handoff;
  const inlineReceipt = shortPane && manager && row.canSend && !reserved && receipt?.state === "queued";
  const directSuccess = manager && receipt?.state === "queued" && !receipt.handoffFrom;
  const answered = pending && (receipt?.state === "queued" || receipt?.state === "unknown");
  const status = receipt && (!directSuccess || (inlineReceipt && !value)) && <Text wrap={inlineReceipt ? "truncate-end" : undefined}
    color={receipt.state === "error" ? "error" : receipt.state === "unknown" ? "warning" : ink.quiet}>{receipt.message}</Text>;
  const clear = reserved && !!value && receipt?.state !== "sending" &&
    <Button plain key={"clear:" + key} onPress={() => clearDraft($, key, value)}>Clear pane task</Button>;
  // Enter passes what was in the box when it was pressed; a button sends what this frame drew.
  const sendTo = async (route: "via" | "direct", expected = value) => {
    const [id, view, text, delivery, nav, ui] = await Promise.all([
      selectedId($), getView($), getDraft($, key), deliveryState($, key), location($), getManager($),
    ]);
    const live = view.rows.find(r => r.id === id);
    if (nav.page !== "agents" || (view.manager && (ui.tab !== "chat" || ui.selected !== row.instance))
      || !live || !view.shown || view.notice || live.id !== row.id || live.instance !== row.instance
      || live.revision !== row.revision || live.accessWarning || !expected.trim() || text !== expected || delivery?.state !== last?.state
      || (pending ? !await selected($, row) : !live.canSend || live.pending || live.handoff)) return;
    if (route === "direct") return submit($, row, key, expected);
    await handoff($, row, key, expected);
    await refresh($);
  };
  onEnter(key, async () => { const text = await getDraft($, key); if (text.trim()) await sendTo("direct", text); });
  const hints = !pending && /^\/[^\s]*$/.test(value)
    ? row.commands?.filter(name => name.startsWith(value.slice(1))).slice(0, MAX_HINTS) : undefined;
  const width = e.props.bodyColumns;
  const cells = (text = "") => Math.max(1, Math.ceil(labelCells(text) / Math.max(1, width)));
  // An empty box draws no actions: two dim buttons side by side read as one.
  const typed = !!value.trim();
  const actions = typed || (inlineReceipt && !!status);
  const cost = tight ? "May cost" : "May cost money";
  const verb = pending ? "Reply" : "Send";
  const named = verb + " to " + clean(row.agent);
  const sendLabel = labelCells(cost + " " + named) + (manager ? " Via Claude".length : 0) <= width ? named : verb;
  const separate = !inlineReceipt && (!shortPane || receipt?.state !== "queued" || manager || pending) && !!status;
  const notice = row.status === "running" ? "You can message " + clean(row.agent) + " when it finishes." : row.status === "needs_input"
    ? row.origin === "user" ? "Unsupported request · stop this turn" : "Claude must answer this request"
    : row.configNotice ? "Check Details" : "Waiting for Claude to collect this turn";
  const reservation = "Reserved for one send · expires after 15 min · revoke in Details";
  size.rows = (separate ? cells(receipt?.message) : 0) + (reserved ? cells(reservation) + Number(!!value)
    : receipt?.state === "sending" || answered ? 0
    : row.canSend || pending ? (shortPane ? 1 : 2) + Number(actions) + (hints?.length || 0)
    : cells(notice));
  return <Box flexDirection="column">
    {pending && await question($, e, row, key, size.room)}
    {separate && status}
    {reserved ? <Box flexDirection="column">
      <Text color="warning">{reservation}</Text>
      {value && <Box gap={1}>{clear}<Text dimColor wrap="truncate-end">Pane task: {clean(value)}</Text></Box>}
    </Box> : receipt?.state === "sending" || answered ? null : row.canSend || pending ? <Box flexDirection="column">
      <Box flexDirection="column" backgroundColor={ink.surface}>
        <Input key={key} label={pending ? "Reply" : manager ? "Task" : "You"} value={value} rows={shortPane ? 1 : 2}
          placeholder={tight ? pending ? "Answer…" : "Message…" : pending ? "Answer this question"
            : manager ? "What should " + row.agent + " do?" : "Message " + row.agent}
          submitLabel={tight ? "" : pending ? "reply" : "send"} onInput={text => draft($, key, text)}
          onSubmit={async text => { await draft($, key, text); if (text.trim()) await sendTo("direct", text); }} />
      </Box>
      {actions && <Box gap={1} justifyContent="space-between">
        <Box gap={1} flexShrink={1}>
          {typed && <Text color="warning">{cost}</Text>}
          {typed && <Button key={"send:" + key} plain onPress={() => sendTo("direct")}><Text {...primaryAction}>{sendLabel}</Text></Button>}
          {inlineReceipt && status && <Box flexShrink={1}>{status}</Box>}
        </Box>
        {manager && typed && <Button plain key={"via:" + key} onPress={() => sendTo("via")}><Text color={ink.focus}>Via Claude</Text></Button>}
      </Box>}
      {hints?.map(name => <Button key={"cmd:" + name} plain onPress={() => draft($, key, "/" + name)}>
        <Text color="suggestion">/{name}</Text>
      </Button>)}
    </Box> : <Text dimColor>{notice}</Text>}
  </Box>;
}
