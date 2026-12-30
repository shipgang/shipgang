import type { EngineInterface, On, RenderChildren, RenderInput, UiPressArgument } from "claude-code";
import type { Here } from "./deliver";
import type { ReadLock } from "./lock";
import { at, findRelays, joined, joinRelay, leaveRelay, machinesOf, REFUSED, denied, relayHere, renameMachine, type Failure, type Found, type Joined, type Machine, type Relay } from "./relay";

export const PANE = "shipgang-contacts";
const REFRESH_MS = 4000;
const NARROW = 56;
const ADMIN_MS = 10_000;
// Long enough for the host to draw the frame that holds the element focus moves to.
const FOCUS_MS = 50;
// ShipGang's pane colors, copied: this plugin installs on its own.
const ink = { accent: "claude", running: "success", muted: "subtle" } as const;

type Reach = "ok" | "removed" | Failure;
type Page = {
  joined?: Joined; machines?: Machine[]; reach?: Reach; host: boolean; now: number; leaving?: boolean;
  confirm?: string; rename?: string; renameError?: string; add?: string; addError?: string; copied?: boolean; notice?: string;
  address: string; code: string; joinError?: string; joining?: boolean; found?: Found[] | string; finding?: boolean;
};
const page: Page = { host: false, now: 0, address: "", code: "" };
let timer: (() => void) | undefined;
type Ctx = { here: Here; lock: ReadLock; relay: Relay };
let ctx: Ctx | undefined;

// The terminal clears an Input on Return, so a field's main action runs from the Return key instead (as ShipGang does).
// The element focus is on, when it is one of this page's; Return anywhere else, such as the host's ✕, is the host's.
let ring: string | undefined;
let buttons = new Set<string>();
let fields = new Set<string>();

function keysOf(node: unknown, kind: string, keys = new Set<string>()) {
  if (Array.isArray(node)) for (const child of node) keysOf(child, kind, keys);
  else if (node && typeof node === "object") {
    const { type, props, children } = node as { type?: unknown; props?: { key?: unknown }; children?: unknown };
    if (type === kind && typeof props?.key === "string") keys.add(props.key);
    keysOf(children, kind, keys);
  }
  return keys;
}


async function load($: EngineInterface, lock: ReadLock, relay: Relay, probe: boolean) {
  page.now = await $.clock.now();
  const was = await joined($);
  if (!was) return Object.assign(page, { joined: undefined, machines: undefined, reach: undefined, host: false });
  const got = await machinesOf($, was);
  // It keeps the name the relay knows this machine by.
  const j = await joined($) ?? was;
  // A message's turn reads nothing of this machine but its project, and the relay's state file is not that.
  if (probe && !lock.locked) page.host = await relayHere($, j).catch(() => false);
  page.joined = j;
  if (got === "removed") relay.removed = true;
  else if (Array.isArray(got)) relay.removed = false;
  page.reach = Array.isArray(got) ? "ok" : got;
  page.machines = Array.isArray(got) ? got.filter(m => m.machine !== j.machine).sort((a, b) => Number(!a.terminals) - Number(!b.terminals) || a.machine.localeCompare(b.machine)) : undefined;
}

async function admin($: EngineInterface, args: string[]) {
  const r = await $.process.run(["node", $.plugin.root + "/relay/relay.mjs", ...args], { timeoutMs: ADMIN_MS });
  if (r.exitCode !== 0) throw new Error(r.stderr.trim() || "The relay did not answer.");
  return r.stdout;
}

function ago(now: number, at?: number) {
  if (!at) return "offline";
  const s = Math.max(0, Math.round((now - at) / 1000));
  const span = s < 60 ? "just now" : s < 3600 ? Math.floor(s / 60) + " min ago" : s < 86_400 ? Math.floor(s / 3600) + "h ago" : Math.floor(s / 86_400) + "d ago";
  return "offline · " + span;
}
const open = (n: number) => n + (n === 1 ? " session open" : " sessions open");

