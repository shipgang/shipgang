import type { EngineInterface, RenderInput, UiPressArgument } from "claude-code";
import { addBySshNames, at, findRelays, joinRelay, leaveRelay, REFUSED, denied, renameMachine, UNCONFIRMED, type Failure } from "../contacts/hooks/relay";
import { ink, paneGrid, primaryAction } from "./appearance";
import { focusedButton, moveRing, onEnter } from "./form-focus";
import { hostHere, stopHosting } from "../contacts/hooks/relay-host";
import { ctx, page, redraw, toggleShare, type Page } from "./machine-state";
import { PANE } from "./model";
import { location } from "./peers";

const NARROW = 40;
const MAX_WIDTH = 80;
const LIMIT = 6;
const SECOND = 1000;
const HOUR = 3600;
const DAY = 86_400;
const SESSION_WIDTH = 16;
const MACHINE_WIDTH = 13;
const ADMIN_MS = 10_000;
// Long enough for the host to draw the frame that holds the element focus moves to.
const FOCUS_MS = 50;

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

// When a button disappears the host can transfer focus to another destructive action.
function act($: EngineInterface, change: Partial<Page>, then?: () => Promise<unknown>, focus?: () => string) {
  Object.assign(page, { notice: undefined }, change);
  $.ui.invalidate("ui.render");
  const done = then ? then().catch((error: Error) => { page.notice = error.message; }).finally(() => {
    $.ui.invalidate("ui.render");
    return redraw($, change.joining);
  }) : Promise.resolve();
  if (focus) void done.then(() => focusOn($, focus())).catch(() => undefined);
  return then ? done : undefined;
}

async function focusOn($: EngineInterface, key: string) {
  if (!key) return;
  await $.clock.sleep(FOCUS_MS);
  if ((await location($)).page !== "machines") return;
  if ((await $.ui.focus({ requestId: PANE, key }).catch(() => ({ deny: "" }))).deny === undefined) moveRing(key);
}

