import type { EngineInterface, RenderInput } from "claude-code";
import { ink, marker } from "./appearance";
import { profile } from "./inbox";
import type { AgentRow, ManagerUI, ConfigChoice } from "../types";
import { agentComposer, loadChatAndFocus, turnProblem } from "./composer";
import { changeManager } from "./controls";
import { focusField } from "./form-focus";
import { turnControl } from "./stop";
import { manage, patchManager } from "./manage";
import { active, badge, clean, duration, quotedPath } from "./model";

type Pane = RenderInput<"Pane">;
type Target = { session: string; revision: string };
const TABS = ["chat", "activity", "files", "settings"] as const;
const FULL_TABS = 42;
const STOP_WITH_TABS = 56;
const PICK_SIZE = 6;
const MAX_FILTER = 80;
const DETAIL_ROWS = 18;
const SHORT_TABS = "Chat Activity Files Manage".length + marker.length + 2;
const SHORT_ROWS = 10;
const INLINE_PROBLEM = 56;
const CHAT_CHROME = 9;
const MAX_REPLY_ROWS = 8;
const PREVIEW_CHARS = 2048;
const RESET = { picker: "", filter: "", offset: 0, confirm: "", rename: "", option: "", notice: "" };

export function transcriptGap($: EngineInterface, e: Pane, cause?: string) {
  const { Text } = $.ui.resolve(e);
  return cause && <Text color="warning">Transcript incomplete · could not be written ({clean(cause)})</Text>;
}

export function copyPath($: EngineInterface, e: Pane, key: string, path: string, kind = "transcript") {
  const { Button } = $.ui.resolve(e);
  return <Button plain dimColor key={key} onPress={async press => {
    const copied = await $.ui.copy({ text: path, surface: press.surface });
    $.ui.toast(copied.isCopied ? (kind === "report" ? "Report" : "Transcript") + " path copied" : "Clipboard unavailable");
  }}>Copy {kind} path</Button>;
}

async function chat($: EngineInterface, e: Pane, ui: ManagerUI, row: AgentRow) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const compact = e.props.scroll.bodyRows < SHORT_ROWS;
  const lines = Math.min(MAX_REPLY_ROWS, Math.max(1, e.props.scroll.bodyRows - CHAT_CHROME));
  const turns = row.chat || [];
  const latest = turns.at(-1);
  const response = row.response || latest?.response;
  const earlier = ui.option === "earlier";
  const editor = await agentComposer($, e, row);
  const stopInTabs = compact && !!row.pending && e.props.bodyColumns >= STOP_WITH_TABS;
  const preview = <Box flexDirection="column">
    {latest && <Text maxLines={compact ? 1 : 2}><Text color={ink.accent} bold>{latest.origin === "user" ? "You" : "Claude"} · </Text>{latest.prompt.slice(0, PREVIEW_CHARS)}</Text>}
    {response && <Text maxLines={lines}><Text color={ink.focus} bold>{row.agent} · </Text>{response.slice(0, PREVIEW_CHARS)}</Text>}
    {row.current && !row.pending && <Text color={ink.quiet} maxLines={1}>{row.current}</Text>}
  </Box>;
  const config = !row.accessWarning && row.configNotice && <Text color="warning">{row.configNotice}</Text>;
  const actionsFirst = compact && row.canSend && turnProblem(row);
  const editorFirst = e.props.scroll.bodyRows < DETAIL_ROWS + MAX_REPLY_ROWS || !!row.pending || !!ui.notice;
  return <Box flexDirection="column">
    {!actionsFirst && config}
    {!stopInTabs && active(row) && row.revision && await turnControl($, e, row, "stop-chat")}
    {editorFirst && editor}
    {actionsFirst && config}

    {preview}
    {!editorFirst && editor}
    {turns.length > 1 && <Button plain dimColor key="earlier" onPress={() => patchManager($, { option: earlier ? "" : "earlier" })}>
      {earlier ? "Hide earlier turns" : "Earlier turns · " + (turns.length - 1)}
    </Button>}
    {earlier && turns.slice(0, -1).reverse().map(turn => <Box flexDirection="column" marginTop={1}>
      <Text dimColor maxLines={2}>{turn.origin === "user" ? "You" : "Claude"} · {turn.prompt.slice(0, PREVIEW_CHARS)}</Text>
      {turn.response && <Text maxLines={MAX_REPLY_ROWS}>{turn.response}</Text>}
    </Box>)}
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

