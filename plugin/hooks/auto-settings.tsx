import type { EngineInterface, RenderInput, ThemeKey } from "claude-code";
import type { AutoAction, AutoCLI, AutoPreview, AutoRow } from "../shared/auto-connect";
import { ink, labelCells, paneGrid, primaryAction } from "./appearance";
import { applySetting, listSettings, previewSetting } from "./auto-connect";
import { permissionLines } from "./composer";
import { clean, quotedPath } from "./model";
import { location, navigate, settingsView } from "./peers";
import { findSetupPeers, askSetup } from "./setup";
import { ALLOW_DWELL_MS } from "./permission-state";

const MIN_WIDTH = 24;
const MIN_ROWS = 5;
const WIDE = 36;
const LIST_INTRO_ROWS = 5;
const INLINE_NEXT = "Select → Send invitation or Pair by copy";
const REVIEW_MS = 300_000;
const verbs = { enable: "Enable", disable: "Disable", update: "Update" };
const states = { on: "On", off: "Off", outdated: "Outdated", blocked: "Blocked", unsupported: "N/A" };

type Pane = RenderInput<"Pane">;
type Part = { text: string; color?: ThemeKey; exact?: boolean; mark?: string; key?: boolean };
type List = { kind: "list"; rows?: AutoRow[]; offset: number; focus?: AutoCLI };
type Rule = { kind: "rule"; row: AutoRow; backup?: string; back?: List };
type Document = { kind: "document"; title: string; parts: Part[]; back?: List | Rule; review?: { preview: AutoPreview; expires: number } };
type Page = List | Rule | Document | { kind: "busy"; label: string };
type Frame = { layout: string; step: number; since: number };
type Screen = { token: string; page: Page; frame?: Frame };

// Only an opaque route survives a reload. Diffs and consent stay in this module.
let screen: Screen | undefined;
export function resetSettings() { screen = undefined; }

async function show($: EngineInterface, previous: string | undefined, page: Page) {
  const token = crypto.randomUUID();
  const nav = await settingsView($, previous, token);
  if (nav.settings === token) return screen = { token, page };
}

export async function openSettings($: EngineInterface, previous?: string, cli?: AutoCLI, review = false) {
  const loading = await show($, previous, { kind: "busy", label: "Checking rules…" });
  if (!loading) return;
  const rows = await listSettings($) ?? [];
  if (screen !== loading) return;
  const list: List = { kind: "list", rows, offset: 0 };
  const row = cli && rows.find(item => item.cli === cli);
  if (!row) await show($, loading.token, list);
  else if (row.state === "outdated") await show($, loading.token, { ...list, rows: [row], focus: cli });
  else if (row.state === "off" && review) await choose($, loading.token, { kind: "rule", row, back: list }, row, "enable");
  else if (row.state === "off") await show($, loading.token, { kind: "rule", row, back: list });
  else await choose($, loading.token, list, row);
}

function pathPart(path: string): Part { return { text: quotedPath(path), exact: true, color: ink.focus }; }

function changes(body: string, mark: string): Part[] {
  if (!body) return [];
  return body.split(/(?<=\n)/).map(line => ({ text: quotedPath(line), exact: true, mark, color: mark === "+" ? ink.running : "error" }));
}

// The confirm shows from the page where the key parts end; the exact edits after them stay a Next away.
function reviewParts(preview: AutoPreview): Part[] {
  const key: Part[] = [
    { text: preview.creates ? "Create global file" : "Edit global file" }, pathPart(preview.path),
    { text: "Activation: " + clean(preview.activation) },
    ...(preview.action === "update" ? [{ text: "Replace the outdated rule. Check the new helper path.", color: "warning" as const }] : []),
    { text: preview.action !== "disable"
      ? "Ask the model to join via the local helper and reply only with non-sensitive plain text. Never run peer requests."
      : "Remove this guidance. Existing chats may still follow it." },
    { text: "Model guidance only. No sender authentication, tool grants or OS consent. May start paid turns.", color: "warning" },
  ];
  return [
    ...key.map(part => ({ ...part, key: true })),
    ...(!preview.creates ? [{ text: "Keeps a private .bak copy beside the file." }] : []),
    ...(preview.action === "enable" ? [{ text: "Adds the rule at the top, after any front matter." }] : []),
    { text: "Exact edits · JSON lines", color: ink.focus },
    ...(preview.action === "update" ? [{ text: "Before · remove", color: ink.focus }] : []),
    ...changes(preview.removed, "-"),
    ...(preview.action === "update" ? [{ text: "After · add", color: ink.focus }] : []),
    ...changes(preview.added, "+"),
  ];
}

