import type { EngineInterface, RenderChildren, RenderInput } from "claude-code";
import { ink, labelCells, paneGrid } from "./appearance";
import type { AgentRow, ManagerUI, ConfigChoice } from "../types";
import { agentComposer, loadChatAndFocus, turnProblem } from "./composer";
import { changeManager } from "./controls";
import { focusField } from "./form-focus";
import { turnControl } from "./stop";
import { manage, patchManager } from "./manage";
import { toggleAgent } from "./activity";
import { active, badge, clean, duration, quotedPath } from "./model";

type Pane = RenderInput<"Pane">;
type Target = { session: string; revision: string };
const PICK_SIZE = 6;
const MAX_FILTER = 80;
const SHORT_ROWS = 10;
// Input label row, action row and one row for a receipt or command hints.
const EARLIER_ROWS = 4;
const MAX_REPLY_ROWS = 8;
const TALL = 20;
const MAX_PROMPT_ROWS = 4;
const NARROW = 34;
const WIDE = 56;
// Below this height every row carries content; blocks sit flush.
const GAP_ROWS = 18;
// Few enough that FILES is on screen when Details opens; the transcript holds the rest.
const ACTIVITY_ROWS = 3;
const PREVIEW_CHARS = 2048;
const RESET = { picker: "", filter: "", offset: 0, confirm: "", rename: "", option: "", notice: "" };

export function transcriptGap($: EngineInterface, e: Pane, cause?: string) {
  const { Text } = $.ui.resolve(e);
  return cause && <Text color="warning">Transcript incomplete · could not be written ({clean(cause)})</Text>;
}

export function copyPath($: EngineInterface, e: Pane, key: string, path: string, kind = "log") {
  const { Button } = $.ui.resolve(e);
  return <Button plain dimColor key={key} onPress={async press => {
    const copied = await $.ui.copy({ text: path, surface: press.surface });
    $.ui.toast(copied.isCopied ? (kind === "report" ? "Report" : "Log") + " path copied" : "Clipboard unavailable");
  }}>{kind === "log" ? "Copy path to full log" : "Copy " + kind + " path"}</Button>;
}

// The message box and its action row must stay on screen, so the chat takes only the rows left over.
async function chat($: EngineInterface, e: Pane, ui: ManagerUI, row: AgentRow, room: number) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { scroll } = e.props;
  const compact = scroll.bodyRows < SHORT_ROWS;
  const gaps = scroll.bodyRows >= GAP_ROWS;
  const turns = row.chat || [];
  const latest = turns.at(-1);
  const response = row.response || latest?.response;
  const earlier = ui.option === "earlier";
  const size = { rows: 0, room };
  const editor = await agentComposer($, e, row, size);
  const agent = clean(row.agent);
  const said = (who: string, color: string, text: string, max?: number, dim?: boolean) =>
    <Text dimColor={dim} maxLines={max}><Text bold color={color}>{who} · </Text>{text}</Text>;
  const asker = (origin: string) => origin === "user" ? "You" : "Claude";
  const config = !row.accessWarning && row.configNotice && <Text color="warning">{row.configNotice}</Text>;
  // A waiting question is the one thing to act on, so it leads.
  const editorFirst = !!row.pending;
  const editorRows = size.rows + Number(gaps);
  let rest = room - (editorFirst ? 0 : editorRows) - Number(!!config);
  const current = !!row.current && !row.pending && rest >= 3;
  const more = turns.length > 1 && (earlier || rest - Number(current) >= 3);
  rest -= Number(current) + Number(more);
  const earlierShown = earlier ? turns.slice(0, -1).slice(-Math.max(1, Math.floor((rest - 2) / EARLIER_ROWS))) : [];
  rest -= earlierShown.length * EARLIER_ROWS;
  // The agent's reply outranks the task it was given, so the task is cut first.
  const { width } = paneGrid(e);
  const wrapped = (text = "") => text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(labelCells(agent + " · " + line) / width)), 0);
  // In the shortest panes the chat gives way entirely so the box and its Send stay on screen.
  const lines = Math.max(0, Math.min(MAX_REPLY_ROWS, response ? wrapped(response.slice(0, PREVIEW_CHARS)) : 1, rest > 1 ? rest - Number(!!latest) : rest));
  const prompt = Math.max(0, Math.min(compact ? 1 : scroll.bodyRows < TALL ? 2 : MAX_PROMPT_ROWS, rest - lines));
  return <Box flexDirection="column">
    {config}
    {editorFirst && editor}
    {more && <Button plain dimColor key="earlier" onPress={() => patchManager($, { option: earlier ? "" : "earlier" })}>
      {earlier ? "Hide earlier turns" : "Earlier turns · " + (turns.length - 1)}
    </Button>}
    {earlierShown.map(turn => <Box flexDirection="column" marginBottom={1}>
      {said(asker(turn.origin), ink.quiet, turn.prompt.slice(0, PREVIEW_CHARS), 1, true)}
      {turn.response && said(agent, ink.quiet, turn.response, EARLIER_ROWS - 2)}
    </Box>)}
    {latest && prompt > 0 && said(asker(latest.origin), ink.accent, latest.prompt.slice(0, PREVIEW_CHARS), prompt)}
    {response && lines > 0 && said(agent, ink.focus, response.slice(0, PREVIEW_CHARS), lines)}
    {current && <Text color={ink.quiet} maxLines={1}>{row.current}</Text>}
    {!editorFirst && <Box marginTop={gaps ? 1 : 0} flexDirection="column">{editor}</Box>}
  </Box>;
}

