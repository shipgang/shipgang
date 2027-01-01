import type { EngineInterface, RenderInput } from "claude-code";
import { MAX_APPS } from "../shared/channel";
import { clipLabel, ink, paneGrid, panel, primaryAction } from "./appearance";
import { askedCount, channelRevision, grants, stopHere, updateGrant, type AppChange, type LocalChange, type Request } from "./channel";
import { suggestName } from "./channel-take";
import { NO_AT, validName } from "./channel-tools";
import { readWithDeadline } from "./deadline";
import { baseName } from "./own-name";
import { appView, editAlias } from "./peers";
import { ALLOW_DWELL_MS } from "./permission-state";

const SCAN_MS = 2500;
const POST_CHANGE_MS = 1200;
const MIN_ROWS = 5;
const MIN_WIDTH = 24;
const REF_LENGTH = 8;
const LONG_ROW = 40;
const HELP_ROWS = 10;
const REVIEW_CHROME = 5;
const LIST_HELP = 5;
const NAME_LENGTH = 100;
const STOP_WIDTH = 12;
type Choice = AppChange | LocalChange;
const localAction = (choice: Choice): choice is LocalChange => choice.kind === "local" || choice.kind === "off" || choice.kind === "all-off";
type Item = { kind: "request"; request: Request } | { kind: "paired"; app: string; alias: string; held: boolean } | { kind: "listen"; alias: string } | { kind: "kept"; alias: string };
// By what a row is for, not where it is: a row that comes in above must not move a press onto another app.
const rowKey = (item: Item) => item.kind === "request" ? "request:" + item.request.id
  : item.kind + ":" + JSON.stringify(item.kind === "paired" ? [item.alias, item.app] : [item.alias]);
type Snapshot = Awaited<ReturnType<typeof grants>>;
type Notice = { ok: boolean; message: string };
type Screen = {
  token: string; busy?: string; snapshot?: Snapshot; list?: boolean; warning?: string; notice?: Notice;
  audience?: boolean; offset?: number; choice?: Choice; step?: number; layout?: string; since?: number; suggested?: string;
};
// A persisted navigation token cannot restore a pairing decision after a reload.
let screen: Screen | undefined;
let switching = false;
async function show($: EngineInterface, previous: string | undefined, values: Omit<Screen, "token">) {
  if (switching) return;
  switching = true;
  try {
    const next = { ...values, token: crypto.randomUUID() };
    const current = await appView($, previous, next.token, !!next.snapshot?.alias);
    if (current.apps === next.token) return screen = next;
  } finally { switching = false; }
}

async function load($: EngineInterface, active: Screen, notice?: Notice, look = false) {
  // Leave room in a 10s press for tool setup, socket readiness and teardown.
  const wait = notice ? POST_CHANGE_MS : SCAN_MS;
  const [snapshot, suggested] = await Promise.all([readWithDeadline($, grants($), wait).catch(() => undefined),
    readWithDeadline($, suggestName($), wait).catch(() => undefined)]);
  const warning = snapshot ? undefined : "Grants unknown. Refresh or check /shipgang channels.";
  const pairing = !!snapshot && !snapshot.local && (!!snapshot.alias || look && snapshot.remembered.length > 0);
  await show($, active.token, { snapshot, list: active.list || pairing || undefined, warning, notice, suggested });
}

export async function openApps($: EngineInterface, token?: string, mode: "look" | "paired" | "choose" = "look") {
  const active = await show($, token, { busy: "Checking local apps…", list: mode === "paired" || undefined });
  if (active) await load($, active, undefined, mode === "look");
}

function blocked(snapshot: Snapshot, choice: Choice, now: number) {
  if (choice.kind !== "allow") return;
  const { request } = choice;
  if (request.expires <= now) return "Expired. Start a new request in the app.";
  if (snapshot.apps.includes(request.app)) return "Already paired. Revoke the old grant first.";
  if (snapshot.apps.length >= MAX_APPS) return "App limit reached. Revoke one first.";
}

function revokeBlocked(snapshot: Snapshot, choice: Choice) {
  if (choice.kind !== "revoke") return;
  if (snapshot.remembered.some(r => r.name === choice.alias && r.held)) return "@" + choice.alias + " is listening in another session. Revoke it there.";
}