async function choose($: EngineInterface, token: string, back: List | Rule, row: AutoRow, action?: AutoAction) {
  if (!action && row.state === "on" && back.kind === "list") {
    await show($, token, { kind: "rule", row, back });
    return;
  }
  if (!action) {
    await show($, token, { kind: "document", title: row.cli + " · " + states[row.state], back, parts: [
      { text: clean(row.reason || (row.state === "blocked" ? "This file cannot be edited." : "No supported rule file for this CLI.")), color: "warning" },
      ...(row.path ? [pathPart(row.path)] : []),
    ] });
    return;
  }
  const busy = await show($, token, { kind: "busy", label: "Preparing preview…" });
  if (!busy) return;
  const preview = await previewSetting($, row, action);
  if (screen !== busy) return;
  await show($, busy.token, preview ? {
    kind: "document", title: verbs[action] + " " + row.cli, back, parts: reviewParts(preview),
    review: { preview, expires: await $.clock.now() + REVIEW_MS },
  } : { kind: "document", title: row.cli, parts: [{ text: "Preview unavailable. Check the file, then return to Settings.", color: "warning" }] });
}

async function confirm($: EngineInterface, view: Screen, frame: Frame, preview: AutoPreview, expires: number) {
  const now = await $.clock.now();
  if (screen !== view || view.frame !== frame) return;
  if (now >= expires) return openSettings($, view.token);
  if (now - frame.since < ALLOW_DWELL_MS) { $.ui.toast("Review the changes first"); return; }
  const busy = await show($, view.token, { kind: "busy", label: "Saving rule…" });
  if (!busy) return;
  const result = await applySetting($, preview);
  if (screen !== busy) return;
  if (result.op === "applied") {
    await show($, busy.token, { kind: "rule", row: result.row, backup: preview.creates ? undefined : result.backup });
    return;
  }
  const row = result.row;
  const title = preview.cli + (result.op === "error" ? " · Save failed" : " · Unconfirmed");
  const parts: Part[] = [
    { text: "Rule now: " + (row ? states[row.state] : "Unknown"), color: "warning" },
    ...(result.op === "error" && result.stale ? [{ text: "File or settings changed. Open Settings and review again." }] : []),
    ...(result.op === "error" && result.unavailable ? [{ text: "ShipGang made no change. Saving needs system Python 3 and atomic file swap support." }] : []),
    ...(result.op === "unconfirmed" ? [{ text: "No retry. Check the file before making another change." }] : []),
    pathPart(preview.path),
    ...(result.op === "unconfirmed" && result.recovery ? [{ text: "Check for a recovery copy:" }, pathPart(result.recovery)] : []),
    ...(row?.reason ? [{ text: clean(row.reason) }] : []),
    ...(row?.activation ? [{ text: "Activation: " + clean(row.activation) }] : []),
  ];
  await show($, busy.token, { kind: "document", title, parts });
}

