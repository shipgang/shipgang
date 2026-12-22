import type { EngineInterface, RenderInput } from "claude-code";
import type { AgentRow } from "../types";
import { deliveryState, getDraft, getView, review, reviewingId, selectAgent, selectedId } from "./state";
import { ink, primaryAction } from "./appearance";
import { selected } from "./stop";
import { location, navigate } from "./peers";
import { changeManager, getManager } from "./controls";
import { badge, clean, SERVER, short } from "./model";
import { refresh, refreshSnapshot } from "./activity";
import { focusField } from "./form-focus";
import { clearDraft, deliver, draft, fingerprint } from "./outbox";
import { deliveryReceipt } from "./deadline";
import { handoff } from "./handoff";
import { notVerified } from "../shared/helper-exit";

const MAX_HINTS = 4;
const ACTION_COLUMNS = 35;
const SEND_ROW = 54;
const MIN_EDITOR_ROWS = 10;
const ERROR_LENGTH = 180;
const INTENT_MS = 3000;

export async function submit($: EngineInterface, row: Pick<AgentRow, "id" | "revision" | "agent" | "pending">, key: string, value: string, repaint = true) {
  await deliver($, key, value, async () => {
    const action = { session: row.id, revision: row.revision, message: value,
      ...(row.pending && { request: row.pending.id }) };
    const root = $.plugin.root;
    const proof = await $.process.run(["node", root + "/dist/intent.mjs"], {
      cwd: root, timeoutMs: INTENT_MS, stdin: JSON.stringify(action),
    }).catch(() => undefined);
    const intent = proof?.stdout.trim();
    if (!proof || proof.exitCode !== 0 || proof.isStdoutTruncated || !intent || !/^[a-f0-9-]{36}$/.test(intent)) {
      return { state: "error", message: notVerified(proof?.exitCode) };
    }
    const result = await deliveryReceipt($, $.mcp.call(SERVER, "agent_panel", { ...action, intent }));
    if (result.isError) return {
      state: "error", message: clean(result.content[0]?.text || "Submission refused").slice(0, ERROR_LENGTH),
    };
    return { state: "queued", message: row.pending ? "Answer submitted" : "Sent to " + row.agent };
  });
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
const PAGER_WIDTH = 18;
const QUESTION_LABEL = "▌ Question · ";
const WIDE = 56;

async function question($: EngineInterface, e: RenderInput<"Pane">, row: AgentRow) {
  const { Box, Text, Button } = $.ui.resolve(e);
  const pending = row.pending!;
  const { bodyColumns: width, scroll } = e.props;
  const short = scroll.bodyRows < MIN_EDITOR_ROWS;
  const rows = short ? 1 : Math.min(QUESTION_ROWS, Math.max(1, scroll.bodyRows - MIN_EDITOR_ROWS));
  const inlinePager = short && width >= WIDE;
  const label = short && !inlinePager ? "▌ ? " : QUESTION_LABEL;
  const available = Math.max(2, width - label.length - 2);
  const lines = permissionLines(pending.text, available, true);
  const paged = lines.length > rows;
  const body = paged && inlinePager ? permissionLines(pending.text, available - PAGER_WIDTH, true) : lines;
  const total = Math.ceil(body.length / rows);
  const binding = await fingerprint(JSON.stringify([row.id, row.instance, row.revision, pending, width, rows]));
  const reading = await reviewingId($);
  const page = reading.startsWith(binding + ":") ? Number(reading.slice(binding.length + 1)) : 0;
  const move = async (to: number) => {
    if (await selected($, row) && await reviewingId($) === reading) await review($, binding + ":" + to);
  };
  return <Box flexDirection={inlinePager ? "row" : "column"} justifyContent="space-between">
    <Box><Text color="warning" bold>{label}</Text><Box key="question-text"><Text>{body.slice(page * rows, (page + 1) * rows).join("\n")}</Text></Box></Box>
    {paged && <Box gap={1}>
      {page > 0 && <Button plain key={"prev:" + pending.id} onPress={() => move(page - 1)}>‹</Button>}
      <Text color={ink.quiet}>{page + 1}/{total}</Text>
      {page + 1 < total && <Button plain key={"next:" + pending.id} onPress={() => move(page + 1)}>Next</Button>}
    </Box>}
  </Box>;
}

const chatKey = (row: AgentRow) => "acp:" + row.instance + ":" + (row.pending?.id ?? "prompt");

export async function openChat($: EngineInterface, target: AgentRow, from: "agents" | "map" | "peers", server?: string) {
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

export async function agentComposer($: EngineInterface, e: RenderInput<"Pane">, row: AgentRow) {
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
  const framed = enhanced && !shortPane;
  const tight = e.props.bodyColumns < ACTION_COLUMNS;
  const brief = e.props.bodyColumns < SEND_ROW;
  const reserved = manager && row.handoff;
  const inlineReceipt = shortPane && manager && row.canSend && !reserved && receipt?.state === "queued";
  const directSuccess = manager && receipt?.state === "queued" && !receipt.handoffFrom;
  const answered = pending && (receipt?.state === "queued" || receipt?.state === "unknown");
  const status = receipt && (!directSuccess || (inlineReceipt && !value)) && <Text wrap={inlineReceipt ? "truncate-end" : undefined}
    color={receipt.state === "error" ? "error" : receipt.state === "unknown" ? "warning" : ink.quiet}>{receipt.message}</Text>;
  const clear = manager && !!value && receipt?.state !== "sending" &&
    <Button plain key={"clear:" + key} onPress={() => clearDraft($, key, value)}>{reserved ? "Clear pane task" : "Clear"}</Button>;
  const sendTo = async (route: "via" | "draft" | "direct") => {
    const [id, view, text, delivery, nav, ui] = await Promise.all([
      selectedId($), getView($), getDraft($, key), deliveryState($, key), location($), getManager($),
    ]);
    const live = view.rows.find(r => r.id === id);
    if (nav.page !== "agents" || (view.manager && (ui.tab !== "chat" || ui.selected !== row.instance))
      || !live || !view.shown || view.notice || live.id !== row.id || live.instance !== row.instance
      || live.revision !== row.revision || live.accessWarning || text !== value || delivery?.state !== last?.state
      || (pending ? !await selected($, row) : !live.canSend || live.pending || live.handoff)) return;
    if (route === "direct") return submit($, row, key, value);
    await handoff($, row, key, value, route);
    await refresh($);
  };
  const hints = !pending && /^\/[^\s]*$/.test(value)
    ? row.commands?.filter(name => name.startsWith(value.slice(1))).slice(0, MAX_HINTS) : undefined;
  return <Box flexDirection="column">
    {pending && await question($, e, row)}
    {!inlineReceipt && (!shortPane || receipt?.state !== "queued" || manager || pending) && status}
    {reserved ? <Box flexDirection="column">
      <Text color="warning">Reserved for one send · expires after 15 min · revoke in Manage</Text>
      {value && <Box gap={1}>{clear}<Text dimColor wrap="truncate-end">Pane task: {clean(value)}</Text></Box>}
    </Box> : receipt?.state === "sending" || answered ? null : row.canSend || pending ? <Box flexDirection="column">
      <Box flexDirection="column" backgroundColor={ink.surface}>
        <Input key={key} label={pending ? "Reply" : manager ? "Task" : "You"} value={value} rows={shortPane ? 1 : 2}
          placeholder={tight ? pending ? "Answer…" : "Message…" : pending ? "Answer this question"
            : manager ? "What should " + row.agent + " do?" : "Message " + row.agent + " · " + short(row)}
          submitLabel={tight ? "" : "keep draft"} onInput={text => draft($, key, text)}
          onSubmit={text => draft($, key, text)} />
      </Box>
      <Box gap={1} flexWrap="wrap">
        {value.trim() && <Text color="warning">{tight ? "May cost" : "May cost money"}</Text>}
        <Button key={"send:" + key} plain onPress={() => sendTo("direct")}>
          <Text {...(value.trim() ? primaryAction : { color: ink.quiet })}>{pending ? "Reply" : manager && !brief ? "Send direct" : "Send"}</Text>
        </Button>
        {manager && <Button plain key={"via:" + key} onPress={() => sendTo("via")}><Text {...(value.trim() ? primaryAction : { color: ink.quiet })}>Via Claude</Text></Button>}
        {manager && <Button plain key={"draft:" + key} onPress={() => sendTo("draft")}><Text color={ink.focus}>Draft</Text></Button>}
        {clear}
        {inlineReceipt && status && <Box flexShrink={1}>{status}</Box>}
      </Box>
      {hints?.map(name => <Button key={"cmd:" + name} plain onPress={() => draft($, key, "/" + name)}>
        <Text color="suggestion">/{name}</Text>
      </Button>)}
      {!value && !!row.commands?.length && !pending && <Button key="commands" plain dimColor onPress={() => draft($, key, "/")}>/ Commands</Button>}
      {framed && manager && !value && !row.stop && <Box flexDirection="column" marginTop={1}>
        <Text dimColor>Send directly to {row.agent}, or use Claude:</Text>
        <Text><Text color="merged">Via Claude</Text>  Add context and delegate</Text>
        <Text><Text color="merged">Draft</Text>       Review in the main chat</Text>
      </Box>}
    </Box> : <Text dimColor>{row.status === "running" ? "Follow up after this turn" : row.status === "needs_input"
      ? row.origin === "user" ? "Unsupported request · stop this turn" : "Claude must answer this request"
      : row.configNotice ? "Check Manage" : "Waiting for Claude to collect this turn"}</Text>}
  </Box>;
}