async function confirm($: EngineInterface, view: Screen, snapshot: Snapshot, choice: Choice) {
  const now = await $.clock.now();
  if (screen !== view || blocked(snapshot, choice, now) || snapshot.version !== channelRevision()) return openApps($, view.token);
  if (view.since === undefined || now - view.since < ALLOW_DWELL_MS) { $.ui.toast("Check the details first"); return; }
  await apply($, view, snapshot, choice);
}

// Revoke and Stop here take one press, with no review: pairing again or turning Local on again undoes either.
async function act($: EngineInterface, view: Screen, snapshot: Snapshot, choice: Choice) {
  const issue = revokeBlocked(snapshot, choice);
  if (issue) { await show($, view.token, { ...view, notice: { ok: false, message: issue } }); return; }
  if (snapshot.version !== channelRevision()) return openApps($, view.token);
  await apply($, view, snapshot, choice);
}

async function apply($: EngineInterface, view: Screen, snapshot: Snapshot, choice: Choice) {
  const busy = localAction(choice) ? "Updating sharing…" : choice.kind === "revoke" ? "Revoking access…" : choice.kind === "forget" ? "Forgetting…" : choice.kind === "listen" ? "Starting to listen…" : "Pairing app…";
  const active = await show($, view.token, { busy, list: view.list });
  if (!active) return;
  const result = await updateGrant($, snapshot, choice);
  const message = !result.ok || localAction(choice) || choice.kind === "listen" ? result.message
    : choice.kind === "revoke" ? "Revoked " + choice.app + " · it can ask to pair again" : choice.kind === "allow" ? "Paired · return to " + choice.request.app : result.message;
  if (result.ok) $.ui.toast(message);
  await load($, active, localAction(choice) && result.ok ? undefined : { ok: result.ok, message });
}