function hostHereAndInvite($: EngineInterface) {
  if (page.hosting) return;
  return act($, { hosting: true }, async () => {
    const result = await hostHere($, ctx.here, ctx.relay).finally(() => { page.hosting = false; });
    if (!result.ok) page.notice = result.say;
    else page.copied = false;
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

function join($: EngineInterface) {
  if (page.joining) return;
  const { here, relay } = ctx;
  const [address, code, pin] = (page.address + " " + page.code).trim().replace(/^\/shipgang\s+join\s+/, "").split(/\s+/);
  if (!address || !code) return act($, { joinError: "Paste the whole line from your first machine." });
  return act($, { joining: true, joinError: undefined }, async () => {
    const done = await joinRelay($, here, relay, address, code, pin).finally(() => { page.joining = false; });
    if (done.ok) Object.assign(page, { joinForm: false, address: "", code: "", picked: false, copied: false, found: undefined });
    else page.joinError = done.say;
  }, () => !page.joined || page.reach === "removed" ? "" : page.local?.rows[0] ? "share:" + page.local.rows[0].id : "leave");
}

function find($: EngineInterface) {
  if (page.finding) return;
  return act($, { finding: true, found: undefined }, async () => {
    page.found = await findRelays($).finally(() => { page.finding = false; });
  });
}

function save($: EngineInterface) {
  const name = page.rename?.trim();
  if (!name) return;
  return act($, { renameError: undefined }, async () => {
    const done = await renameMachine($, name);
    if (done.ok) page.rename = undefined;
    else page.renameError = done.say;
  }, () => page.rename === undefined ? "rename" : "rename-field");
}

function add($: EngineInterface) {
  if (page.service.state === "on") return act($, { add: page.service.line, addError: undefined, copied: false }, undefined, () => "copy");
  return act($, { addError: undefined, copied: false }, async () => {
    const line = /in Claude Code: (\/shipgang join \S+ \S+ \S+)/.exec(await admin($, ["code"]))?.[1];
    if (line) page.add = line;
    else page.addError = "No invitation code was created.";
  }, () => page.add ? "copy" : "add");
}

function addOverSsh($: EngineInterface) {
  const names = (page.ssh ?? "").trim().split(/[\s,]+/).filter(Boolean);
  if (!names.length || page.sshing) return;
  return act($, { sshing: true, sshSaid: undefined }, async () => {
    page.sshSaid = await addBySshNames($, ctx.lock, names).finally(() => { page.sshing = false; });
  }, () => "ssh-field");
}

async function copyRun($: EngineInterface, press: UiPressArgument, run: string) {
  const r = await $.ui.copy({ text: run, surface: press.surface });
  $.ui.toast(r.isCopied ? "Copied" : "Not copied here. Select the line instead.");
}

async function copy($: EngineInterface, press: UiPressArgument, line: string) {
  const r = await $.ui.copy({ text: line, surface: press.surface });
  act($, r.isCopied ? { copied: true, addError: undefined } : { copied: false, addError: "Not copied here. Select the line instead." });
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
    if (!page.joinForm) return <Box flexDirection="column" width={frame} paddingX={inset}>
      {title}
      {page.reach === "removed" && j && <Text color="warning">This machine is no longer connected to {at(j.base)}.</Text>}
      <Box flexDirection="column" marginTop={1}>
        <Text>Let Claude sessions on your machines message each other. Only connect machines you own.</Text>
        {sharing}
      </Box>
      <Box flexDirection="column" marginTop={1}>
        {status}
        {(!managed || service.state === "on") && <Button plain key="host" onPress={() => hostHereAndInvite($)}><Text color={ink.focus} bold>{page.hosting ? "Starting…" : "Host here"}</Text></Button>}
        {managed && stopButton}
        {!managed && <Text dimColor>Other machines connect to this one. Leave Claude open here.{service.previous ? " Your previous machines reconnect automatically." : ""}</Text>}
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
        {Array.isArray(found) && found.map((f, i) => <Button plain key={"found-" + i} onPress={() => act($,
          { address: f.address, code: "", picked: true, found: undefined, joinError: undefined }, undefined, () => "code")}>
          <Text color={ink.focus} wrap="truncate-end">{f.name + "  " + f.address}</Text>
        </Button>)}
      </Box>
    </Box>;
  }

  if (page.rename !== undefined) onEnter("rename-field", () => save($));
  const refused = !j.machine && ctx.relay.refused;
  const down = page.reach !== undefined && page.reach !== "ok" && !refused;
  const ok = page.reach === "ok";
  const hostingHere = service.state === "on" && service.line.endsWith(" " + j.pin);
  const host = (hostingHere || (!managed && page.host)) && ok;
  const state = refused ? "▲ connection refused" : down ? "▲ host does not answer" : ok ? "● connected" : "Connecting…";
  // A machine joined by the file needs no new code to come back, so it leaves at one press.
  const leave = () => page.leaving ? undefined : act($, { leaving: true }, async () => {
    const said = await leaveRelay($, ctx.here).finally(() => { page.leaving = false; });
    page.confirm = undefined;
    if (said.endsWith(UNCONFIRMED)) page.notice = UNCONFIRMED;
    else if (j.file) $.ui.toast("Left the relay · /shipgang join brings this machine back");
  }, () => "join-form");
  const link = (key: string, text: string, press: () => void) => <Button plain key={key} onPress={press}><Text color={ink.focus}>{text}</Text></Button>;
  const head = <Box flexWrap="wrap" justifyContent="space-between" columnGap={2}>
    <Box gap={2} flexWrap="wrap">
      <Text bold wrap="truncate-end">{j.machine || "joining…"}</Text>
      <Text color={refused || down ? "warning" : ok ? ink.running : ink.quiet}>{state}</Text>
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
  const checkbox = (key: string, checked: boolean, name: string, detail: string, current = false) =>
    <Box key={"row-" + key} flexDirection="column">
      <Button plain key={key} autoFocus={current || undefined} onPress={() => {
        if (focusedButton() !== key) void focusOn($, key).catch(() => undefined);
        return toggleShare($, key);
      }}>
        <Box width={width}>
          <Text color={checked ? ink.focus : ink.quiet}>{checked ? "[✓] " : "[ ] "}</Text>
          <Box width={narrow ? width - 4 : nameWidth} flexShrink={0}>
            <Text bold={current} dimColor={!checked} wrap="truncate-end">{name}</Text>
          </Box>
          {!narrow && <Text dimColor={!current} wrap="truncate-end">{detail}</Text>}
        </Box>
      </Button>
      {current && ctx.here.unsaved ? <Text color="warning">Sharing is off only until you close this terminal. Could not save the change.</Text>
        : page.failed === key && <Text color="error">Could not save this change. Try again.</Text>}
    </Box>;
  const firstInvite = hostingHere && ok && !machines.length;
  const invite = (line: string, done: boolean) => <Box flexDirection="column" marginTop={1}>
    <Text>Paste this in Claude Code on another machine:</Text>
    <Text color={ink.accent} wrap="wrap">{line}</Text>
    {page.addError && <Text color="error">{page.addError}</Text>}
    <Box justifyContent="space-between" flexWrap="wrap">
      <Text dimColor>One use · 10 min</Text>
      <Box gap={2}>
        <Button key="copy" onPress={press => copy($, press, line)}>{page.copied ? "Copied" : "Copy"}</Button>
        {done && <Button plain key="done" onPress={() => act($, { add: undefined, addError: undefined, copied: false }, undefined, () => "add")}>Done</Button>}
      </Box>
    </Box>
    <Input key="ssh-field" label={field("Or by ssh")} placeholder="studio me@nas" value={page.ssh ?? ""} rows={1} submitLabel="add"
      onInput={v => { page.ssh = v; }} onSubmit={v => { page.ssh = v; void addOverSsh($); }} />
    {page.sshing ? <Text dimColor>Adding over ssh…</Text> : page.sshSaid && <Text wrap="wrap">{page.sshSaid}</Text>}
  </Box>;
  // The plugin's folder holds its version, so nobody finds it by hand.
  const run = "node " + shellWord($.plugin.root + "/dist/relay.mjs");
  const machineWidth = Math.min(Math.floor(width / 3), Math.max(MACHINE_WIDTH, ...machines.map(m => m.machine.length + 2)));
  return <Box flexDirection="column" width={frame} paddingX={inset}>
    {title}
    {self}
    {status}
    {notice}
    {firstInvite && invite(service.line, false)}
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
    {local && checkbox("share-new", local.defaultOn, "New sessions", local.defaultOn ? "start shared" : "start not shared")}
    <Box marginTop={1}><Text bold>Other machines</Text></Box>
    {down && <Text dimColor>Shown again when the host answers.</Text>}
    {ok && !machines.length && <Text dimColor>No other machine has joined{host ? " yet." : "."}</Text>}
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
    {host && !firstInvite && (page.add ? invite(page.add, true) : <Box flexDirection="column" marginTop={1}>
      {page.addError && <Text color="error">{page.addError}</Text>}
      <Box><Button plain key="add" onPress={() => add($)}><Text {...primaryAction}> Add a machine </Text></Button></Box>
    </Box>)}
    {host && <Box marginTop={1} justifyContent="space-between" columnGap={2}>
      <Box flexShrink={1}><Text dimColor wrap="wrap">{"Without Claude: " + (managed ? "Stop hosting, then run " : "") + run}</Text></Box>
      <Button plain key="copy-run" onPress={press => copyRun($, press, run)}><Text color={ink.focus}>Copy</Text></Button>
    </Box>}
  </Box>;
}