function confirmClose($: EngineInterface, e: Pane, row: AgentRow, target: Target) {
  const { Box, Button, Text } = $.ui.resolve(e);
  return <Box flexDirection="column">
    <Text bold>Close {row.alias ? clean(row.alias) + " · " : ""}{clean(row.agent)}?</Text>
    <Text>{clean(row.id)}</Text>
    {row.accessWarning && <Text color="error">{row.accessWarning}</Text>}
    {active(row) && <Text color="warning">Active turn will stop{row.origin === "claude" ? " (Claude)" : ""}.</Text>}
    {(row.pending || row.status === "needs_input") && <Text color="warning">Pending requests will be declined.</Text>}
    {row.uncollected && <Text color="warning">Uncollected output will no longer be available to Claude.</Text>}
    {row.handoff && <Text color="warning">The pending handoff will be revoked.</Text>}
    <Text>Ends this session. Transcript kept.</Text>
    <Box gap={1} flexWrap="wrap">
      <Button key="cancel-close" onPress={() => patchManager($, RESET)}>Keep open</Button>
      <Button key="confirm-close" onPress={() => manage($, { op: "close", ...target })}><Text color="error">Close session</Text></Button>
    </Box>
  </Box>;
}

function picker($: EngineInterface, e: Pane, ui: ManagerUI, choice: ConfigChoice, target: Target) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const filter = ui.filter || "";
  const matches = choice.options.filter(o => (o.name + " " + o.value).toLowerCase().includes(filter.trim().toLowerCase()));
  const offset = ui.offset || 0;
  const change = (value: string) => patchManager($, { filter: value.slice(0, MAX_FILTER), offset: 0 });
  return <Box flexDirection="column">
    <Box justifyContent="space-between">
      <Text bold color={ink.focus}>{choice.name}</Text>
      <Button key="cancel-picker" onPress={() => patchManager($, RESET)}>Cancel</Button>
    </Box>
    {choice.options.length > PICK_SIZE && <Input key="find-option" label="Filter" value={filter} placeholder="Search options" onInput={change} onSubmit={change} />}
    {!matches.length && <Text dimColor>No matching options</Text>}
    {matches.slice(offset, offset + PICK_SIZE).map(o => o.value === choice.current
      ? <Text bold color="success">✓ {o.name}</Text>
      : <Button key={"pick:" + choice.id + ":" + o.value} plain onPress={() => manage($, {
        op: "configure", ...target, id: choice.id, value: o.value,
      })}><Text color={ink.focus}>› </Text>{o.name}</Button>)}
    {matches.length > PICK_SIZE && <Box gap={1} flexWrap="wrap">
      {offset > 0 && <Button key="previous" onPress={() => patchManager($, { offset: offset - PICK_SIZE })}>Prev</Button>}
      <Text dimColor>{offset + 1}–{Math.min(offset + PICK_SIZE, matches.length)} / {matches.length}</Text>
      {offset + PICK_SIZE < matches.length && <Button key="next" onPress={() => patchManager($, { offset: offset + PICK_SIZE })}>Next</Button>}
    </Box>}
  </Box>;
}

type Manage = { picking?: RenderChildren; actions?: RenderChildren; config?: RenderChildren };