type Pane = RenderInput<"Pane">;
type Line = { text: string; highlight?: boolean; warn?: boolean; key?: boolean };
const WIDE_FOOTER = 36;
function review($: EngineInterface, e: Pane, view: Screen, snapshot: Snapshot, choice: Choice, now: number, rows: number) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { width, inset } = paneGrid(e);
  const local = localAction(choice) ? choice : undefined;
  const offer = choice.kind === "allow" ? choice.request : undefined;
  const allOff = local?.kind === "all-off";
  const remember = local?.kind === "local" && local.remember;
  const scope = allOff ? "All Local sessions" : remember ? "This & future sessions" : "This session only";
  const app = offer?.app ?? scope;
  const alias = local?.kind === "local" ? local.alias : snapshot.alias;
  const enable = local?.kind === "local";
  const title = allOff ? "Stop all Local sharing?" : remember ? "Turn on Local automatically?" : enable ? "Share this session?" : "Pair with this session?";
  const issue = blocked(snapshot, choice, now);
  const size = width - 4 * inset;
  const layout = [e.props.placement, width, rows, issue].join(":");
  if (view.layout !== layout) { view.layout = layout; view.step = 0; view.since = now; }
  const code = offer?.code;
  const identity: Line[] = allOff ? [{ text: scope, highlight: true }] : [
    ...(enable ? [{ text: "Any app on your OS account can ask.", warn: true }] : []),
    { text: (local ? "Access    " : "App       ") + app, highlight: true }, { text: "Name      @" + alias },
    { text: "Session   " + snapshot.sessionId.slice(0, REF_LENGTH) + " · here" },
    ...(code ? [{ text: "Match     " + code, highlight: true }, { text: "Cancel if codes differ." }] : []),
  ];
  const policy: Line[] = issue ? [{ text: issue, warn: true }] : enable || offer ? [
    ...(remember ? [{ text: "New & resumed terminal chats share", key: true }, { text: "across projects until you turn it off.", key: true }] : []),
    { text: "May start paid turns.", warn: true, key: true },
    { text: "Apps can ask for project work or files.", key: true },
    { text: remember ? "Apps can steer Claude within its rights." : "Your tool permissions still apply.", key: true },
    { text: "Replies go straight to the app." },
    ...(remember ? [] : enable ? [{ text: "Ends with this session." }] : [{ text: app + " may ask @" + alias + " in this project, also in later sessions.", key: true }]),
  ] : [
    { text: "Turns off automatic sharing." }, { text: "Stops manual and automatic Local." }, { text: "Paired apps are not affected." },
    { text: "Stops new questions." }, { text: "Drops pending replies." }, { text: "Work already sent can still run." },
  ];
  const lines = [...identity.map(line => ({ ...line, key: true })), ...policy].flatMap(({ text, ...style }, i) => {
    const chunks = [];
    while (text.length > size) {
      const space = text.lastIndexOf(" ", size);
      const cut = space > 0 ? space : size;
      chunks.push({ text: text.slice(0, cut).trimEnd(), i, ...style });
      text = text.slice(cut).trimStart();
    }
    return [...chunks, { text, i, ...style }];
  });
  const gap = inset && rows > lines.length + REVIEW_CHROME;
  const limit = rows - 1 - REVIEW_CHROME * inset + (inset && !gap ? 1 : 0);
  const spacious = inset && rows > lines.length + REVIEW_CHROME + 1;
  const step = view.step ?? 0;
  const since = view.since;
  const pages = Math.ceil(lines.length / limit);
  const more = step < pages - 1;
  const ready = !issue && step >= Math.floor(lines.findLastIndex(line => line.key) / limit);
  const arrows = width < WIDE_FOOTER;
  const back = async () => { await show($, view.token, { ...view, choice: undefined, step: 0, layout: undefined }); };
  const go = async (page: number) => { await show($, view.token, { ...view, step: page, since: await $.clock.now() }); };
  return <Box flexDirection="column" paddingX={inset}>
    <Box flexDirection="column" {...(inset ? panel : {})} borderColor={ink.focus}>
      {!!inset && <Box justifyContent="space-between"><Text color={ink.focus} bold>{title}</Text>{pages > 1 && <Text dimColor>{"Page " + (step + 1) + " of " + pages}</Text>}</Box>}
      {lines.slice(step * limit, (step + 1) * limit).map((line, index) =>
        <Box key={String(index)} marginTop={gap && (index === 0 && spacious || line.i === identity.length && lines[step * limit + index - 1]?.i !== line.i) ? 1 : 0}>
          <Text bold={"highlight" in line} color={"highlight" in line ? ink.focus : "warn" in line ? "warning" : undefined}>{line.text}</Text>
        </Box>)}
    </Box>
    <Box marginTop={spacious ? 1 : 0} justifyContent="space-between">
      <Button plain key="apps-cancel" onPress={back}>Cancel</Button>
      {step > 0 && <Button plain key="apps-previous" onPress={() => go(step - 1)}>{arrows ? "‹" : "‹ Prev"}</Button>}
      {!inset && pages > 1 && <Text dimColor>{step + 1}/{pages}</Text>}
      {more && <Button plain key="apps-more" onPress={() => go(step + 1)}>{arrows ? "›" : "Next ›"}</Button>}
      {issue ? !more && <Button plain key="apps-reload" onPress={() => openApps($, view.token)}>Refresh</Button>
        : ready && <Button plain key={allOff ? "local-stop-all" : remember ? "local-save" : enable ? "local-share" : "apps-pair"} onPress={() => {
          if (view.layout === layout && view.step === step && view.since === since) return confirm($, view, snapshot, choice);
        }}>
          {offer || enable ? <Text {...primaryAction}>{remember ? " Enable " : enable ? " Share " : " Pair app "}</Text> : <Text color="error" bold>Stop all</Text>}
        </Button>}
    </Box>
  </Box>;
}