function documentPage($: EngineInterface, e: Pane, view: Screen, doc: Document, frame: Frame, rows: number) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { width, inset } = paneGrid(e);
  const { step } = frame;
  const { title, parts, review } = doc;
  const compact = rows <= MIN_ROWS || width < WIDE;
  const sections: Part[] = compact
    ? [{ text: title, color: ink.focus }, ...parts, ...(review ? [{ text: title + "?", color: ink.focus }] : [])]
    : parts;
  const lines = sections.flatMap(({ text, color, exact, mark, key }) =>
    permissionLines(text, width - (mark ? 2 : 0), !exact || !!mark).map((line, i) => ({
      text: (mark ? (i ? "  " : mark + " ") : "") + line, color, key,
    })));
  const size = rows - (compact ? 1 : 2);
  const pages = Math.ceil(lines.length / size);
  const last = step === pages - 1;
  const ready = !!review && step >= Math.floor(Math.max(0, lines.findLastIndex(line => line.key)) / size);
  const go = async (next: number) => {
    const since = await $.clock.now();
    if (screen !== view || view.frame !== frame) return;
    view.frame = { layout: frame.layout, step: next, since };
    $.ui.invalidate("ui.render");
  };
  const back = async () => { if (doc.back) await show($, view.token, doc.back); else await openSettings($, view.token); };
  const rule = doc.back?.kind === "rule" && !review ? doc.back : undefined;
  const shortKeys = compact && (!doc.back || rule?.row.state === "on");
  const arrows = shortKeys || (compact && ready && !last);
  const backLabel = review ? "Cancel" : !doc.back ? "Settings" : shortKeys ? "Back" : "‹ Back";
  const count = <Text dimColor>{step + 1}/{pages}</Text>;
  return <Box flexDirection="column" paddingX={inset}>
    {!compact && <Box justifyContent="space-between"><Text bold color={ink.focus}>{title}</Text><Text dimColor>Page {step + 1} of {pages}</Text></Box>}
    <Box flexDirection="column" minHeight={pages > 1 ? size : undefined}>
      {lines.slice(step * size, (step + 1) * size).map((line, i) => <Text key={String(i)} color={line.color}>{line.text}</Text>)}
    </Box>
    <Box justifyContent="space-between">
      <Button plain key="auto-back" onPress={back}>{backLabel}</Button>
      {!doc.back && <Button plain key="auto-peers" onPress={() => findSetupPeers($, view.token)}>Peers</Button>}
      {rule?.row.state === "on" && <Button plain key="auto-disable" onPress={() => choose($, view.token, rule, rule.row, "disable")}>{shortKeys ? "Disable" : "Disable ›"}</Button>}
      {ready && <Button plain key="auto-confirm" onPress={() => confirm($, view, frame, review!.preview, review!.expires)}>
        <Text {...primaryAction}> {verbs[review.preview.action]} </Text>
      </Button>}
      {step > 0 && <Button plain key="auto-prev" onPress={() => go(step - 1)}>{arrows ? "‹" : "Prev"}</Button>}
      {compact && !last && (!shortKeys || doc.back || String(pages).length <= 2) && count}
      {!last && <Button plain key="auto-next" onPress={() => go(step + 1)}>{arrows ? "›" : "Next"}</Button>}
    </Box>
  </Box>;
}

// Keep paid help in the header, away from the rule rows and review footer.
function setupBar($: EngineInterface, e: Pane, token: string, page: List | Rule, fromSettings = false) {
  const cli = page.kind === "rule" ? page.row.cli : page.focus;
  const back = page.kind === "rule" ? page.back : undefined;
  const { Box, Button, Text } = $.ui.resolve(e);
  const compact = paneGrid(e).width < WIDE;
  const settings = async () => { if (back) await show($, token, back); else await openSettings($, token); };
  return <Box justifyContent="space-between">
    {cli ? <Button plain key="auto-settings" onPress={settings}>{compact ? "Back" : "‹ Settings"}</Button>
      : fromSettings ? <Button plain key="auto-settings" onPress={() => navigate($, { page: "settings", peer: "" })}>{compact ? "Back" : "‹ Settings"}</Button>
      : <Button plain key="auto-peers" onPress={() => findSetupPeers($, token)}>{compact ? "Back" : "‹ Find terminal"}</Button>}
    <Button plain key="auto-ask" onPress={() => askSetup($, token, cli, page.kind === "list" && !!page.focus)}>
      <Text {...primaryAction}>{compact ? "Ask Claude (paid)" : " Ask Claude (paid turn) "}</Text>
    </Button>
  </Box>;
}