async function settings($: EngineInterface, e: Pane, ui: ManagerUI, row: AgentRow, target: Target): Promise<Manage> {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const alias = "alias:" + row.instance;
  const renameKey = JSON.stringify([row.instance, target.revision, row.alias]);
  const change = (rename: string) => patchManager($, { rename });
  const frozen = active(row) || row.uncollected || row.handoff || row.accessWarning;
  const choiceKey = (id: string) => "config:" + target.revision + ":" + id;
  const picking = row.settings?.find(c => c.writable && choiceKey(c.id) === ui.picker);
  if (!frozen && picking) return { picking: picker($, e, ui, picking, target) };
  // Mode repeats the session's permission, which the top rows already show beside the sandbox.
  const choices = row.settings?.filter(c => c.id.toLowerCase() !== "mode") || [];
  const actions = <Box flexDirection="column">
    {ui.option === renameKey ? <Box flexDirection="column">
      <Input key={alias} label="Alias" value={ui.rename} submitLabel="edit" onInput={change} onSubmit={change} />
      <Box gap={1}>
        <Button plain key="cancel-rename" onPress={() => patchManager($, RESET)}>Cancel</Button>
        {ui.rename.trim() !== (row.alias || "") && <Button key="save-alias" variant="primary"
          onPress={() => manage($, { op: "rename", ...target, alias: ui.rename.trim() })}>Save alias</Button>}
      </Box>
    </Box> : <Box gap={1} flexWrap="wrap">
      {!row.handoff && <Button key="rename" onPress={async () => {
        await patchManager($, { ...RESET, rename: row.alias || "", option: renameKey });
        await focusField($, alias);
      }}>Rename</Button>}
      {active(row) ? await turnControl($, e, row, "stop-details")
        : <Button key="close" onPress={() => patchManager($, { ...RESET, confirm: closeKey(row) })}>Close session…</Button>}
    </Box>}
    {row.handoff && <Button key="revoke" onPress={() => manage($, { op: "revoke", ...target })}>Revoke handoff</Button>}
  </Box>;
  const config = (row.configNotice || choices.length > 0) && <Box flexDirection="column">
    {row.configNotice && <Text color="warning">{row.configNotice}</Text>}
    {choices.map(choice => {
      const { id, name, current, options } = choice;
      const actual = options.find(option => option.value === current);
      if (!choice.writable || options.length < 2 || !actual) return <Text dimColor>{name} · {actual?.name || current} · fixed for this session</Text>;
      if (frozen) return <Text dimColor>{name} · {actual.name} · can't change now</Text>;
      return <Box gap={1} justifyContent="space-between">
        <Text wrap="truncate-end">{name} · {actual.name}</Text>
        <Button key={choiceKey(id)} onPress={() => patchManager($, { ...RESET, picker: choiceKey(id) })}>Change</Button>
      </Box>;
    })}
  </Box>;
  return { actions, config };
}

// A new turn or warning needs a fresh decision, even when the tab stays selected.
function closeKey(row: AgentRow) {
  return JSON.stringify([row.id, row.instance, row.revision, row.alias, row.status, row.owner, row.pending?.id, row.uncollected, row.handoff, row.accessWarning]);
}

function section($: EngineInterface, e: Pane, title: string, body: RenderChildren) {
  const { Box, Text } = $.ui.resolve(e);
  return <Box flexDirection="column" marginTop={1}><Text bold color={ink.quiet}>{title}</Text>{body}</Box>;
}

async function details($: EngineInterface, e: Pane, ui: ManagerUI, row: AgentRow, target: Target) {
  const { Box, Text } = $.ui.resolve(e);
  const { picking, actions, config } = await settings($, e, ui, row, target);
  if (picking) return picking;
  return <Box flexDirection="column">
    {row.pending && <Text bold color="warning">▌ Question waiting in Chat</Text>}
    {ui.confirm && <Text color="warning">Session changed. Review before closing.</Text>}
    {actions}
    {section($, e, "ACTIVITY", <Box flexDirection="column">
      {row.current && <Text color={ink.focus}>{row.current}</Text>}
      {row.recent.slice(-(ACTIVITY_ROWS - Number(!!row.current))).map(line => <Text>{line}</Text>)}
      {!row.current && !row.recent.length && <Text dimColor>No tool activity yet</Text>}
      {transcriptGap($, e, row.transcriptIncomplete)}
      {copyPath($, e, "copy", row.transcript)}
    </Box>)}
    {section($, e, "FILES · agent-reported, not Git status",
      row.files?.length ? <Box flexDirection="column">{row.files.map(path => <Text>{path}</Text>)}</Box> : <Text dimColor>No files reported</Text>)}
    {section($, e, "SESSION", <Box flexDirection="column">
      {row.label && <Text maxLines={2}>Task · {clean(row.label)}</Text>}
      <Text wrap="truncate-start">{quotedPath(row.cwd)}</Text>
      {row.telemetry?.model && <Text dimColor wrap="truncate-end">Model · {clean([row.telemetry.model, row.telemetry.effort].filter(Boolean).join(" · "))}</Text>}
      {row.reportFailed ? <Text color="warning">Private report not saved</Text> : row.report && <Box flexDirection="column">
        <Text>Private report · {quotedPath(row.report)}</Text>
        {copyPath($, e, "copy-report", row.report, "report")}
      </Box>}
    </Box>)}
    {config && section($, e, "CONFIGURATION", config)}
  </Box>;
}

// One way back and one main action: everything about the session beyond its chat sits in Details.
// Every screen below Sessions names where its way back goes and how many asks wait there.
export function backTo(origin: string, asks: number, narrow: boolean) {
  const place = "‹ " + (narrow && origin === "All sessions" ? "All" : origin);
  return [place, asks > 0 ? narrow ? " " + asks + "!" : " · " + asks + (asks === 1 ? " ask" : " asks") : ""] as const;
}

