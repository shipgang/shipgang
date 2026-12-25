import type { EngineInterface, RenderInput } from "claude-code";
import { isOffer, matchCode, MAX_APPS, MAX_OFFERS, NAME, type PairOffer } from "../shared/channel";
import { clipLabel, ink, paneGrid, panel, primaryAction } from "./appearance";
import { channelRevision, grants, updateGrant, type LocalChange } from "./channel";
import { readWithDeadline } from "./deadline";
import { localName } from "./local-default";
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
const UNAVAILABLE = "Scan failed · refresh";
type Choice = PairOffer | string | LocalChange;
const localAction = (choice: Choice): choice is LocalChange => typeof choice === "object" && "kind" in choice;
type Snapshot = Awaited<ReturnType<typeof grants>>;
type Notice = { ok: boolean; message: string };
type Screen = {
  token: string; busy?: string; snapshot?: Snapshot; offers?: PairOffer[]; warning?: string; notice?: Notice;
  audience?: boolean; offset?: number; choice?: Choice; step?: number; layout?: string; since?: number;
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

async function requests($: EngineInterface) {
  const cwd = $.plugin.root;
  const result = await $.process.run(["node", cwd + "/dist/channel.mjs", "discover"], { cwd, timeoutMs: SCAN_MS });
  if (result.exitCode || result.isStdoutTruncated) throw new Error(UNAVAILABLE);
  const { offers, truncated } = JSON.parse(result.stdout);
  if (!Array.isArray(offers) || offers.length > MAX_OFFERS || !offers.every(isOffer)) throw new Error(UNAVAILABLE);
  return { offers: offers.sort((a, b) => a.expires - b.expires), warning: truncated ? "Partial request list" : undefined };
}

async function load($: EngineInterface, active: Screen, notice?: Notice) {
  // Leave room in a 10s press for tool setup, socket readiness and teardown.
  const budget = notice ? POST_CHANGE_MS : SCAN_MS;
  const snapshot = await readWithDeadline($, grants($), budget).catch(() => undefined);
  const paired = snapshot && !snapshot.local && (snapshot.alias || active.offers);
  const found: Pick<Screen, "warning" | "offers"> = paired
    ? await readWithDeadline($, requests($), budget).catch(() => ({ offers: [], warning: UNAVAILABLE })) : {};
  const warning = snapshot ? found.warning : "Grants unknown. Refresh or check /shipgang channels.";
  await show($, active.token, { snapshot, ...found, warning, notice });
}

export async function openApps($: EngineInterface, token?: string, paired = false) {
  const active = await show($, token, { busy: "Checking local apps…", offers: paired ? [] : undefined });
  if (active) await load($, active);
}

function blocked(snapshot: Snapshot, choice: Choice, now: number) {
  if (localAction(choice) || typeof choice === "string") return;
  if (choice.expires <= now) return "Expired. Start a new request in the app.";
  if (snapshot.apps.includes(choice.app)) return "Already paired. Revoke the old grant first.";
  if (snapshot.alias && snapshot.alias !== choice.alias) return "Ask the app to use @" + snapshot.alias + " instead.";
  if (snapshot.apps.length >= MAX_APPS) return "App limit reached. Revoke one first.";
}

async function confirm($: EngineInterface, view: Screen, snapshot: Snapshot, choice: Choice) {
  const now = await $.clock.now();
  if (screen !== view || blocked(snapshot, choice, now) || snapshot.version !== channelRevision()) return openApps($, view.token);
  if (view.since === undefined || now - view.since < ALLOW_DWELL_MS) { $.ui.toast("Check the details first"); return; }
  await apply($, view, snapshot, choice);
}

async function apply($: EngineInterface, view: Screen, snapshot: Snapshot, choice: Choice) {
  const busy = localAction(choice) ? "Updating sharing…" : typeof choice === "string" ? "Revoking access…" : "Pairing app…";
  const active = await show($, view.token, { busy, offers: view.offers });
  if (!active) return;
  const result = await updateGrant($, snapshot, choice);
  const message = !result.ok || localAction(choice) ? result.message : typeof choice === "string" ? "Revoked " + choice : "Paired · return to " + choice.app;
  if (result.ok) $.ui.toast(message);
  await load($, active, localAction(choice) && result.ok ? undefined : { ok: result.ok, message });
}

type Pane = RenderInput<"Pane">;
function review($: EngineInterface, e: Pane, view: Screen, snapshot: Snapshot, choice: Choice, now: number, rows: number) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { width, inset } = paneGrid(e);
  const local = localAction(choice) ? choice : undefined;
  const offer = typeof choice !== "string" && !localAction(choice) ? choice : undefined;
  const allOff = local?.kind === "all-off";
  const auto = local?.kind === "auto-reply";
  const remember = local?.kind === "local" && local.remember;
  const scope = allOff ? "All Local sessions" : remember ? "This & future sessions" : "This session only";
  const app = typeof choice === "string" ? choice : offer?.app ?? scope;
  const alias = local?.kind === "local" ? local.alias : offer?.alias ?? snapshot.alias;
  const enable = local?.kind === "local";
  const title = auto ? "Send replies without asking?" : allOff ? "Stop all Local sharing?" : remember ? "Turn on Local automatically?" : enable ? "Share this session?" : local ? "Stop local sharing?" : offer ? "Pair with this session?" : "Revoke access?";
  const issue = blocked(snapshot, choice, now);
  const size = width - 4 * inset;
  const layout = [e.props.placement, width, rows, issue].join(":");
  if (view.layout !== layout) { view.layout = layout; view.step = 0; view.since = now; }
  const code = offer && matchCode(offer.code);
  const identity = allOff ? [{ text: scope, highlight: true }] : [
    ...(enable || auto ? [{ text: "Any app on your OS account can ask.", warn: true }] : []),
    { text: (local ? "Access    " : "App       ") + app, highlight: true }, { text: "Alias     @" + alias },
    { text: "Session   " + (local && !enable ? snapshot.sessionId : snapshot.sessionId.slice(0, REF_LENGTH) + " · here") },
    ...(code ? [{ text: "Match     " + code, highlight: true }, { text: "Cancel if codes differ." }] : []),
  ];
  const policy = issue ? [{ text: issue, warn: true }] : auto ? [
    { text: "The app marks which ones skip review.", warn: true },
    { text: "Unmarked questions still ask you." },
    { text: "Replies can quote project files." },
    { text: "Secret-like text is still blocked." },
    { text: "Stays on after reload. Off after /clear." },
  ] : enable || offer ? [
    ...(remember ? [{ text: "New & resumed terminal chats share" }, { text: "across projects until you turn it off." }] : []),
    { text: "May start paid turns.", warn: true },
    { text: "Apps can ask Claude to do project work." },
    { text: remember ? "Apps can steer Claude within its rights." : "Your tool permissions still apply." },
    { text: "You review every reply." },
    ...(remember ? [] : [{ text: enable ? "Ends with this session." : "Re-pair after restart." }]),
  ] : [
    ...(allOff ? [{ text: "Turns off automatic sharing." }, { text: "Stops manual and automatic Local." }, { text: "Paired apps are not affected." }]
      : local && snapshot.pref.automatic ? [{ text: "New chats (even /clear) still share." }] : []),
    { text: "Stops new questions." }, { text: "Drops pending replies." }, { text: "Work already sent can still run." },
  ];
  const lines = [...identity, ...policy].flatMap(({ text, ...style }, i) => {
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
  const summary = step === pages;
  const more = step < pages - 1 || (pages > 1 && !issue && !summary);
  const back = async () => { await show($, view.token, { ...view, choice: undefined, step: 0, layout: undefined }); };
  const go = async (page: number) => { await show($, view.token, { ...view, step: page, since: await $.clock.now() }); };
  return <Box flexDirection="column" paddingX={inset}>
    <Box flexDirection="column" {...(inset ? panel : {})} borderColor={ink.focus}>
      {!!inset && <Text color={ink.focus} bold>{title}</Text>}
      {summary && <Box flexDirection="column">
        {enable && alias && alias.length + 1 <= size && <Text color="warning">Any app on this account</Text>}
        <Text bold color={ink.focus}>{app.slice(0, size)}</Text>
        {app.length > size && <Text bold color={ink.focus}>{app.slice(size)}</Text>}
        {code && <Text bold>Match     {code}</Text>}
        {local && !allOff && <Text bold>@{alias}</Text>}
      </Box>}
      {!summary && lines.slice(step * limit, (step + 1) * limit).map((line, index) =>
        <Box key={String(index)} marginTop={gap && (index === 0 && spacious || line.i === identity.length && lines[step * limit + index - 1]?.i !== line.i) ? 1 : 0}>
          <Text bold={"highlight" in line} color={"highlight" in line ? ink.focus : "warn" in line ? "warning" : undefined}>{line.text}</Text>
        </Box>)}
    </Box>
    <Box marginTop={spacious ? 1 : 0} justifyContent="space-between">
      <Button plain key="apps-cancel" onPress={back}>Cancel</Button>
      {step > 0 && more && <Button plain key="apps-previous" onPress={() => go(step - 1)}>‹ Prev</Button>}
      {more ? <Button plain key="apps-more" onPress={() => go(step + 1)}>Next ›</Button>
        : issue ? <Button plain key="apps-reload" onPress={() => openApps($, view.token)}>Refresh</Button>
        : <Button plain key={auto ? "auto-reply-on" : allOff ? "local-stop-all" : remember ? "local-save" : local ? enable ? "local-share" : "local-stop" : offer ? "apps-pair" : "apps-revoke"} onPress={() => {
          if (view.layout === layout && view.step === step && view.since === since) return confirm($, view, snapshot, choice);
        }}>
          {offer || enable || auto ? <Text {...primaryAction}>{auto ? " Turn on " : remember ? " Enable " : enable ? " Share " : " Pair app "}</Text> : <Text color="error" bold>{allOff ? "Stop all" : local ? "Stop here" : " Revoke "}</Text>}
        </Button>}
      {step > 0 && !more && <Button plain key="apps-previous" onPress={() => go(step - 1)}>‹ Prev</Button>}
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
  if (width < MIN_WIDTH || bodyRows < MIN_ROWS) {
    if (view) view.layout = undefined;
    return <Button plain key="apps-back" onPress={back}>‹ Needs 24 × 5</Button>;
  }
  if (!stale && snapshot && view?.choice) return review($, e, view, snapshot, view.choice, await $.clock.now(), rows);
  const grants = snapshot?.apps ?? [];
  const offers = view?.offers ?? [];
  const items: (PairOffer | string)[] = [...grants, ...offers];
  const roomy = width >= LONG_ROW && rows >= HELP_ROWS + (view?.offers ? 0 : 3);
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
  if (!stale && snapshot && view && !view.offers && !details) {
    const { Input } = $.ui.resolve(e);
    const alias = snapshot.alias || name || localName(snapshot.sessionId);
    const valid = NAME.test(alias);
    const setName = async (value: string) => { await editAlias($, token, value.slice(0, LONG_ROW)); };
    const here = snapshot.local ? "On" : "Off";
    const future = auto ? "On" : "Off";
    const audience = async (local: boolean) => { await show($, token, { ...view, audience: local, notice: undefined }); };
    const stop = <Button key="local-disable-all" plain onPress={() => choose({ kind: "all-off" })}>
      <Text bold color="error">Stop all Local ›</Text>
    </Button>;
    const config = snapshot.local || view.audience;
    const bar = <Box paddingX={inset} justifyContent="space-between">
      <Button plain key="apps-back" onPress={view.audience ? () => audience(false) : back}>
        {width < LONG_ROW ? "‹" : view.audience ? "‹ Apps" : "‹ Back"}
      </Button>
      <Button plain key="apps-refresh" onPress={() => openApps($, token)}>
        <Text bold color={snapshot.local ? ink.running : ink.quiet}>{"Here " + here + " · New " + future}</Text>
      </Button>
    </Box>;
    const info = !!status && (roomy || rows > 4) && <Box paddingX={inset}>
      <Text color={notice?.ok ? ink.running : "warning"}>{clipLabel(status, width)}</Text>
    </Box>;
    if (!config) return <Box flexDirection="column">
      {bar}{info}
      <Box flexDirection="column" paddingX={inset} marginTop={roomy ? 1 : 0}>
        {roomy && <Text bold>Who can ask this session?</Text>}
        <Box key="paired-card" hover={{ backgroundColor: ink.surface }} marginTop={roomy ? 1 : 0}>
          <Button key="apps-paired" plain onPress={() => openApps($, token, true)}><Box flexDirection="column">
            <Text color={ink.focus} bold>Pair one app ›</Text>
            {roomy && <Text dimColor>Review the app and matching code.</Text>}
          </Box></Button>
        </Box>
        <Box key="local-card" hover={{ backgroundColor: ink.surface }} marginTop={roomy ? 1 : 0}>
          <Button plain key="apps-local" onPress={() => audience(true)}><Box flexDirection="column">
            <Text color="warning">Any app on this account</Text>
            {roomy && <Text dimColor>No pairing · choose duration next.</Text>}
          </Box></Button>
        </Box>
        {roomy && <Box flexDirection="column" marginTop={1}>
          <Text>Requests may start paid turns.</Text>
          <Text>You review every reply.</Text>
          {auto && <Text color="warning">New and resumed chats share by default.</Text>}
        </Box>}
        {auto ? stop : !roomy && <Text dimColor>Review before sharing.</Text>}
      </Box>
    </Box>;
    return <Box flexDirection="column">
      {bar}{info}
      {rows >= MIN_ROWS + Number(!!status) && <Box paddingX={inset} marginTop={roomy ? 1 : 0}>
        <Text color="warning" bold>{width < LONG_ROW ? "Any app on this account" : "Any app on your OS account can ask."}</Text>
      </Box>}
      {roomy && <Box paddingX={inset}><Text dimColor>{snapshot.auto ? "Marked questions skip your review." : "You review every reply."}</Text></Box>}
      {snapshot.local ? <Box flexDirection="column" paddingX={inset} marginTop={roomy ? 1 : 0}>
        <Text bold color={ink.focus}>{clipLabel("@" + alias, width)}</Text>
        {roomy && <Box marginTop={1} flexDirection="column"><Text>Use this ID if the name is taken:</Text><Text dimColor>{snapshot.sessionId}</Text></Box>}
      </Box> : <Input key="local-name" label={paneGrid(e).field(valid ? "Name" : "Fix name")} value={name} placeholder={alias} rows={1}
        submitLabel="edit" onInput={setName} onSubmit={setName} />}
      <Box flexDirection="column" paddingX={inset} marginTop={roomy ? 1 : 0}>
        {snapshot.local ? <Box justifyContent="space-between">
          <Button key="local-disable" plain onPress={() => choose({ kind: "off" })}><Text bold color="error">Stop here ›</Text></Button>
          <Button key="auto-reply" plain onPress={() => snapshot.auto ? apply($, view, snapshot, { kind: "auto-reply", on: false }) : choose({ kind: "auto-reply", on: true })}>
            <Text color={snapshot.auto ? "warning" : ink.focus}>{(width < LONG_ROW ? "Auto " : "Auto reply ") + (snapshot.auto ? "on" : "off") + (snapshot.sent && width >= LONG_ROW ? " · " + snapshot.sent + " sent" : "") + (snapshot.auto ? " ×" : " ›")}</Text>
          </Button>
        </Box>
          : valid ? <Button key="local-review" plain onPress={() => choose({ kind: "local", alias })}><Text color={ink.focus}>This session only ›</Text></Button>
          : <Text color="warning">Use 1–32: A-Z 0-9 . _ -</Text>}
        {auto ? stop : valid && <Button key="local-always" plain onPress={() => choose({ kind: "local", alias, remember: true })}>
          <Text color={ink.focus}>{snapshot.local ? "Share future chats ›" : "This & future sessions ›"}</Text>
        </Button>}
      </Box>
    </Box>;
  }
  return <Box flexDirection="column" paddingX={inset}>
    <Box justifyContent="space-between">
      <Button plain key="apps-back" onPress={view?.offers && !snapshot?.alias ? () => openApps($, token) : back}>{view?.offers && !snapshot?.alias ? "‹ Apps" : "‹ Back"}</Button>
      <Text bold color={ink.accent}>{roomy ? view?.offers ? "App pairing" : "Sharing" : "Apps"}</Text>
      {!view?.busy && <Button plain key="apps-refresh" onPress={() => openApps($, token, !!view?.offers)}>Refresh</Button>}
    </Box>
    {auto && !stale && <Button key="local-disable-all" plain onPress={() => choose({ kind: "all-off" })}><Text color="error">Stop all Local ›</Text></Button>}
    {view?.busy && <Text dimColor>{view.busy}</Text>}
    {details ? <Box flexDirection="column">
      <Text color="warning">{status}</Text>
      {snapshot && rows > 4 && <Button key="apps-list" plain onPress={async () => { await show($, token, { ...view, notice: undefined }); }}>{view?.offers ? "View apps ›" : "Back to sharing ›"}</Button>}
    </Box> : showStatus && <Text color={!warning && notice?.ok ? ink.running : "warning"}>{clipLabel(status, width)}</Text>}
    {!details && !stale && snapshot && <Box flexDirection="column" marginTop={roomy ? 1 : 0}>
      {roomy && <Text dimColor>{grants.length} paired  ·  {warning ? "partial scan" : offers.length + (offers.length === 1 ? " request" : " requests")}</Text>}
      <Box flexDirection="column" {...(inset ? panel : {})} borderColor={ink.focus}>
        {!items.length && listRows >= 3 && <Text bold>{warning ? "Requests unknown" : "No apps paired"}</Text>}
        {!items.length && <Text>{warning ? "Check ShipGang setup" : "Start pairing in the app"}</Text>}
        {!items.length && listRows >= 2 && <Text dimColor>then click Refresh.</Text>}
        {items.slice(offset, offset + limit).map((item, i) => {
          const paired = typeof item === "string";
          const name = paired ? item : item.app;
          const suffix = roomy ? paired ? "@" + snapshot.alias : matchCode(item.code) : "";
          const title = paired ? "Paired   " : "Request  ";
          const cells = width - 4 * inset - title.length - 2;
          const right = clipLabel(suffix, paired ? Math.floor(cells / 2) : suffix.length);
          const left = cells - right.length;
          const label = clipLabel(name, left - 1);
          return <Box key={"app-row:" + (i + offset)} hover={{ backgroundColor: ink.surface }}><Button key={"app:" + (i + offset)} plain onPress={() => choose(item)}>
            <Text color={paired ? ink.running : ink.focus}>{title}</Text><Text bold>{label.padEnd(left)}</Text><Text dimColor>{right} ›</Text>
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
        <Text dimColor>Local apps · you review each reply.</Text>
      </Box>}
    </Box>}
  </Box>;
}