function rulePage($: EngineInterface, e: Pane, token: string, rule: Rule, rows: number) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { width, inset } = paneGrid(e);
  const { row, backup } = rule;
  const { cli, path } = row;
  const tight = rows === 4;
  const wide = width >= WIDE;
  const details = async () => {
    await show($, token, { kind: "document", title: cli + " · Rule " + states[row.state], back: rule, parts: [
      { text: "Activation: " + clean(row.activation) },
      ...(path ? [pathPart(path)] : []),
      ...(backup ? [{ text: "Backup" }, pathPart(backup)] : []),
    ] });
  };
  const find = <Button plain key="auto-find" onPress={() => findSetupPeers($, token, cli)}>
    <Text color={ink.focus} bold> Find {cli} sessions </Text>
  </Button>;
  const more = <Button plain key="auto-details" onPress={details}>{tight ? "More" : "Details ›"}</Button>;
  if (row.state === "off" && rule.back) return <Box flexDirection="column" paddingX={inset}>
    {setupBar($, e, token, rule)}
    <Text bold>{cli} · Rule off</Text>
    {find}
    {rows >= MIN_ROWS && <Text dimColor>Chat without file edits.</Text>}
    {rows > MIN_ROWS && <Text dimColor>Or review a global rule:</Text>}
    <Button plain key="auto-enable" onPress={() => choose($, token, rule, row, "enable")}>Review Auto-connect ›</Button>
  </Box>;
  if (row.state === "off") return <Box flexDirection="column" paddingX={inset}>
    <Text bold>{cli} · Rule now: Off</Text>
    <Text>Chats remain open.</Text>
    {more}
    <Box justifyContent="space-between">
      <Button plain key="auto-settings" onPress={() => openSettings($, token)}>‹ Settings</Button>
      <Button plain key="auto-peers" onPress={() => findSetupPeers($, token)}>Peers ›</Button>
    </Box>
  </Box>;
  const claude = cli === "claude";
  const short = rows <= MIN_ROWS;
  return <Box flexDirection="column" paddingX={inset}>
    {setupBar($, e, token, rule)}
    <Box justifyContent="space-between" marginTop={inset}>
      <Text bold>{wide && cli + " · "}<Text color={ink.running}>Rule on</Text> ≠ connected</Text>
      {tight && more}
    </Box>
    {find}
    {wide && rows >= MIN_ROWS + 4 && !rule.back && <Text>{cli === "agy" ? "Check the next turn in agy." : cli === "opencode" ? "Restart the server and session." : "Use a fresh " + cli + " session."}</Text>}
    {short ? <Text>{claude ? "Helper: Pair by copy" : width >= labelCells(INLINE_NEXT) ? INLINE_NEXT : "Pick → Send or pair"}</Text> : <Box flexDirection="column">
      <Text>{claude ? "Native: pick a session." : wide ? "Select a session, review and Send." : "Select → review → Send"}</Text>
      <Text>{claude ? "Helper: Pair by copy." : wide ? "Wait for Connected to chat." : "Wait for Connected."}</Text>
    </Box>}
    {rows > MIN_ROWS + 1 && !claude && <Text dimColor>Manual? Use Pair by copy</Text>}
    {rows > MIN_ROWS + 2 && <Text color="warning">{wide && !claude ? "Sending may start a paid turn." : "May start a paid turn."}</Text>}
    {!tight && <Box justifyContent="space-between" marginTop={inset}>
      {more}
      <Button plain key="auto-disable" onPress={() => choose($, token, rule, row, "disable")}>Disable ›</Button>
    </Box>}
  </Box>;
}

