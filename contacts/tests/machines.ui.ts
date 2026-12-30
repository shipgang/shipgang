import { expect, mock, test, type Engine } from "claude-code/testing";
import type { On } from "claude-code";


const ID = "shipgang-contacts";
const paneAt = (bodyColumns: number) => ({
  plugin: ID, component: "Pane", requestId: ID, surface: "terminal",
  props: { title: "Machines", isFocused: true, bodyColumns, placement: "dock", scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const);
const BASE = "https://100.101.7.3:47621";
const PIN = "S".repeat(43) + "=";
const LINE = "/contacts join 100.101.7.3:47621 K7MPQ-3XHTR " + PIN;
const HOUR = 3_600_000;
// sha256 of "machine-key", as the relay keeps it.
const KEY_HASH = "07e9236af2ff422fe354b6152f4f57b73f956d59d8fa22632d3965259c1e1034";

type Options = { joined?: boolean; host?: boolean; other?: boolean };
async function setup($: Engine, on: On, { joined = true, host = false, other = false }: Options = {}) {
  const clock = mock.clock(on);
  const now = clock.now();
  mock.store(on, joined ? { relay: { base: BASE, key: "machine-key", machine: "studio", pin: PIN } } : {});
  const hosted: Record<string, { hash: string }> = other ? { someone: { hash: "0".repeat(64) } } : { studio: { hash: KEY_HASH } };
  const relay = {
    answers: true, known: true, me: "studio", hosted, paths: [] as string[], focus: [] as string[], admin: [] as string[][], copied: "",
    machines: [
      { machine: "studio", terminals: 1, seen: now },
      { machine: "macbook", terminals: 0, seen: now - 2 * HOUR },
      { machine: "linuxbox", terminals: 3, seen: now },
    ],
  };
  on("env.get", (_, e) => ({ value: e.name === "HOME" ? "/home/me" : undefined }));
  on("fs.read", (_, e) => {
    if (host && e.path === "/home/me/.shipgang-contacts/relay.json") return { value: JSON.stringify({ port: 47621, admin: "never shown", machines: relay.hosted }) };
    throw new Error("ENOENT");
  });
  // The relay, as curl reaches it: the call is in the config on stdin.
  const relayCall = (config: string) => {
    const done = (exitCode: number, stdout = "") => ({ value: { exitCode, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } });
    if (!relay.answers) return done(7);
    const pin = /^pinnedpubkey = "sha256\/\/(.*)"$/m.exec(config)?.[1];
    if (pin !== undefined && pin !== PIN) return done(90);
    const path = /^url = "https:\/\/[^/]+([^"]*)"/m.exec(config)![1]!;
    const raw = /^data-raw = "(.*)"$/m.exec(config)?.[1] ?? "{}";
    const body = JSON.parse(raw.replace(/\\(.)/g, "$1")) as { name?: string; machine?: string };
    relay.paths.push(path);
    const reply = (status: number, value?: unknown) => done(0, (value === undefined ? "" : JSON.stringify(value)) + "\n" + status);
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
    if (e.argv[0] === "node") {
      relay.admin.push([...e.argv]);
      return ok(e.argv[2] === "code" ? "Join code: K7MPQ-3XHTR (one use, 10 min)\nOn another machine, in Claude Code: " + LINE : "Removed.");
    }
    if (e.argv[0] === "hostname") return ok("laptop\n");
    if (e.argv[1] === "status") return ok(JSON.stringify({ BackendState: "Running", Peer: { a: { DNSName: "studio.tail.ts.net.", TailscaleIPs: ["100.101.7.3"], Online: true } } }));
    throw new Error("unexpected " + e.argv.join(" "));
  });
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [{ id: ID, title: "Machines", isFocused: true, isShown: true, isPlaced: true }] }));
  on("ui.focus", { plugin: "*" }, (_, e) => { relay.focus.push(e.element ?? ""); return {}; });
  on("ui.copy", (_, e) => { relay.copied = e.text; return { value: { isCopied: true } }; });
  on("command.register", () => ({ value: { command: "contacts" } }));
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("session.id", () => ({ value: "12345678-1234-4123-8123-123456789abc" }));
  await $.session.start({ isInteractive: true, surface: "terminal", cwd: "/" });
  const opened = await $.command.run({ command: "contacts", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  const ui = await $.ui.mount(paneAt(80));
  await clock.settle();
  return { ui, relay, clock, opened };
}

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
  await ui.input({ key: "rename-field", text: "studio-2", kind: "change" });
  await ui.press({ key: "save" });
  expect(await ui.find({ type: "Text", text: "studio-2" })).toBeDefined();
  relay.answers = false;
  await clock.advance(4000);
  expect(await ui.find({ type: "Text", text: "does not answer" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: "linuxbox" })).toBeUndefined();
  await ui.press({ key: "leave" });
  await ui.press({ key: "confirm-leave" });
  expect(await ui.find({ type: "Text", text: "Join a relay" })).toBeDefined();
  expect(relay.admin).toHaveLength(0);
  await ui.unmount();
});

test("a machine that has not joined finds a relay on Tailscale and joins from the code field", async ($, on) => {
  const { ui, relay } = await setup($, on, { joined: false });
  expect(await ui.find({ type: "Text", text: /relay\/relay\.mjs$/ })).toBeDefined();
  await ui.press({ key: "join" });
  expect(await ui.find({ type: "Text", text: /^Paste the line the relay shows/ })).toBeDefined();
  await ui.press({ key: "find" });
  await ui.press({ key: "found-0" });
  expect(await ui.find({ type: "Text", text: /^Paste the line the relay shows/ })).toBeUndefined();
  expect((await ui.find({ key: "address", type: "Input" }))?.props).toMatchObject({ value: "100.101.7.3:47621" });
  await ui.input({ key: "code", text: "K7MPQ-3XHTR", kind: "submit" });
  expect(relay.paths).toContain("/join");
  expect(await ui.find({ type: "Text", text: "laptop" })).toBeDefined();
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
  expect(await ui.find({ type: "Text", text: "studio-2" })).toBeDefined();
  expect(await ui.findAll({ type: "Text", text: "studio-2" })).toHaveLength(1);
  await ui.press({ key: "rename" });
  expect((await ui.find({ key: "rename-field", type: "Input" }))?.props).toMatchObject({ value: "studio-2" });
  await ui.unmount();
});
