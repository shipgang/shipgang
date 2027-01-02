import type { EngineInterface, RenderInput, UiPressArgument } from "claude-code";
import { at, leaveRelay, REFUSED, denied, renameMachine, UNCONFIRMED, type Failure } from "../contacts/hooks/relay";
import { inviteHere } from "../contacts/hooks/relay-invite";
import { ink, paneGrid, primaryAction } from "./appearance";
import { focusedButton, onEnter } from "./form-focus";
import { answerAsk, stopHosting, type Asking } from "../contacts/hooks/relay-host";
import { act, focusOn } from "./machine-act";
import { inviteCard, openInvite } from "./machine-invite";
import { find, join } from "./machine-join";
import { ctx, page, toggleShare, type Page } from "./machine-state";
import { SHARE_NEW, shareNewHint } from "../shared/share-words";

const NARROW = 40;
const MAX_WIDTH = 80;
const LIMIT = 6;
const SECOND = 1000;
const HOUR = 3600;
const DAY = 86_400;
const SESSION_WIDTH = 16;
const MACHINE_WIDTH = 13;
const ADMIN_MS = 10_000;

async function admin($: EngineInterface, args: string[]) {
  const r = await $.process.run(["node", $.plugin.root + "/dist/relay.mjs", ...args], { timeoutMs: ADMIN_MS });
  if (r.exitCode !== 0) throw new Error(r.stderr.trim() || "The host did not answer.");
  return r.stdout;
}