async function redraw($: EngineInterface, probe = false) {
  if (ctx) await load($, ctx.lock, ctx.relay, probe).catch(() => undefined);
  $.ui.invalidate("ui.render");
}

/** `focus`: where focus goes once the change is drawn, since the host hands a vanished button's focus to whatever is
 * next, such as a Remove that removes. */
function act($: EngineInterface, change: Partial<Page>, then?: () => Promise<unknown>, focus?: () => string) {
  Object.assign(page, { notice: undefined }, change);
  $.ui.invalidate("ui.render");
  const done = then ? then().catch((error: Error) => { page.notice = error.message; }).finally(() => {
    // The reason shows now; reloading the list waits on the same relay.
    $.ui.invalidate("ui.render");
    return redraw($);
  }) : Promise.resolve();
  if (focus) void done.then(() => focusOn($, focus())).catch(() => undefined);
  return then ? done : undefined;
}

async function focusOn($: EngineInterface, key: string) {
  if (!key) return;
  await $.clock.sleep(FOCUS_MS);
  if ((await $.ui.focus({ requestId: PANE, key }).catch(() => ({ deny: "" }))).deny === undefined) ring = key;
}

function stop() {
  timer?.();
  timer = undefined;
}

function join($: EngineInterface) {
  if (page.joining || !ctx) return;
  const { here, relay } = ctx;
  // The whole line the relay printed may be pasted into Address.
  const [address, code, pin] = (page.address + " " + page.code).trim().replace(/^\/contacts\s+join\s+/, "").split(/\s+/);
  if (!address || !code) return act($, { joinError: "Paste the line the relay shows, or type its address and its code and pin." });
  return act($, { joining: true, joinError: undefined }, async () => {
    const done = await joinRelay($, here, relay, address, code, pin).finally(() => { page.joining = false; });
    if (done.ok) Object.assign(page, { address: "", code: "", found: undefined });
    else page.joinError = done.say;
    await redraw($, true);
  }, () => !page.joined || page.reach === "removed" ? "" : page.reach === "ok" ? "rename" : "leave");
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
  return act($, { addError: undefined, copied: false }, async () => {
    const line = /in Claude Code: (\/contacts join \S+ \S+ \S+)/.exec(await admin($, ["code"]))?.[1];
    if (line) page.add = line;
    else page.addError = "The relay gave no code.";
  }, () => page.add ? "copy" : "add");
}

async function copy($: EngineInterface, press: UiPressArgument) {
  if (!page.add) return;
  const r = await $.ui.copy({ text: page.add, surface: press.surface });
  act($, r.isCopied ? { copied: true } : { addError: "Not copied here. Select the line instead." });
}

async function tick($: EngineInterface) {
  const shown = (await $.ui.panes().catch(() => [])).some(p => p.id === PANE && p.isPlaced);
  if (shown) await redraw($);
  else stop();
}

