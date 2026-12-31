import { expect, mock, test, type Engine } from "claude-code/testing";
import type { On } from "claude-code";
import { paneAt } from "./dock-rows";

const BASE = "https://100.101.7.3:47621";
const PIN = "S".repeat(43) + "=";
const LINE = "/shipgang join 100.101.7.3:47621 K7MPQ-3XHTR " + PIN;
const HOUR = 3_600_000;
// sha256 of "machine-key", as the relay keeps it.
const KEY_HASH = "07e9236af2ff422fe354b6152f4f57b73f956d59d8fa22632d3965259c1e1034";

type Options = { joined?: boolean; host?: boolean; other?: boolean; sessions?: number };
async function setup($: Engine, on: On, { joined = true, host = false, other = false, sessions = 1 }: Options = {}) {
  const clock = mock.clock(on);
  const now = clock.now();
  mock.store(on, joined ? { relay: { base: BASE, key: "machine-key", machine: "studio", pin: PIN } } : {});
  const hosted: Record<string, { hash: string }> = other ? { someone: { hash: "0".repeat(64) } } : { studio: { hash: KEY_HASH } };
  const relay = {
    choice: "", line: LINE, answers: true, known: true, readOnly: false, me: "studio", hosted, paths: [] as string[], focus: [] as string[], admin: [] as string[][], copied: "", tools: [] as string[],
    stall: undefined as Promise<void> | undefined, listFails: false,
    machines: [
      { machine: "studio", terminals: 1, seen: now },
      { machine: "macbook", terminals: 0, seen: now - 2 * HOUR },
      { machine: "linuxbox", terminals: 3, seen: now },
    ],
  };
  on("env.get", (_, e) => ({ value: e.name === "HOME" ? "/home/me" : undefined }));
  const hidden = new Set<string>();
  const peers = Array.from({ length: sessions - 1 }, (_, i) => "local-" + i + ".json");
  on("fs.list", (_, e) => ({ value: (e.path.endsWith("/alive") ? peers : [...hidden]).map(name => ({
    name, kind: "file" as const, size: 1, mtimeMs: now, isLink: false,
  })) }));
  on("fs.write", (_, e, next) => {
    if (e.path.endsWith("/.shipgang-machines/host")) {
      if (relay.readOnly) throw new Error("read-only");
      relay.choice = e.text.trim();
      return { value: undefined };
    }
    if (!e.path.includes("/unshared/")) return next(e);
    if (relay.readOnly) throw new Error("read-only");
    hidden.add(e.path.split("/").at(-1)!);
    return { value: undefined };
  });
  on("fs.exists", (_, e) => ({ value: e.path.includes("/unshared/") && hidden.has(e.path.split("/").at(-1)!) }));
  on("fs.read", (_, e) => {
    if (e.path.includes("/alive/")) return { value: JSON.stringify({ name: "web", title: e.path.split("/").at(-1)!.slice(0, -5), typed: 1 }) };
    if (e.path.endsWith("/.shipgang-machines/host")) return { value: relay.choice };
    if (host && e.path === "/home/me/.shipgang-machines/relay.json") return { value: JSON.stringify({ port: 47621, pin: PIN, admin: "never shown", machines: relay.hosted }) };
    throw new Error("ENOENT");
  });
  // The relay, as curl reaches it: the call is in the config on stdin.
  const relayCall = async (config: string) => {
    const done = (exitCode: number, stdout = "") => ({ value: { exitCode, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } });
    // A relay this machine hosts ends once the choice is off.
    if (!relay.answers || (host && relay.choice === "off")) return done(7);
    const pin = /^pinnedpubkey = "sha256\/\/(.*)"$/m.exec(config)?.[1];
    if (pin !== undefined && pin !== PIN) return done(90);
    const path = /^url = "https:\/\/[^/]+([^"]*)"/m.exec(config)![1]!;
    const raw = /^data-raw = "(.*)"$/m.exec(config)?.[1] ?? "{}";
    const body = JSON.parse(raw.replace(/\\(.)/g, "$1")) as { name?: string; machine?: string };
    relay.paths.push(path);
    if (path === "/machines" && relay.stall) {
      const stall = relay.stall;
      relay.stall = undefined;
      await stall;
      return done(7);
    }
    const reply = (status: number, value?: unknown) => done(0, (value === undefined ? "" : JSON.stringify(value)) + "\n" + status);
    if (path === "/admin/line") return reply(200, { join: relay.line, hosted: true });
    if (path === "/hello") return reply(200, { relay: "shipgang-contacts", pin: PIN });
    if (path === "/machines") return relay.known ? reply(200, { me: relay.me, machines: relay.machines }) : reply(401, { say: "Unknown machine." });
    if (path === "/rename" && body.name === "linuxbox") return reply(409, { say: "linuxbox is taken." });
    if (path === "/rename") return reply(200, { machine: relay.me = body.name! });
    if (path === "/join") return reply(200, { machine: relay.me = body.machine!, key: "new-key-0123456789" });
    return reply(200, path === "/inbox" || path === "/contacts" ? [] : {});
  };
  on("process.run", (_, e) => {
    if (e.argv[0] === "curl") return relayCall(e.init?.stdin ?? "");
    const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } });
    if (e.argv[0] === "node" && e.argv[1]?.endsWith("/contacts/relay/relay.mjs")) {
      relay.admin.push([...e.argv]);
      return ok(e.argv[2] === "code" ? "Join code: K7MPQ-3XHTR (one use, 10 min)\nOn another machine, in Claude Code: " + LINE : "Removed.");
    }
    if (e.argv[0] === "hostname") return ok("laptop\n");
    if (e.argv[1] === "status") return ok(JSON.stringify({ BackendState: "Running", Peer: { a: { DNSName: "studio.tail.ts.net.", TailscaleIPs: ["100.101.7.3"], Online: true } } }));
    throw new Error("unexpected " + e.argv.join(" "));
  });
  on("ui.open", (_, e) => { expect(e.id).toBe("shipgang"); return { value: { isPlaced: true } }; });
  on("mcp.call", { tool: "agent_list" }, () => ({ value: relay.listFails ? { content: [], isError: true }
    : { content: [], isError: false, structuredContent: { panelProtocol: "intent-v1", sessions: [] } } }));
  on("ui.panes", () => ({ value: [{ id: "shipgang", title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  on("ui.focus", { plugin: "*" }, (_, e) => { relay.focus.push(e.element ?? ""); return {}; });
  on("ui.copy", (_, e) => { relay.copied = e.text; return { value: { isCopied: true } }; });
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("tool.register", (_, e) => { relay.tools.push(e.name); return { value: { tool: "mcp__shipgang__" + e.name } }; });
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("session.id", () => ({ value: "12345678-1234-4123-8123-123456789abc" }));
  await $.session.start({ isInteractive: true, surface: "terminal", cwd: "/" });
  const opened = await $.command.run({ command: "shipgang", args: "machines", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  const ui = await $.ui.mount(paneAt(80, 20));
  await clock.settle();
  return { ui, relay, clock, opened, hidden };
}

test("Host here shows one current line until another machine joins; Stop keeps its membership for next time", async ($, on) => {
  const { ui, relay, clock } = await setup($, on, { host: true, joined: false });
  relay.machines = [{ machine: "laptop", terminals: 1, seen: clock.now() }];
  await ui.press({ key: "host" });
  expect(relay.choice).toBe("on");
  expect(await ui.find({ key: "leave" })).toBeUndefined();
  expect(await ui.find({ key: "add" })).toBeUndefined();
  await ui.press({ key: "copy" });
  expect(relay.copied).toBe(LINE);
  relay.machines.push({ machine: "studio", terminals: 1, seen: clock.now() });
  relay.line = LINE.replace("K7MPQ", "ABCDE");
  await clock.advance(4000);
  expect(await ui.find({ key: "copy" })).toBeUndefined();
  await ui.press({ key: "add" });
  await ui.press({ key: "copy" });
  expect(relay.copied).toBe(relay.line);
  expect(relay.admin).toHaveLength(0);
  await ui.press({ key: "stop-host" });
  expect(await ui.find({ type: "Text", text: /until you host again/ })).toBeDefined();
  relay.readOnly = true;
  await ui.press({ key: "confirm-stop" });
  expect(await ui.find({ type: "Text", text: /Still hosting/ })).toBeDefined();
  relay.readOnly = false;
  await ui.press({ key: "stop-host" });
  await ui.press({ key: "confirm-stop" });
  expect(relay.choice).toBe("off");
  expect(relay.paths).not.toContain("/forget");
  expect(await ui.find({ key: "host" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /previous machines reconnect/ })).toBeDefined();
  await ui.unmount();
});

test("the relay machine adds a machine with the relay's own command and removes one after asking once", async ($, on) => {
  const { ui, relay, opened } = await setup($, on, { host: true });
  expect(opened.text).toBe("Machines opened.");
  expect(await ui.find({ type: "Text", text: "3 sessions open" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: "offline · 2h ago" })).toBeDefined();
  expect(await ui.find({ key: "remove-studio" })).toBeUndefined();
  await ui.press({ key: "add" });
  expect(relay.admin.at(-1)?.slice(2)).toEqual(["code"]);
  expect(await ui.find({ type: "Text", text: new RegExp(LINE) })).toBeDefined();
  await ui.press({ key: "copy" });
  expect(relay.copied).toBe(LINE);
  await ui.press({ key: "done" });
  expect(await ui.find({ type: "Text", text: new RegExp(LINE) })).toBeUndefined();
  await ui.press({ key: "remove-macbook" });
  expect(await ui.find({ type: "Text", text: "Remove macbook? Its key stops working." })).toBeDefined();
  expect(relay.admin).toHaveLength(1);
  await ui.press({ key: "confirm-remove" });
  expect(relay.admin.at(-1)?.slice(2)).toEqual(["remove", "macbook"]);
  await ui.unmount();
});

test("another machine only sees the list; a taken name stays in the field; a relay that stops answering keeps Leave", async ($, on) => {
  const { ui, relay, clock } = await setup($, on);
  expect(await ui.find({ type: "Text", text: "linuxbox" })).toBeDefined();
  expect(await ui.find({ key: "remove-macbook" })).toBeUndefined();
  expect(await ui.find({ key: "add" })).toBeUndefined();
  await ui.press({ key: "rename" });
  await ui.input({ key: "rename-field", text: "linuxbox", kind: "submit" });
  expect(await ui.find({ type: "Text", text: "linuxbox is taken." })).toBeDefined();
  expect(await ui.find({ key: "rename-field", type: "Input" })).toBeDefined();
  let release = () => {};
  relay.stall = new Promise<void>(ok => { release = ok; });
  await clock.advance(4000);
  await ui.input({ key: "rename-field", text: "studio-2", kind: "change" });
  const saved = ui.press({ key: "save" });
  await clock.settle();
  release();
  await saved;
  await clock.settle();
  expect(await ui.find({ type: "Text", text: "studio-2" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: "linuxbox" })).toBeDefined();
  relay.listFails = true;
  await clock.advance(8000);
  relay.machines.push({ machine: "newbox", terminals: 1, seen: clock.now() });
  await clock.advance(6000);
  expect(await ui.find({ type: "Text", text: "newbox" })).toBeDefined();
  relay.listFails = false;
  relay.answers = false;
  await clock.advance(4000);
  expect(await ui.find({ type: "Text", text: /host does not answer/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: "linuxbox" })).toBeUndefined();
  await ui.press({ key: "leave" });
  await ui.press({ key: "confirm-leave" });
  expect(await ui.find({ key: "host" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: "The relay did not confirm it and may still list this machine." })).toBeDefined();
  expect(relay.admin).toHaveLength(0);
  await ui.unmount();
});

test("a machine that has not joined finds a relay on Tailscale and joins from the code field", async ($, on) => {
  const { ui, relay } = await setup($, on, { joined: false });
  expect(relay.tools).toEqual([]);
  expect(await ui.find({ key: "host" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /Sessions are shared/ })).toBeDefined();
  await ui.press({ key: "join-form" });
  await ui.press({ key: "join" });
  expect(await ui.find({ type: "Text", text: /^Paste the whole line/ })).toBeDefined();
  await ui.press({ key: "find" });
  await ui.press({ key: "found-0" });
  expect(await ui.find({ type: "Text", text: /^Paste the whole line/ })).toBeUndefined();
  expect((await ui.find({ key: "address", type: "Input" }))?.props).toMatchObject({ value: "100.101.7.3:47621" });
  await ui.input({ key: "code", text: "K7MPQ-3XHTR", kind: "submit" });
  expect(relay.paths).toContain("/join");
  expect(await ui.find({ type: "Text", text: "laptop" })).toBeDefined();
  expect(relay.tools.sort()).toEqual(["message_contact", "search_for_contact", "shared_notes"]);
  await ui.unmount();
});

test("switching a session hides only that session, even when the relay is down", async ($, on) => {
  const { ui, relay, clock, hidden } = await setup($, on, { sessions: 4 });
  relay.answers = false;
  await clock.advance(4000);
  await ui.press({ key: "share:local-1" });
  expect([...hidden]).toEqual(["local-1"]);
  expect((await ui.find({ key: "share:local-1" }))?.text).toContain("[ ]");
  expect((await ui.find({ key: "share:local-0" }))?.text).toContain("[✓]");
  await ui.unmount();
});

test("a failed save shows which switch did not stick, including a temporary local opt-out", async ($, on) => {
  const { ui, relay, hidden } = await setup($, on, { sessions: 2 });
  relay.readOnly = true;
  await ui.press({ key: "share:local-0" });
  expect((await ui.find({ key: "share:local-0" }))?.text).toContain("[✓]");
  expect(await ui.find({ type: "Text", text: /Could not save/ })).toBeDefined();
  await ui.press({ key: "share:12345678-1234-4123-8123-123456789abc" });
  expect(await ui.find({ type: "Text", text: /until you close this terminal/ })).toBeDefined();
  expect(hidden.size).toBe(0);
  await ui.unmount();
});

test("New sessions changes the default, not the open sessions", async ($, on) => {
  const { ui, clock, hidden } = await setup($, on, { sessions: 4 });
  await ui.redraw(paneAt(48, 20).props);
  expect((await ui.find({ key: "share-new" }))?.text).toContain("start shared");
  await ui.press({ key: "share-new" });
  await clock.advance(4000);
  expect((await ui.find({ key: "share-new" }))?.text).toContain("[ ]");
  expect((await ui.find({ key: "share-new" }))?.text).toContain("start not shared");
  expect(hidden.size).toBe(0);
  expect(await ui.find({ type: "Text", text: "4 of 4 sessions" })).toBeDefined();
  await ui.unmount();
});

test("Show more expands the six session rows in place", async ($, on) => {
  const { ui } = await setup($, on, { sessions: 15 });
  expect((await ui.find({ key: "more" }))?.text).toBe("Show 9 more");
  const rows = async () => (await ui.findAll({ type: "Button" })).filter(b => b.key?.startsWith("share:"));
  expect(await rows()).toHaveLength(6);
  await ui.press({ key: "more" });
  expect(await rows()).toHaveLength(15);
  expect(await ui.find({ key: "more" })).toBeUndefined();
  await ui.unmount();
});

// Claude Code tells a plugin nothing of the others it loads.
const team = { name: "a-team-connector", register(on: On) {
  on("contacts.list", async (_, e, next) => ({ value: [...(await next(e)).value ?? [], { id: "team:lead", name: "The Lead" }] }));
} };
test("a session whose connector lists people has the tools with its first prompt, without a join", { plugins: [team] }, async ($, on) => {
  on("prompt.submit", (_, e) => ({ text: e.text, origin: e.origin }));
  const { ui, relay } = await setup($, on, { joined: false });
  expect(relay.tools).toEqual([]);
  await $.prompt.submit({ text: "hello", wait: false, origin: { kind: "composer" } });
  expect(relay.tools.sort()).toEqual(["message_contact", "search_for_contact", "shared_notes"]);
  await ui.unmount();
});

test("focus moves to a safe button when one gives way to another: Cancel after Remove or Leave, Copy after Add", async ($, on) => {
  const { ui, relay, clock } = await setup($, on, { host: true });
  await ui.press({ key: "remove-macbook" });
  await clock.advance(100);
  expect(relay.focus.at(-1)).toBe("cancel");
  await ui.press({ key: "cancel" });
  await clock.advance(100);
  expect(relay.focus.at(-1)).toBe("remove-macbook");
  await ui.press({ key: "leave" });
  await clock.advance(100);
  expect(relay.focus.at(-1)).toBe("cancel");
  await ui.press({ key: "cancel" });
  await ui.press({ key: "add" });
  await clock.advance(100);
  expect(relay.focus.at(-1)).toBe("copy");
  await ui.press({ key: "rename" });
  await clock.advance(100);
  expect(relay.focus.at(-1)).toBe("rename-field");
  expect(relay.admin).toHaveLength(1);
  await ui.unmount();
});

test("only the relay this machine joined gets Remove and Add; the name the relay knows it by wins", async ($, on) => {
  const { ui, relay, clock } = await setup($, on, { host: true, other: true });
  expect(await ui.find({ type: "Text", text: "3 sessions open" })).toBeDefined();
  expect(await ui.find({ key: "remove-macbook" })).toBeUndefined();
  expect(await ui.find({ key: "add" })).toBeUndefined();
  // A rename the relay made but whose answer never came back.
  relay.me = "studio-2";
  relay.machines[0]!.machine = "studio-2";
  await clock.advance(4000);
  expect(await ui.findAll({ type: "Text", text: "studio-2" })).toHaveLength(1);
  await ui.press({ key: "rename" });
  expect((await ui.find({ key: "rename-field", type: "Input" }))?.props).toMatchObject({ value: "studio-2" });
  await ui.unmount();
});