export async function appsPage($: EngineInterface, e: Pane, token: string, name = "") {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { inset, width } = paneGrid(e);
  const { bodyRows } = e.props.scroll;
  const rows = bodyRows - (e.props.placement === "dock" && bodyRows > MIN_ROWS ? 2 : 1);
  const view = screen?.token === token ? screen : undefined;
  const snapshot = view?.snapshot;
  const stale = !view || snapshot && snapshot.version !== channelRevision();
  const back = async () => { await appView($, token); };
  // A change made elsewhere, such as taking over a name, shows without a Refresh; a review open stays as it is.
  if ((stale || snapshot?.seen !== askedCount()) && view && snapshot && !view.busy && !view.choice) $.clock.after(0, () => { void openApps($, token, view.list ? "paired" : "look"); });
  if (width < MIN_WIDTH || bodyRows < MIN_ROWS) {
    if (view) view.layout = undefined;
    return <Button plain key="apps-back" onPress={back}>‹ Needs 24 × 5</Button>;
  }
  if (!stale && snapshot && view?.choice) return review($, e, view, snapshot, view.choice, await $.clock.now(), rows);
  const requests = snapshot?.requests ?? [];
  const paired = [...(snapshot?.apps ?? []).map(app => ({ app, alias: snapshot?.alias ?? "", held: false })),
    ...(snapshot?.remembered ?? []).flatMap(r => r.apps.map(app => ({ app, alias: r.name, held: r.held })))];
  const free = snapshot && !snapshot.alias ? snapshot.remembered.filter(r => !r.held) : [];
  const items: Item[] = [...requests.map(request => ({ kind: "request" as const, request })), ...paired.map(p => ({ kind: "paired" as const, ...p })),
    ...free.map(r => ({ kind: "listen" as const, alias: r.name })), ...(snapshot?.kept ?? []).map(alias => ({ kind: "kept" as const, alias }))];
  const roomy = width >= LONG_ROW && rows >= HELP_ROWS + (view?.list ? 0 : 3);
  const notice = view?.notice;
  const warning = stale ? "Apps changed · refresh" : view?.warning;
  const status = notice && !notice.ok && !stale ? "! " + notice.message : warning ?? (notice ? "✓ " + notice.message : "");
  const details = status.length > width && !notice?.ok && !stale;
  const auto = snapshot?.pref.automatic;
  const showStatus = !!status && (!auto || rows > 4 || details || !!warning);
  const listRows = rows - 1 - Number(!!auto) - Number(showStatus) - (roomy ? LIST_HELP : 0) - 2 * inset;
  const limit = Math.max(1, listRows - 1);
  const offset = Math.min(view?.offset ?? 0, Math.max(0, items.length - 1));
  const page = async (start: number) => { if (view) await show($, token, { ...view, offset: start }); };
  const choose = async (choice: Choice) => { if (view) await show($, token, { ...view, notice: undefined, choice }); };
  const listen = async (alias: string) => { if (view && snapshot) await apply($, view, snapshot, { kind: "listen", alias }); };
  const now = async (choice: Choice) => { if (view && snapshot) await act($, view, snapshot, choice); };
  const pick = (item: Item) => item.kind === "listen" ? listen(item.alias) : item.kind === "kept" ? now({ kind: "forget", app: "", alias: item.alias })
    : item.kind === "request" ? choose({ kind: "allow", request: item.request }) : now({ kind: "revoke", app: item.app, alias: item.alias });
  const { Input } = $.ui.resolve(e);
  const fallback = snapshot ? snapshot.alias || name || view?.suggested || baseName() : "";
  const at = fallback.includes("@");
  const valid = validName(fallback) && !at;
  const setName = async (value: string) => { await editAlias($, token, value.slice(0, NAME_LENGTH)); };
  if (!stale && snapshot && view && !view.list && !details) {
    const alias = fallback;
    const sharing = snapshot.local ? auto ? "Sharing is on here and by default." : "Sharing is on here, off by default."
      : auto ? "Sharing is off here, on by default." : "Sharing is off here and by default.";
    const compact = (snapshot.local ? "On" : "Off") + " here · Auto " + (auto ? "on" : "off");
    const audience = async (local: boolean) => { await show($, token, { ...view, audience: local, notice: undefined }); };
    const config = snapshot.local || view.audience;
    const full = width >= LONG_ROW && bodyRows > MIN_ROWS + Number(!!auto) + Number(!!status);
    const packed = !config && auto && bodyRows === MIN_ROWS;
    const stop = <Button key="local-disable-all" plain onPress={() => choose({ kind: "all-off" })}>
      <Text bold color="error">{packed ? "Stop Local" : "Stop all Local ›"}</Text>
    </Button>;
    const statusButton = <Button plain key="apps-refresh" onPress={() => openApps($, token)}>
      <Text bold color={snapshot.local ? ink.running : ink.quiet}>{full ? sharing : compact}</Text>
    </Button>;
    const bar = <Box paddingX={inset} flexDirection="column">
      <Box justifyContent="space-between">
        <Button plain key="apps-back" onPress={view.audience ? () => audience(false) : back}>
          {full ? view.audience ? "‹ App access" : "‹ Settings" : "‹"}
        </Button>
        {full ? <Text bold>App access</Text> : statusButton}
      </Box>
      {full && statusButton}
    </Box>;
    const info = !!status && (roomy || rows > 4) && <Box paddingX={inset}>
      <Text color={notice?.ok ? ink.running : "warning"}>{clipLabel(status, width)}</Text>
    </Box>;
    if (!config) return <Box flexDirection="column">
      {bar}{info}
      <Box flexDirection="column" paddingX={inset} marginTop={roomy ? 1 : 0}>
        <Text>{width < LONG_ROW ? "Requests may cost money." : "Requests may start paid turns."}</Text>
        <Text>{width < LONG_ROW ? "Replies go to the app." : "Replies go straight to the app."}</Text>
        {auto && full && <Text color="warning">New and resumed chats share by default.</Text>}
        <Box key="paired-card" justifyContent="space-between" hover={{ backgroundColor: ink.surface }} marginTop={roomy ? 1 : 0}>
          <Button key="apps-paired" plain onPress={() => openApps($, token, "paired")}><Box flexDirection="column">
            <Text color={ink.focus} bold>{packed ? "Pair one app" : "Pair one app ›"}</Text>
            {roomy && <Text dimColor>Review the app and matching code.</Text>}
          </Box></Button>
          {packed && stop}
        </Box>
        <Box key="local-card" hover={{ backgroundColor: ink.surface }} marginTop={roomy ? 1 : 0}>
          <Button plain key="apps-local" onPress={() => audience(true)}><Box flexDirection="column">
            <Text color="warning">Any app on this account</Text>
            {roomy && <Text dimColor>No pairing · choose duration next.</Text>}
          </Box></Button>
        </Box>
        {auto && !packed && stop}
      </Box>
    </Box>;
    return <Box flexDirection="column">
      {bar}{info}
      {rows >= MIN_ROWS + Number(!!status) && <Box paddingX={inset} marginTop={roomy ? 1 : 0}>
        <Text color="warning" bold>{width < LONG_ROW ? "Any app on this account" : "Any app on your OS account can ask."}</Text>
      </Box>}
      {roomy && <Box paddingX={inset}><Text dimColor>Replies go straight to the app.</Text></Box>}
      {snapshot.local ? <Box flexDirection="column" paddingX={inset} marginTop={roomy ? 1 : 0}>
        <Text bold color={ink.focus}>{clipLabel("@" + alias, width)}</Text>
        {roomy && <Box marginTop={1} flexDirection="column"><Text>Use this ID if the name is taken:</Text><Text dimColor>{snapshot.sessionId}</Text></Box>}
      </Box> : <Input key="local-name" label={paneGrid(e).field(valid ? "Name" : "Fix name")} value={name} placeholder={alias} rows={1}
        submitLabel="edit" onInput={setName} onSubmit={setName} />}
      <Box flexDirection="column" paddingX={inset} marginTop={roomy ? 1 : 0}>
        {snapshot.local ? <Button key="local-disable" plain onPress={() => now({ kind: "off" })}><Text bold color="error">Stop here</Text></Button>
          : valid ? <Button key="local-review" plain onPress={() => choose({ kind: "local", alias })}><Text color={ink.focus}>This session only ›</Text></Button>
          : <Text color="warning">{at ? NO_AT : "Use one line of 1–100 characters"}</Text>}
        {auto ? stop : valid && <Button key="local-always" plain onPress={() => choose({ kind: "local", alias, remember: true })}>
          <Text color={ink.focus}>{snapshot.local ? "Share future chats ›" : "This & future sessions ›"}</Text>
        </Button>}
      </Box>
    </Box>;
  }
  return <Box flexDirection="column" paddingX={inset}>
    <Box justifyContent="space-between">
      <Button plain key="apps-back" onPress={view?.list && !snapshot?.alias ? () => openApps($, token, "choose") : back}>{view?.list && !snapshot?.alias ? "‹ App access" : "‹ Settings"}</Button>
      <Text bold color={ink.accent}>{roomy ? view?.list ? "App pairing" : "Sharing" : "Apps"}</Text>
      {!view?.busy && (stale || !!view?.warning || notice?.ok === false) && <Button plain key="apps-refresh" onPress={() => openApps($, token, view?.list ? "paired" : "look")}>Refresh</Button>}
    </Box>
    {auto && !stale && <Button key="local-disable-all" plain onPress={() => choose({ kind: "all-off" })}><Text color="error">Stop all Local ›</Text></Button>}
    {view?.busy && <Text dimColor>{view.busy}</Text>}
    {details ? <Box flexDirection="column">
      <Text color="warning">{status}</Text>
      {snapshot && rows > 4 && <Button key="apps-list" plain onPress={async () => { await show($, token, { ...view, notice: undefined }); }}>{view?.list ? "View apps ›" : "Back to sharing ›"}</Button>}
    </Box> : showStatus && <Text color={!warning && notice?.ok ? ink.running : "warning"}>{clipLabel(status, width)}</Text>}
    {!details && !stale && snapshot && <Box flexDirection="column" marginTop={roomy ? 1 : 0}>
      {snapshot.alias ? <Box justifyContent="space-between">
        <Text color={snapshot.waiting ? "warning" : ink.running}>{clipLabel(snapshot.waiting ? "Waiting for @" + snapshot.alias + " · another session has it" : "Listening as @" + snapshot.alias, width - STOP_WIDTH - 2 * inset)}</Text>
        <Button plain key="apps-stop" onPress={async () => {
          // Busy, so the requests the stop declines do not reload the page halfway through it.
          const active = await show($, token, { busy: "Stopping…", list: true });
          if (!active) return;
          await stopHere($).catch(() => false);
          await openApps($, active.token, "paired");
        }}><Text bold color="error">Stop here</Text></Button>
      </Box> : <Box flexDirection="column">
        <Input key="pair-name" label={paneGrid(e).field(valid ? "Name" : "Fix name")} value={name} placeholder={fallback} rows={1}
          submitLabel="edit" onInput={setName} onSubmit={setName} />
        {at && <Text color="warning">{NO_AT}</Text>}
        {valid && <Button key="pair-listen" plain onPress={() => listen(fallback)}><Text color={ink.focus} bold>{clipLabel("Listen as @" + fallback + " ›", width - 2 * inset)}</Text></Button>}
      </Box>}
      {roomy && <Text dimColor>{paired.length} paired  ·  {requests.length + (requests.length === 1 ? " request" : " requests")}</Text>}
      <Box flexDirection="column" {...(inset ? panel : {})} borderColor={ink.focus}>
        {!items.length && listRows >= 3 && <Text bold>No apps paired</Text>}
        {!items.length && <Text>{snapshot.alias ? "Start pairing in the app" : "Listen first, then pair in the app"}</Text>}
        {!items.length && listRows >= 2 && <Text dimColor>Its request shows here.</Text>}
        {items.slice(offset, offset + limit).map(item => {
          const title = item.kind === "request" ? "Request  " : item.kind === "paired" ? "Paired   " : item.kind === "kept" ? "Kept     " : "Listen   ";
          const name = item.kind === "request" ? item.request.app : item.kind === "paired" ? item.app : item.kind === "kept" ? "@" + item.alias : "as @" + item.alias;
          const suffix = !roomy ? "" : item.kind === "request" ? item.request.code : item.kind === "paired" ? "@" + item.alias + (item.held ? " · elsewhere" : "") : item.kind === "kept" ? "forget" : "";
          const cells = width - 4 * inset - title.length - 2;
          const right = clipLabel(suffix, item.kind === "request" ? suffix.length : Math.floor(cells / 2));
          const left = cells - right.length;
          const label = clipLabel(name, left - 1);
          return <Box key={"row-" + rowKey(item)} hover={{ backgroundColor: ink.surface }}><Button key={rowKey(item)} plain onPress={() => pick(item)}>
            <Text color={item.kind === "paired" ? ink.running : ink.focus}>{title}</Text><Text bold>{label.padEnd(left)}</Text><Text dimColor>{right} ›</Text>
          </Button></Box>;
        })}
      </Box>
      {(offset > 0 || items.length > limit) && <Box gap={2}>
        {offset > 0 && <Button plain key="apps-prev" onPress={() => page(Math.max(0, offset - limit))}>‹ Prev</Button>}
        <Text dimColor>{offset + 1}-{Math.min(items.length, offset + limit)}/{items.length}</Text>
        {offset + limit < items.length && <Button plain key="apps-next" onPress={() => page(offset + limit)}>Next ›</Button>}
      </Box>}
      {roomy && <Box flexDirection="column" marginTop={1}>
        <Text dimColor>{items.length ? "Select an app to pair or revoke access." : "Requests appear here for 5 minutes."}</Text>
        {!!free.length && <Text dimColor>Listen as a name to take its paired apps.</Text>}
        <Text dimColor>Replies go straight to the app.</Text>
      </Box>}
    </Box>}
  </Box>;
}