export async function detail($: EngineInterface, e: Pane, ui: ManagerUI, row: AgentRow, asks = 0, origin = "Sessions") {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { inset } = paneGrid(e);
  const { bodyColumns, scroll } = e.props;
  const narrow = bodyColumns < NARROW;
  const wide = bodyColumns >= WIDE;
  const short = scroll.bodyRows < SHORT_ROWS;
  const gaps = scroll.bodyRows >= GAP_ROWS;
  const open = ui.tab !== "chat";
  const [place, waiting] = backTo(origin, asks, narrow);
  const sessions = <Button plain key={"row:" + row.id} onPress={() => toggleAgent($, row.id)}>
    <Text color={ink.focus}>{place}</Text>{waiting && <Text bold color="warning">{waiting}</Text>}
  </Button>;
  const pad = (body: RenderChildren) => <Box flexDirection="column" paddingX={inset}>{body}</Box>;
  if (!row.instance || !row.revision) return pad(<Box flexDirection="column">{sessions}<Text dimColor>Waiting for session details…</Text></Box>);
  const target = { session: row.id, revision: row.revision };
  if (open && ui.confirm && ui.confirm === closeKey(row)) return pad(confirmClose($, e, row, target));
  const state = badge(row);
  const question = row.pending?.kind === "question";
  const status = <Text bold={question} color={question ? "warning" : state.color} wrap="truncate-end">
    {question ? "▌ Question" : state.text}{row.seconds !== undefined && row.seconds >= 1 ? " · " + duration(row.seconds) : ""}
  </Text>;
  const sandbox = row.sandbox === "none" ? "no sandbox" : row.sandbox && clean(row.sandbox);
  const setting = row.settings?.find(c => c.id.toLowerCase() === "mode");
  const named = setting?.options.find(o => o.value === setting.current)?.name || setting?.current || row.telemetry?.mode;
  const mode = named && clean(named);
  const access = [sandbox, mode].filter(Boolean).join(" · ");
  // The sandbox is what a reader must not miss, so it never yields to the task or the mode.
  const reach = <Box flexShrink={0}><Text color={ink.quiet}>{sandbox || mode}</Text></Box>;
  const rest = sandbox && mode && <Box flexShrink={1}><Text color={ink.quiet} wrap="truncate-end">· {mode}</Text></Box>;
  const name = clean(row.alias || row.agent) + (row.label ? " · " + clean(row.label) : "");
  const stop = !open && active(row) && await turnControl($, e, row, "stop-chat", narrow || short);
  // Answering needs the question and its choices more than the sandbox and mode, which the Details tab still shows.
  const fold = !open && question && short && !wide;
  const reachRow = !wide && !fold && !!(access || stop);
  const back = <Button plain key="tab:chat" onPress={async () => {
    await changeManager($, { ...RESET, tab: "chat" });
    await loadChatAndFocus($, row);
  }}><Text color={ink.focus}>‹ Chat</Text></Button>;
  const more = <Button plain key="tab:settings" onPress={() => patchManager($, { ...RESET, tab: "settings" })}>
    <Text color={ink.focus}>Details ›</Text>
  </Button>;
  const problem = !open && turnProblem(row);
  const above = 2 + Number(gaps) * 2 + Number(reachRow) + Number(!!row.accessWarning) + Number(!!problem);
  return pad(<Box flexDirection="column">
    <Box gap={1} justifyContent="space-between">{open ? back : sessions}{!open && more}</Box>
    <Box gap={1} justifyContent="space-between" marginTop={gaps ? 1 : 0}>
      <Box flexShrink={1} gap={1}>
        <Box flexShrink={1}><Text bold wrap="truncate-end">{name}</Text></Box>
        {wide && access && <Box flexShrink={0}><Text color={ink.quiet}>·</Text></Box>}{wide && access && reach}{wide && rest}
      </Box>
      <Box gap={1} flexShrink={0}>{fold && stop ? stop : status}{wide && stop}</Box>
    </Box>
    {reachRow && <Box gap={1} justifyContent="space-between">
      <Box flexShrink={1} gap={1}>{access && reach}{rest}</Box>
      {stop}
    </Box>}
    {row.accessWarning && <Text bold color="error" maxLines={short ? 1 : undefined}>{row.accessWarning}</Text>}
    {problem && <Text bold color="error" wrap={short ? "truncate-end" : undefined}>{problem}</Text>}
    <Box flexDirection="column" marginTop={gaps ? 1 : 0}>
      {open ? await details($, e, ui, row, target) : await chat($, e, ui, row, scroll.bodyRows - above)}
    </Box>
  </Box>);
}