async function settings($: EngineInterface, e: Pane, ui: ManagerUI, row: AgentRow, target: Target) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const alias = "alias:" + row.instance;
  const renameKey = JSON.stringify([row.instance, target.revision, row.alias]);
  const change = (rename: string) => patchManager($, { rename });
  const frozen = active(row) || row.uncollected || row.handoff || row.accessWarning;
  const choiceKey = (id: string) => "config:" + target.revision + ":" + id;
  const picking = row.settings?.find(c => c.writable && choiceKey(c.id) === ui.picker);
  if (!frozen && picking) return picker($, e, ui, picking, target);
  return <Box flexDirection="column">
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
      {active(row) && await turnControl($, e, row, "stop")}
      <Button key="close" onPress={() => patchManager($, { ...RESET, confirm: closeKey(row) })}><Text color="error">Close…</Text></Button>
    </Box>}
    {row.handoff && <Button key="revoke" onPress={() => manage($, { op: "revoke", ...target })}>Revoke handoff</Button>}
    <Box flexDirection="column" marginTop={1}>
      <Text bold color={ink.quiet}>CONFIGURATION</Text>
      {row.configNotice && <Text color="warning">{row.configNotice}</Text>}
      {!row.settings?.length && <Text dimColor>No live options advertised</Text>}
      {row.settings?.map(choice => {
        const { id, name, current, options } = choice;
        const actual = options.find(option => option.value === current);
        if (frozen || !choice.writable || id.toLowerCase() === "mode" || options.length < 2 || !actual) {
          return <Text dimColor>{name} · {actual?.name || current} (read-only)</Text>;
        }
        return <Box gap={1} justifyContent="space-between">
          <Text wrap="truncate-end">{name} · {actual.name}</Text>
          <Button key={choiceKey(id)} onPress={() => patchManager($, { ...RESET, picker: choiceKey(id) })}>Change</Button>
        </Box>;
      })}
    </Box>
    <Box flexDirection="column" marginTop={1}>
      <Text bold color={ink.quiet}>WORKSPACE</Text>
      <Text>{quotedPath(row.cwd)}</Text>
      <Text dimColor>Sandbox · {clean(row.sandbox)}</Text>
      {row.telemetry?.mode && <Text dimColor>Permission · {clean(row.telemetry.mode)}</Text>}
      <Text dimColor>{clean(row.agent)} · {clean(row.id)}</Text>
    </Box>
  </Box>;
}

// A new turn or warning needs a fresh decision, even when the tab stays selected.
function closeKey(row: AgentRow) {
  return JSON.stringify([row.id, row.instance, row.revision, row.alias, row.status, row.owner, row.pending?.id, row.uncollected, row.handoff, row.accessWarning]);
}