export function machinesHooks(on: On, here: Here, lock: ReadLock, relay: Relay) {
  ctx = { here, lock, relay };
  on("command.run", { command: "contacts" }, async ($, e, next) => {
    if (e.args.trim()) return next(e);
    Object.assign(page, { confirm: undefined, rename: undefined, renameError: undefined, add: undefined, addError: undefined, notice: undefined, joinError: undefined });
    // Drawn from the store at once: a relay that does not answer takes seconds to say so.
    const j = await joined($).catch(() => undefined);
    if (j?.base !== page.joined?.base || j?.key !== page.joined?.key) Object.assign(page, { machines: undefined, reach: undefined, host: false });
    page.joined = j;
    const placed = await $.ui.open({ id: PANE, title: "Machines", closeOnEscape: true, ...(e.origin.kind === "composer" && { focus: true }) });
    if (!placed.isPlaced) return next(e);
    void redraw($, true);
    stop();
    timer = $.clock.every(REFRESH_MS, () => tick($)).cancel;
    return { text: "Machines opened.", isTextDisplayOnly: true };
  });
  on("ui.close", async (_, e, next) => {
    if (e.id === PANE) stop();
    return next(e);
  });
  on("ui.key", { component: "Pane", requestId: PANE, key: "return" }, ($, e, next) => {
    if (e.shift || e.meta || e.ctrl || !ring || !fields.has(ring)) return next(e);
    void Promise.resolve(ring === "rename-field" ? save($) : join($)).catch(() => undefined);
    return {};
  });
  on("ui.focus", { requestId: PANE }, async (_, e, next) => {
    const result = await next(e);
    const element = e.element ?? "";
    if (!result.deny) ring = buttons.has(element) || fields.has(element) ? element : undefined;
    return result;
  });
  on("ui.render", { component: "Pane", requestId: PANE }, async ($, e) => {
    const tree = render($, e);
    buttons = keysOf(tree, "Button");
    fields = keysOf(tree, "Input");
    if (ring && !buttons.has(ring) && !fields.has(ring)) ring = undefined;
    return tree;
  });
}