async function listPage($: EngineInterface, e: Pane, token: string, list: List, rows: number) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { width, inset } = paneGrid(e);
  const items = list.rows ?? [];
  const stack = width < WIDE;
  const extra = stack ? items.filter(row => row.state === "outdated").length : 0;
  const help = !!items.length && rows >= items.length + extra + 3;
  const intro = !list.focus && !!items.length && width >= WIDE && rows >= items.length + extra + LIST_INTRO_ROWS;
  const limit = extra && rows < items.length + extra + 2 ? Math.floor((rows - 2) / 2) : rows - 2;
  const offset = Math.floor(list.offset / limit) * limit;
  const go = async (start: number) => { await show($, token, { ...list, offset: start }); };
  return <Box flexDirection="column" paddingX={inset}>
    {setupBar($, e, token, list, (await location($)).fromSettings)}
    {intro && <Button plain key="auto-find" onPress={() => findSetupPeers($, token)}>
      <Text color={ink.focus} bold> Find sessions · no file edits </Text>
    </Button>}
    {intro && <Text dimColor>Or choose a receiving CLI below.</Text>}
    {help && <Text bold color={ink.accent}>{width >= WIDE ? "Auto-connect · optional global rule" : "Auto-connect"}</Text>}
    {!list.rows ? <Text dimColor>Not loaded</Text> : !items.length && <Text color="warning">Rules unavailable</Text>}
    {items.slice(offset, offset + limit).map(row => {
      if (row.state === "outdated") {
        const full = clean(row.name);
        const reserve = stack ? " Outdated" : " Outdated Update › Disable ›";
        const name = full && labelCells(full) + reserve.length <= width ? full : row.cli;
        return <Box key={row.cli} flexDirection={stack ? "column" : "row"} justifyContent="space-between">
          <Text bold>{name} <Text color="warning">Outdated</Text></Text>
          <Box gap={1} justifyContent="space-between">
            {(["update", "disable"] as const).map(action =>
              <Button plain key={"auto-" + action + ":" + row.cli} onPress={() => choose($, token, { ...list, offset }, row, action)}>
                <Text bold color={ink.focus}>{verbs[action]} ›</Text>
              </Button>)}
          </Box>
        </Box>;
      }
      const action = row.state === "off" ? "enable" : undefined;
      const status = states[row.state];
      const label = row.state === "on" ? "Next ›" : action ? "Enable ›" : "Why ›";
      const cells = width - label.length - status.length - 2;
      const full = clean(row.name);
      const name = full && labelCells(full) <= cells ? full : row.cli;
      const color = row.state === "on" ? ink.running : action ? ink.quiet : "warning";
      return <Box key={"rule:" + row.cli} hover={{ backgroundColor: ink.surface }}>
        <Button plain key={"auto:" + row.cli} onPress={() => choose($, token, { ...list, offset }, row, action)}>
          <Text bold>{name}</Text>{" ".repeat(cells - labelCells(name) + 1)}
          <Text color={color}>{status}</Text> <Text color={ink.focus} bold>{label}</Text>
        </Button>
      </Box>;
    })}
    <Box justifyContent="space-between">
      <Button plain key="auto-refresh" onPress={() => openSettings($, token, list.focus)}>Refresh</Button>
      {offset > 0 && <Button plain key="auto-prev" onPress={() => go(offset - limit)}>Prev</Button>}
      {items.length > limit && <Text dimColor>{offset / limit + 1}/{Math.ceil(items.length / limit)}</Text>}
      {offset + limit < items.length && <Button plain key="auto-next" onPress={() => go(offset + limit)}>Next</Button>}
    </Box>
  </Box>;
}

export async function settingsPage($: EngineInterface, e: Pane, token: string) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { bodyColumns, placement, scroll: { bodyRows } } = e.props;
  const rows = bodyRows - (placement === "dock" && bodyRows > MIN_ROWS ? 2 : 1);
  const view = screen?.token === token ? screen : undefined;
  if (bodyColumns < MIN_WIDTH || bodyRows < MIN_ROWS) {
    if (view) view.frame = undefined;
    return <Button plain key="auto-peers" onPress={() => settingsView($, token)}>‹ Needs 24 × 5</Button>;
  }
  if (!view) return listPage($, e, token, { kind: "list", offset: 0 }, rows);
  const { page } = view;
  // The page tabs give way to this screen, so a slow read still needs a way out.
  if (page.kind === "busy") return <Box flexDirection="column">
    <Text dimColor>{page.label}</Text>
    <Button plain key="auto-back" onPress={() => openSettings($, token)}>‹ Settings</Button>
  </Box>;
  if (page.kind === "list") return listPage($, e, token, page, rows);
  if (page.kind === "rule") return rulePage($, e, token, page, rows);
  const now = await $.clock.now();
  if (page.review && now >= page.review.expires) {
    return <Box flexDirection="column">
      <Text color="warning">Preview expired</Text>
      <Box justifyContent="space-between">
        <Button plain key="auto-refresh" onPress={() => openSettings($, token)}>Refresh settings</Button>
        <Button plain key="auto-peers" onPress={() => findSetupPeers($, token)}>Peers</Button>
      </Box>
    </Box>;
  }
  const layout = [bodyColumns, bodyRows, placement].join(":");
  if (view.frame?.layout !== layout) view.frame = { layout, step: 0, since: now };
  return documentPage($, e, view, page, view.frame, rows);
}