export async function detail($: EngineInterface, e: Pane, ui: ManagerUI, row: AgentRow) {
  const { Box, Button, Text } = $.ui.resolve(e);
  if (!row.instance || !row.revision) return <Text dimColor>Waiting for session details…</Text>;
  const target = { session: row.id, revision: row.revision };
  if (ui.confirm && ui.tab === "settings" && ui.confirm === closeKey(row)) return confirmClose($, e, row, target);
  const { bodyColumns, scroll } = e.props;
  const state = badge(row);
  const problem = ui.tab === "chat" && turnProblem(row);
  const inlineProblem = problem && scroll.bodyRows < SHORT_ROWS && bodyColumns >= INLINE_PROBLEM;
  const narrow = bodyColumns < SHORT_TABS || (inlineProblem && bodyColumns < SHORT_TABS + problem.length);
  const framed = scroll.bodyRows >= DETAIL_ROWS && bodyColumns >= FULL_TABS;
  const selectTab = async (tab: typeof TABS[number]) => {
    if (tab !== "chat") return patchManager($, { ...RESET, tab });
    await changeManager($, { ...RESET, tab });
    await loadChatAndFocus($, row);
  };
  const question = row.pending?.kind === "question";
  const stopInTabs = question && ui.tab === "chat" && active(row) && scroll.bodyRows < SHORT_ROWS && bodyColumns >= STOP_WITH_TABS;
  const origin = row.origin === "user" ? "You" : row.origin === "claude" ? "Claude" : row.origin === "team" ? "Team" : "";
  return <Box flexDirection="column">
    {framed && <Box flexDirection="column" marginTop={1} marginBottom={1}>
      <Box gap={1} justifyContent="space-between">
        <Box flexShrink={1}><Text bold wrap="truncate-end">{clean(row.agent)}{row.alias && " · " + clean(row.alias)}</Text></Box>
        <Text bold={question} color={question ? "warning" : state.color}>{question ? "▌ Question" : state.text}{row.seconds !== undefined ? " · " + duration(row.seconds) : ""}</Text>
      </Box>
      <Text wrap="truncate-start" color={ink.quiet}>Agent · {quotedPath(row.cwd)}</Text>
      <Text wrap="truncate-end">Profile · {profile(row)}</Text>
      {row.label ? <Text maxLines={2}>{origin || "Task"} · {clean(row.label)}</Text>
        : row.owner && <Text dimColor>Started by {row.owner === "user" ? "you" : "Claude"}</Text>}
    </Box>}
    {row.accessWarning && <Text bold color="error" maxLines={scroll.bodyRows < SHORT_ROWS ? 1 : undefined}>{row.accessWarning}</Text>}
    <Box gap={1} flexWrap={inlineProblem ? "nowrap" : "wrap"} justifyContent="space-between" marginBottom={framed ? 1 : 0}>
      {TABS.map(tab => {
        const label = narrow && tab === "activity" ? "Log" : tab === "settings" ? narrow ? "Edit" : "Manage" : tab[0]!.toUpperCase() + tab.slice(1);
        return ui.tab === tab ? <Text bold color={ink.accent}>{marker}{label}</Text>
          : <Box key={"group:" + tab} hover={{ backgroundColor: ink.surface }}>
            <Button plain key={"tab:" + tab} onPress={() => selectTab(tab)}><Text color={ink.focus}>{label}</Text></Button>
          </Box>;
      })}
      {stopInTabs && await turnControl($, e, row, "stop-chat")}
      {!framed && !problem && bodyColumns >= INLINE_PROBLEM && <Box flexShrink={1}>
        <Text color={ink.quiet} wrap="truncate-start">{clean(row.agent)} · {quotedPath(row.cwd)}</Text>
      </Box>}
      {inlineProblem && <Box flexShrink={1}><Text bold color="error" wrap="truncate-end">{problem}</Text></Box>}
    </Box>
    {problem && !inlineProblem && <Text bold color="error">{problem}</Text>}
    {!problem && !framed && scroll.bodyRows >= SHORT_ROWS && <Text wrap="truncate-end">
      <Text color={state.color}>{state.text}</Text>{row.alias && " · " + clean(row.agent)}
      {row.owner && " · opened by " + (row.owner === "claude" ? "Claude" : "you")}
      {row.seconds !== undefined && " · " + duration(row.seconds)}
    </Text>}
    {row.pending && ui.tab !== "chat" && <Text bold color="warning">▌ Question waiting in Chat</Text>}
    {ui.confirm && <Text color="warning">Session changed. Review before closing.</Text>}
    {(ui.tab === "files" || ui.tab === "chat") && (row.reportFailed ? <Text color="warning">Private report not saved</Text>
      : row.report && <Box flexDirection="column">
        <Text>Private report · {quotedPath(row.report)}</Text>
        {copyPath($, e, "copy-report", row.report, "report")}
      </Box>)}
    {ui.tab === "chat" ? await chat($, e, ui, row) : ui.tab === "activity" ? <Box flexDirection="column">
      {row.current && <Text color={ink.focus}>{row.current}</Text>}
      {row.recent.map(line => <Text>{line}</Text>)}
      {!row.current && !row.recent.length && <Text dimColor>No tool activity yet</Text>}
      {transcriptGap($, e, row.transcriptIncomplete)}
      {copyPath($, e, "copy", row.transcript)}
    </Box> : ui.tab === "files" ? <Box flexDirection="column">
      <Text dimColor>Agent-reported paths · not Git status</Text>
      {row.files?.length ? row.files.map(path => <Text>{path}</Text>) : <Text dimColor>No files reported</Text>}
    </Box> : await settings($, e, ui, row, target)}
  </Box>;
}