function render($: EngineInterface, e: RenderInput<"Pane">) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const narrow = e.props.bodyColumns < NARROW;
  const j = page.joined;
  const label = Math.min(20, Math.max(13, ...(page.machines ?? []).map(m => m.machine.length + 2)));
  // One row: a name, what it is now, and its buttons; a narrow pane gives the name a line of its own.
  const row = (key: string, name: string, state: RenderChildren, end?: RenderChildren, dim = false) => narrow
    ? <Box key={key} flexDirection="column">
      <Text bold={!dim} wrap="truncate-end">{name}</Text>
      <Box justifyContent="space-between" paddingLeft={2}><Box flexShrink={1}>{state}</Box><Box gap={2}>{end}</Box></Box>
    </Box>
    : <Box key={key} gap={1}>
      <Box width={label} flexShrink={0}><Text dimColor={dim} bold={!dim} wrap="truncate-end">{name}</Text></Box>
      <Box flexGrow={1} flexShrink={1}>{state}</Box>
      <Box gap={2}>{end}</Box>
    </Box>;
  const ask = (key: string, question: string, yes: string, onYes: () => unknown, back: string) => <Box key={key} flexDirection={narrow ? "column" : "row"} gap={narrow ? 0 : 2}>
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

  // The host draws no pane title, so the body names itself.
  const title = <Text bold>Machines</Text>;
  if (!j || page.reach === "removed") {
    const found = page.found;
    return <Box flexDirection="column">
      {title}
      {j && <Text color="warning">The relay at {at(j.base)} no longer knows "{j.machine}".</Text>}
      <Text bold>Join a relay</Text>
      <Input key="address" label="Address" placeholder="100.x.y.z:47621, or the whole line" value={page.address} rows={1} submitLabel="join"
        onInput={v => typed({ address: v })} onSubmit={v => { page.address = v; void join($); }} />
      <Input key="code" label="Code" placeholder="the code and pin the relay machine shows" value={page.code} rows={1} submitLabel="join"
        onInput={v => typed({ code: v })} onSubmit={v => { page.code = v; void join($); }} />
      {page.joinError && <Text color="error">{page.joinError}</Text>}
      <Box justifyContent="space-between">
        <Button key="join" onPress={() => join($)}>{page.joining ? "Joining…" : "Join"}</Button>
        <Button plain key="find" onPress={() => find($)}>{page.finding ? "Looking on Tailscale…" : "Find on Tailscale"}</Button>
      </Box>
      {typeof found === "string" && <Text dimColor>{found}</Text>}
      {Array.isArray(found) && found.map((f, i) => <Button plain key={"found-" + i} onPress={() => act($, { address: f.address, joinError: undefined }, undefined, () => "code")}>
        {f.name + "  " + f.address}
      </Button>)}
      <Text> </Text>
      <Text dimColor>No relay yet? On a machine that stays on, run:</Text>
      <Text wrap="wrap">  node {$.plugin.root}/relay/relay.mjs</Text>
    </Box>;
  }

  const refused = !j.machine && ctx?.relay.refused;
  const down = page.reach !== undefined && page.reach !== "ok" && !refused;
  const ok = page.reach === "ok";
  const host = page.host && ok;
  const self = page.confirm === "leave"
    ? ask("leave", "Leave the relay? This machine's key is deleted here.", page.leaving ? "Leaving…" : "Leave", () => page.leaving ? undefined : act($, { leaving: true }, async () => {
      await leaveRelay($).finally(() => { page.leaving = false; });
      page.confirm = undefined;
    }, () => "address"), "leave")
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
      : row("self", narrow ? "This machine  " + (j.machine || "joining…") : "This machine", narrow ? undefined : <Text bold wrap="truncate-end">{j.machine || "joining…"}</Text>, [
        !down && !refused && <Button plain key="rename" onPress={() => act($, { rename: j.machine, confirm: undefined, add: undefined }, undefined, () => "rename-field")}>Rename</Button>,
        <Button plain key="leave" onPress={() => act($, { confirm: "leave", rename: undefined, add: undefined }, undefined, () => "cancel")}>Leave</Button>,
      ], true);
  const machines = page.machines ?? [];
  return <Box flexDirection="column">
    {title}
    {self}
    {row("relay", "Relay", <Text wrap="truncate-end">{at(j.base)}</Text>,
      down ? <Text color="warning">{page.reach === "other" ? "another key" : page.reach === "curl" ? "no curl" : page.reach === "unpinned" ? "curl cannot pin" : "does not answer"}</Text>
        : ok && <Text color={ink.running}>● connected</Text>, true)}
    {down && page.reach !== "down" && <Text color="warning" wrap="wrap">{denied(page.reach as Failure, j.base)}</Text>}
    {refused && <Text color="warning" wrap="wrap">{REFUSED}</Text>}
    {ok && <Text color={ink.muted}>{"─".repeat(Math.max(1, e.props.bodyColumns))}</Text>}
    {ok && !machines.length && <Text dimColor>No other machine has joined{host ? " yet." : "."}</Text>}
    {ok && machines.map(m => page.confirm === "remove:" + m.machine
      ? ask("remove", "Remove " + m.machine + "? Its key stops working.", "Remove",
        () => act($, { confirm: undefined }, () => admin($, ["remove", m.machine])), "remove-" + m.machine)
      : row("m-" + m.machine, m.machine, m.terminals ? <Text>{open(m.terminals)}</Text> : <Text dimColor>{ago(page.now, m.seen)}</Text>,
        host && <Button plain key={"remove-" + m.machine} onPress={() => act($, { confirm: "remove:" + m.machine, rename: undefined }, undefined, () => "cancel")}>Remove</Button>))}
    {page.notice && <Text color="error">{page.notice}</Text>}
    {host && (page.add
      ? <Box flexDirection="column" marginTop={1}>
        <Text>On the other machine, in Claude Code, paste:</Text>
        <Text color={ink.accent} wrap="wrap">  {page.add}</Text>
        {page.addError && <Text color="error">{page.addError}</Text>}
        <Box justifyContent="space-between">
          <Text dimColor>One use · 10 min</Text>
          <Box gap={2}>
            <Button key="copy" onPress={press => copy($, press)}>{page.copied ? "Copied" : "Copy"}</Button>
            <Button plain key="done" onPress={() => act($, { add: undefined, addError: undefined, copied: false }, undefined, () => "add")}>Done</Button>
          </Box>
        </Box>
      </Box>
      : <Box flexDirection="column" marginTop={1}>
        {page.addError && <Text color="error">{page.addError}</Text>}
        <Box><Button key="add" onPress={() => add($)}>Add a machine</Button></Box>
      </Box>)}
  </Box>;
}