function ago(now: number, at?: number) {
  if (!at) return "offline";
  const s = Math.max(0, Math.round((now - at) / SECOND));
  const span = s < 60 ? "just now" : s < HOUR ? Math.floor(s / 60) + " min ago" : s < DAY ? Math.floor(s / HOUR) + "h ago" : Math.floor(s / DAY) + "d ago";
  return "offline · " + span;
}
const open = (n: number) => n + (n === 1 ? " session open" : " sessions open");
const shellWord = (s: string) => /^[\w./:@%+=,-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\\''") + "'";

function hostHereAndInvite($: EngineInterface) {
  if (page.hosting) return;
  return act($, { hosting: true }, async () => {
    const result = await inviteHere($, ctx.here, ctx.relay, "one").finally(() => { page.hosting = false; });
    if (!result.ok) page.notice = result.say;
    else Object.assign(page, { add: result, card: true, copied: false });
  }, () => page.service.state === "on" && page.joined ? page.machines?.length ? "add" : "copy"
    : page.service.state === "off" ? "host" : "stop-host");
}

function stop($: EngineInterface) {
  if (page.stopping) return;
  return act($, { stopping: true }, async () => {
    const result = await stopHosting($, ctx.here, ctx.relay).finally(() => { page.stopping = false; });
    page.confirm = undefined;
    if (!result.ok) page.notice = result.say;
    else Object.assign(page, { joinForm: false, add: undefined, copied: false });
  }, () => page.service.state === "off" ? "host" : "stop-host");
}

function answer($: EngineInterface, a: Asking, yes: boolean) {
  return act($, {}, async () => {
    const done = await answerAsk($, a.id, yes);
    page.asking = page.asking?.filter(x => x.id !== a.id);
    if (done.ok) $.ui.toast(done.say);
    else page.notice = done.say;
  });
}

// The name is the asker's own choice, so where it came from is what tells a stranger apart.
const whence = (a: Asking) => a.machine + " asks to join · from " + a.from
  + (a.tailnet ? " (Tailscale: " + a.tailnet.name + (a.tailnet.owner ? ", " + a.tailnet.owner : "") + ")" : "")
  // Invited nearby: the two announcers make the digits, and only the board shows them.
  + (a.near ? " · compare the digits on the board" : a.code ? " · " + a.code : "");

function save($: EngineInterface) {
  const name = page.rename?.trim();
  if (!name) return;
  return act($, { renameError: undefined }, async () => {
    const done = await renameMachine($, name);
    if (done.ok) page.rename = undefined;
    else page.renameError = done.say;
  }, () => page.rename === undefined ? "rename" : "rename-field");
}

async function copyRun($: EngineInterface, press: UiPressArgument, run: string) {
  const r = await $.ui.copy({ text: run, surface: press.surface });
  $.ui.toast(r.isCopied ? "Copied" : "Not copied here. Select the line instead.");
}

export function machinesPage($: EngineInterface, e: RenderInput<"Pane">) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const { width: room, inset, field } = paneGrid(e);
  const width = Math.min(room, MAX_WIDTH);
  const frame = width + 2 * inset;
  const narrow = e.props.bodyColumns < NARROW;
  const j = page.joined;
  const ask = (key: string, question: string, yes: string, onYes: () => unknown, back: string) => <Box key={key} flexDirection="column">
    <Text>{question}</Text>
    <Box gap={2} flexShrink={0}>
      <Button plain key={"confirm-" + key} onPress={() => onYes()}><Text color="error">{yes}</Text></Button>
      <Button plain key="cancel" onPress={() => act($, { confirm: undefined }, undefined, () => back)}>Cancel</Button>
    </Box>
  </Box>;
  const typed = (change: Partial<Page>) => {
    const stale = page.joinError || page.renameError;
    Object.assign(page, change, { joinError: undefined, renameError: undefined });
    if (stale) $.ui.invalidate("ui.render");
  };

  const title = <Text bold>ShipGang · Machines</Text>;
  const service = page.service;
  const managed = service.state !== "off";
  const stopButton = page.confirm === "stop"
    ? ask("stop", "Other machines can't message each other until you host again.", page.stopping ? "Stopping…" : "Stop hosting", () => stop($), "stop-host")
    : <Button plain key="stop-host" onPress={() => act($, { confirm: "stop", rename: undefined }, undefined, () => "cancel")}><Text color={ink.focus}>Stop hosting</Text></Button>;
  const status = service.state === "error" ? <Text color="error">{service.say}</Text> : service.state === "starting" ? <Text>Starting…</Text> : null;
  const notice = page.notice && <Text color="error">{page.notice}</Text>;
  if (!j || page.reach === "removed" || (service.state === "off" && service.stopped)) {
    const sharing = <Text dimColor>Sessions are shared once connected. Choose which ones here.</Text>;
    const knocking = ctx.relay.knocking;
    if (!page.joinForm) return <Box flexDirection="column" width={frame} paddingX={inset}>
      {title}
      {knocking && <Box flexDirection="column" marginTop={1}>
        <Text wrap="wrap">{knocking.code ? "Waiting for the person at " + knocking.address + " to accept this machine. Both screens show " + knocking.code + "."
          : "Asking " + knocking.address + " · its person accepts on its Machines page."}</Text>
        <Button plain key="withdraw" onPress={() => act($, {}, () => leaveRelay($, ctx.here, ctx.relay), () => "join-form")}><Text color={ink.focus}>Withdraw</Text></Button>
      </Box>}
      {!knocking && ctx.relay.knockSaid && <Text color="warning" wrap="wrap">{ctx.relay.knockSaid}</Text>}
      {page.reach === "removed" && j && <Text color="warning">This machine is no longer connected to {at(j.base)}.</Text>}
      <Box flexDirection="column" marginTop={1}>
        <Text>Let Claude sessions on your machines message each other. Only connect machines you own.</Text>
        {sharing}
      </Box>
      <Box flexDirection="column" marginTop={1}>
        {status}
        {(!managed || service.state === "on") && <Button plain key="host" onPress={() => hostHereAndInvite($)}><Text color={ink.focus} bold>{page.hosting ? "Starting…" : "Host here"}</Text></Button>}
        {managed && stopButton}
        {!managed && <Text dimColor>Other machines connect to this one, also when Claude is closed here.{service.previous ? " Your previous machines reconnect automatically." : ""}</Text>}
        {notice}
      </Box>
      {!managed && !page.hosting && <Box flexDirection="column" marginTop={1}>
        <Button plain key="join-form" onPress={() => act($, { joinForm: true }, undefined, () => "address")}><Text color={ink.focus} bold>Join ›</Text></Button>
        <Text dimColor>Use a line from your first machine or find it on Tailscale.</Text>
      </Box>}
    </Box>;
    const found = page.found;
    onEnter("address", () => join($));
    if (page.picked) onEnter("code", () => join($));
    return <Box flexDirection="column">
      <Box flexDirection="column" width={frame} paddingX={inset}>
        <Box justifyContent="space-between" flexWrap="wrap" columnGap={1}>
          <Button plain key="join-back" onPress={() => act($, { joinForm: false, joinError: undefined }, undefined, () => "join-form")}>‹ Back</Button>
          {title}
        </Box>
        {sharing}
        <Box marginTop={1}><Text>{page.picked ? "Enter the code from your first machine:" : "Paste the line from your first machine:"}</Text></Box>
      </Box>
      <Input key="address" autoFocus label={field("Line")} placeholder="/shipgang join …" value={page.address} rows={1} submitLabel="join"
        onInput={v => typed({ address: v, picked: false, code: "" })} onSubmit={v => { page.address = v; void join($); }} />
      {page.picked && <Input key="code" label={field("Code")} placeholder="Code from your first machine" value={page.code} rows={1} submitLabel="join"
        onInput={v => typed({ code: v })} onSubmit={v => { page.code = v; void join($); }} />}
      <Box flexDirection="column" width={frame} paddingX={inset} marginTop={1}>
        {page.joinError && <Text color="error">{page.joinError}</Text>}
        <Box justifyContent="space-between" flexWrap="wrap" columnGap={1}>
          <Button plain key="join" onPress={() => join($)}><Text {...primaryAction}>{page.joining ? " Joining… " : " Join "}</Text></Button>
          <Button plain key="find" onPress={() => find($)}><Text color={ink.focus}>{page.finding ? "Looking…" : "Find on Tailscale"}</Text></Button>
        </Box>
        {typeof found === "string" && <Text dimColor>{found}</Text>}
        {Array.isArray(found) && found.map((f, i) => f.mine ? <Button plain key={"found-" + i} onPress={() => act($,
          { address: f.address, code: "", picked: true, found: undefined, joinError: undefined }, undefined, () => "code")}>
          <Text color={ink.focus} wrap="truncate-end">{f.name + "  " + f.address}</Text>
        </Button> : <Text key={"found-" + i} dimColor wrap="wrap">{f.name + "  " + f.address + " · " + (f.owner ?? "another owner") + "'s: paste the line its machine shows"}</Text>)}
      </Box>
    </Box>;
  }

  if (page.rename !== undefined) onEnter("rename-field", () => save($));
  const refused = !j.machine && ctx.relay.refused;
  const down = page.reach !== undefined && page.reach !== "ok" && !refused;
  const ok = page.reach === "ok";
  const hostingHere = service.state === "on" && service.pin === j.pin;
  const host = (hostingHere || (!managed && page.host)) && ok;
  // As the board says it: a relay here with nobody else in connects nothing.
  const alone = host && !page.machines?.length;
  const state = refused ? "▲ connection refused" : down ? "▲ host does not answer" : alone ? "alone" : ok ? "● connected" : "Connecting…";
  // A machine joined by the file needs no new code to come back, so it leaves at one press.
  const leave = () => page.leaving ? undefined : act($, { leaving: true }, async () => {
    const said = await leaveRelay($, ctx.here, ctx.relay).finally(() => { page.leaving = false; });
    page.confirm = undefined;
    if (said.endsWith(UNCONFIRMED)) page.notice = UNCONFIRMED;
    else if (j.file) $.ui.toast("Left the relay · /shipgang join brings this machine back");
  }, () => "join-form");
  const link = (key: string, text: string, press: () => void) => <Button plain key={key} onPress={press}><Text color={ink.focus}>{text}</Text></Button>;
  const head = <Box flexWrap="wrap" justifyContent="space-between" columnGap={2}>
    <Box gap={2} flexWrap="wrap">
      <Text bold wrap="truncate-end">{j.machine || "joining…"}</Text>
      <Text color={refused || down ? "warning" : ok && !alone ? ink.running : ink.quiet}>{state}</Text>
    </Box>
    <Box gap={2} flexWrap="wrap">
      {!down && !refused && link("rename", "Rename", () => act($, { rename: j.machine, confirm: undefined, add: undefined }, undefined, () => "rename-field"))}
      {managed ? stopButton : link("leave", "Leave", () => j.file ? leave() : act($, { confirm: "leave", rename: undefined, add: undefined }, undefined, () => "cancel"))}
    </Box>
  </Box>;
  const self = page.confirm === "stop" ? stopButton : page.confirm === "leave"
    ? ask("leave", "Disconnect? This machine's key is deleted here.", page.leaving ? "Leaving…" : "Leave", leave, "leave")
    : page.rename !== undefined
      ? <Box key="self" flexDirection="column">
        <Input key="rename-field" label="This machine" value={page.rename} rows={1} submitLabel="save"
          onInput={v => typed({ rename: v })} onSubmit={v => { page.rename = v; void save($); }} />
        {page.renameError && <Text color="error">{page.renameError}</Text>}
        <Box gap={2}>
          <Button key="save" onPress={() => save($)}>Save</Button>
          <Button plain key="cancel" onPress={() => act($, { rename: undefined, renameError: undefined }, undefined, () => "rename")}>Cancel</Button>
        </Box>
      </Box>
      : head;
  const machines = page.machines ?? [];
  const local = page.local;
  const sessions = local?.rows ?? [];
  const shared = sessions.filter(s => s.shared).length;
  const nameWidth = Math.min(Math.floor(width / 2), Math.max(SESSION_WIDTH, ...sessions.map(s => s.name.length + 2)));
  const checkbox = (key: string, checked: boolean, name: string, detail?: string, current = false) =>
    <Box key={"row-" + key} flexDirection="column">
      <Button plain key={key} autoFocus={current || undefined} onPress={() => {
        if (focusedButton() !== key) void focusOn($, key).catch(() => undefined);
        return toggleShare($, key);
      }}>
        <Box width={width}>
          <Text color={checked ? ink.focus : ink.quiet}>{checked ? "[✓] " : "[ ] "}</Text>
          <Box width={narrow || detail === undefined ? width - 4 : nameWidth} flexShrink={0}>
            <Text bold={current} dimColor={!checked} wrap={detail === undefined ? "wrap" : "truncate-end"}>{name}</Text>
          </Box>
          {!narrow && detail !== undefined && <Text dimColor={!current} wrap="truncate-end">{detail}</Text>}
        </Box>
      </Button>
      {current && ctx.here.unsaved ? <Text color="warning">Sharing is off only until you close this terminal. Could not save the change.</Text>
        : page.failed === key && <Text color="error">Could not save this change. Try again.</Text>}
    </Box>;
  const firstInvite = hostingHere && ok && !machines.length && !!page.invite;
  // The plugin's folder holds its version, so nobody finds it by hand.
  const run = "node " + shellWord($.plugin.root + "/dist/relay.mjs");
  const machineWidth = Math.min(Math.floor(width / 3), Math.max(MACHINE_WIDTH, ...machines.map(m => m.machine.length + 2)));
  return <Box flexDirection="column" width={frame} paddingX={inset}>
    {title}
    {self}
    {status}
    {notice}
    {firstInvite && inviteCard($, e, false)}
    {down && <Text color="warning" wrap="wrap">{page.reach === "down" ? at(j.base) : denied(page.reach as Failure, j.base)}</Text>}
    {refused && <Text color="warning" wrap="wrap">{REFUSED}</Text>}
    <Box marginTop={1} justifyContent="space-between">
      <Text bold>Share from this machine</Text>
      {!narrow && local && <Text dimColor>{shared} of {sessions.length} {sessions.length === 1 ? "session" : "sessions"}</Text>}
    </Box>
    {local && sessions.slice(0, page.more ? undefined : LIMIT).map(s => checkbox("share:" + s.id, s.shared, s.name,
      s.project + (s.self ? " · this session" : ""), s.self))}
    {!page.more && sessions.length > LIMIT && <Box paddingLeft={4}>
      {link("more", "Show " + (sessions.length - LIMIT) + " more", () => act($, { more: true }, undefined, () => "share:" + sessions[LIMIT]!.id))}
    </Box>}
    {local && <Box key="later" flexDirection="column" marginTop={1}>
      {checkbox("share-new", local.defaultOn, SHARE_NEW)}
      <Box paddingLeft={5}><Text dimColor wrap="wrap">{shareNewHint(sessions.length ? "above" : undefined)}</Text></Box>
    </Box>}
    <Box marginTop={1}><Text bold>Other machines</Text></Box>
    {(page.asking ?? []).map(a => <Box key={"ask-" + a.id} flexDirection="column">
      <Text wrap="wrap">{whence(a)}</Text>
      <Box gap={2}>
        <Button plain key={"accept:" + a.id} onPress={() => answer($, a, true)}><Text color={ink.focus}>Accept</Text></Button>
        <Button plain key={"refuse:" + a.id} onPress={() => answer($, a, false)}><Text color="error">Refuse</Text></Button>
      </Box>
    </Box>)}
    {down && <Text dimColor>Shown again when the host answers.</Text>}
    {ok && !machines.length && <Text dimColor>{"No other machine has joined" + (host ? " yet." : ".")}</Text>}
    {ok && machines.map(m => page.confirm === "remove:" + m.machine
      ? ask("remove", "Remove " + m.machine + "? Its key stops working.", "Remove",
        () => act($, { confirm: undefined }, () => admin($, ["remove", m.machine])), "remove-" + m.machine)
      : <Box key={"m-" + m.machine} flexDirection={narrow ? "column" : "row"}>
        <Box flexGrow={1} flexShrink={1}>
          <Box width={machineWidth} flexShrink={0}><Text bold={!!m.terminals} dimColor={!m.terminals} wrap="truncate-end">{m.machine}</Text></Box>
          <Text dimColor={!m.terminals} wrap="truncate-end">{m.terminals ? m.sessions?.join(", ") || open(m.terminals) : ago(page.now, m.seen)}</Text>
        </Box>
        {host && link("remove-" + m.machine, "Remove", () => act($, { confirm: "remove:" + m.machine, rename: undefined }, undefined, () => "cancel"))}
      </Box>)}
    {host && !firstInvite && (page.card ? inviteCard($, e, true) : <Box flexDirection="column" marginTop={1}>
      {page.addError && <Text color="error">{page.addError}</Text>}
      <Box><Button plain key="add" onPress={() => openInvite($)}><Text {...primaryAction}> Add a machine </Text></Button></Box>
    </Box>)}
    {host && <Box marginTop={1} justifyContent="space-between" columnGap={2}>
      <Box flexShrink={1}><Text dimColor wrap="wrap">{"Without Claude: " + (managed ? "Stop hosting, then run " : "") + run}</Text></Box>
      <Button plain key="copy-run" onPress={press => copyRun($, press, run)}><Text color={ink.focus}>Copy</Text></Button>
    </Box>}
  </Box>;
}
