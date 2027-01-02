import { expect, mock, test, type Engine } from "claude-code/testing";
import type { On } from "claude-code";
import { paneAt } from "./dock-rows";

const PIN = "S".repeat(43) + "=";
const LINE = "/shipgang join 100.101.7.3:47621 K7MPQ-3XHTR " + PIN;
const INVITE = "/shipgang join sg1.eyJ2IjoxfQ";
const MINUTES_10 = 600_000;
const HOUR = 3_600_000;
// sha256 of "machine-key", as the relay keeps it.
const KEY_HASH = "07e9236af2ff422fe354b6152f4f57b73f956d59d8fa22632d3965259c1e1034";

// writes: other files are written, as a terminal's own marks are.
// board: a board is open and chose this session, which then reports what it sees of the machines.
// asked: another session of this machine asked to join and waits.
type Options = { asked?: boolean; joined?: boolean; host?: boolean; other?: boolean; sessions?: number; file?: boolean; writes?: boolean; board?: boolean };
async function setup($: Engine, on: On, { asked = false, joined = true, host = false, other = false, sessions = 1, file = false, writes = false, board = false }: Options = {}) {
  const clock = mock.clock(on);
  // A real clock is never at 0, which the plugin reads as a terminal not yet active.
  await clock.advance(1);
  const now = clock.now();
  mock.store(on, joined ? { relay: { pin: PIN, ...file && { file: true } } }
    : asked ? { "machine-ask": { base: "https://100.101.7.3:47621", pin: PIN, address: "100.101.7.3:47621", since: now, asked: now, by: "another", code: "123 456" } } : {});
  // The membership the SDK's apps share, which the plugin writes through its helper.
  let membership: string | undefined = joined || asked ? JSON.stringify({ host: "100.101.7.3", port: 47621, pin: PIN, key: "machine-key", ...joined && { member: "studio" } }) : undefined;
  const isMembership = (path: string) => path.startsWith("/home/me/.shipgang/v1/relays/");
  const hosted: Record<string, { hash: string }> = other ? { someone: { hash: "0".repeat(64) } } : { studio: { hash: KEY_HASH } };
  const relay = {
    choice: "", answers: true, known: true, readOnly: false, me: "studio", hosted, paths: [] as string[], focus: [] as string[], admin: [] as string[][], copied: "", tools: [] as string[],
    invite: undefined as { kind: string; state: string; until: number; ask: boolean; joined: object[]; addresses: object[] } | undefined, invites: 0,
    waits: false, refuses: false, gone: false, reports: [] as Record<string, unknown>[], slot: undefined as object | undefined,
    stall: undefined as Promise<void> | undefined, asking: [] as object[], answered: [] as unknown[], listFails: false, joinFile: "", given: "", ssh: [] as string[][], toasts: [] as string[],
    machines: [
      { machine: "studio", terminals: 1, seen: now },
      { machine: "macbook", terminals: 0, seen: now - 2 * HOUR },
      { machine: "linuxbox", terminals: 3, seen: now },
    ],
  };
  on("env.get", (_, e) => ({ value: e.name === "HOME" ? "/home/me" : board && e.name === "CLAUDE_CODE_MESSAGING_SOCKET" ? "uds:/fixture.sock" : undefined }));
  on("mcp.call", { tool: "live_report" }, (_, e) => {
    const machines = (e.args as { machines?: Record<string, unknown> }).machines;
    if (machines) relay.reports.push(machines);
    return { value: { content: [], isError: false } };
  });
  on("classic.FileChanged", () => ({}));
  on("mcp.call", { tool: "live_take" }, () => {
    const text = JSON.stringify(relay.slot ? { request: relay.slot } : {});
    relay.slot = undefined;
    return { value: { content: [{ type: "text", text }], isError: false } };
  });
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
    if (e.path === "/home/me/.shipgang-machines/name") {
      if (relay.readOnly) throw new Error("read-only");
      relay.given = e.text;
      return { value: undefined };
    }
    if (!e.path.includes("/unshared/")) return writes ? { value: { isSet: true, version: 1 } } : next(e);
    if (relay.readOnly) throw new Error("read-only");
    hidden.add(e.path.split("/").at(-1)!);
    return { value: undefined };
  });
  on("fs.exists", (_, e) => ({ value: e.path.includes("/unshared/") && hidden.has(e.path.split("/").at(-1)!) }));
  on("fs.remove", (_, e, next) => {
    if (!isMembership(e.path)) return next(e);
    membership = undefined;
    return { value: undefined };
  });
  on("fs.read", (_, e) => {
    if (isMembership(e.path)) { if (membership) return { value: membership }; throw new Error("ENOENT"); }
    if (e.path.includes("/alive/")) return { value: JSON.stringify({ name: "web", title: e.path.split("/").at(-1)!.slice(0, -5), typed: 1 }) };
    if (e.path.endsWith("/.shipgang-machines/host")) return { value: relay.choice };
    if (board && e.path === "/home/me/.shipgang/v1/board.open") return { value: JSON.stringify({ session: "12345678-1234-4123-8123-123456789abc", until: now + HOUR }) };
    if (relay.given && e.path === "/home/me/.shipgang-machines/name") return { value: relay.given };
    if (relay.joinFile && e.path === "/home/me/.shipgang-machines/join") return { value: relay.joinFile };
    if (host && e.path === "/home/me/.shipgang-machines/relay.json") return { value: JSON.stringify({ port: 47621, pin: PIN, admin: "never shown", machines: relay.hosted }) };
    throw new Error("ENOENT");
  });
  const relayCall = async (config: string) => {
    const done = (exitCode: number, stdout = "") => ({ value: { exitCode, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } });
    if (!relay.answers || (host && relay.choice === "off")) return done(7);
    const pin = /^pinnedpubkey = "sha256\/\/(.*)"$/m.exec(config)?.[1];
    if (pin !== undefined && pin !== PIN) return done(90);
    const url = /^url = "https:\/\/[^/]+([^"]*)"/m.exec(config)![1]!;
    const raw = /^data-raw = "(.*)"$/m.exec(config)?.[1] ?? "{}";
    const body = JSON.parse(raw.replace(/\\(.)/g, "$1")) as { op?: string; name?: string; machine?: string };
    const path = url === "/v1" ? "/" + body.op : url;
    relay.paths.push(path);
    if (path === "/x-machines" && relay.stall) {
      const stall = relay.stall;
      relay.stall = undefined;
      await stall;
      return done(7);
    }
    const reply = (status: number, value?: unknown) => done(0, (value === undefined ? "" : JSON.stringify(value)) + "\n" + status);
    if (path === "/admin/hosting") return reply(200, { hosted: true, pin: PIN });
    if (path === "/admin/here") return reply(200, { code: "K7MPQ-3XHTR" });
    if (path === "/admin/asking") return reply(200, { asking: relay.asking, ...relay.invite && { invite: relay.invite } });
    const kind = (body as { kind?: string }).kind;
    if (path === "/admin/invite") {
      relay.invite = { kind: kind!, state: "open", until: clock.now() + MINUTES_10, ask: relay.invite?.ask ?? false, joined: [], addresses: [{ address: "100.101.7.3", route: "tailscale" }] };
      return reply(200, { join: INVITE + ++relay.invites, invite: relay.invite });
    }
    if (path === "/admin/invited") return relay.invite?.state === "open" ? reply(200, { join: INVITE + relay.invites, invite: relay.invite }) : reply(200, { say: "No invite is open." });
    if (path === "/admin/invite-end") { relay.invite!.state = "ended"; return reply(200, {}); }
    if (path === "/admin/ask") { relay.invite!.ask = (body as { on?: boolean }).on === true; return reply(200, {}); }
    if (path === "/admin/answer") { relay.answered.push(body); return reply(200, { machine: "mbp-office", joined: (body as { yes?: boolean }).yes }); }
    const refused = (reason: string, message: string) => reply(200, { error: { reason, message } });
    if (path === "/hello") return reply(200, { name: "ShipGang relay", pin: PIN, versions: [1], abilities: [] });
    if (!relay.known && path !== "/join") return refused("denied", relay.gone ? "This machine was removed from the relay." : "This machine has not joined, or was removed.");
    if (path === "/x-machines") return reply(200, { me: relay.me, machines: relay.machines });
    if (path === "/x-rename" && body.machine === "linuxbox") return refused("conflict", "linuxbox is taken.");
    if (path === "/x-rename") return reply(200, { machine: relay.me = body.machine! });
    if (path === "/join" && relay.refuses && (body as { knock?: boolean }).knock) return refused("denied", "This machine was removed from the relay.");
    if (path === "/join" && relay.waits) return reply(200, { pending: "ask-1", code: "123 456" });
    if (path === "/join") { relay.known = true; return reply(200, { member: relay.me = body.machine! }); }
    if (path === "/list") return reply(200, { contacts: [] });
    if (path === "/receive") return reply(200, { address: "a".repeat(20), messages: [] });
    return reply(200, {});
  };
  // A receive goes through spawn: answered at once, as a relay answers a terminal's first.
  on("process.spawn", async function* (_, e) {
    const r = (await relayCall(String(e.input ?? ""))).value;
    if (r.stdout) yield { stream: "stdout", text: r.stdout };
    return { value: { code: r.exitCode, signal: null } };
  });
  on("process.run", (_, e) => {
    if (e.argv[0] === "curl") return relayCall(e.init?.stdin ?? "");
    const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } });
    if (e.argv[0] === "node" && e.argv.at(-1) === "secret") {
      const { op, text } = JSON.parse(e.init?.stdin ?? "{}") as { op: string; text?: string };
      if (op === "join") return ok(JSON.stringify({ text: relay.joinFile }));
      if (op === "replace" || (op === "create" && !membership)) membership = text;
      return ok(JSON.stringify({ file: "/home/me/.shipgang/v1/relays/" + "0".repeat(32) + ".json", text: membership }));
    }
    if (e.argv[0] === "node" && e.argv[1]?.endsWith("/dist/relay.mjs")) {
      relay.admin.push([...e.argv]);
      return ok(e.argv[2] === "code" ? "Join code: K7MPQ-3XHTR (one use, 10 min)\nOn another machine, in Claude Code: " + LINE : "Removed.");
    }
    if (e.argv[0] === "node" && e.argv.at(-1) === "machine-name") return ok("laptop\n");
    if (e.argv[0] === "ssh") {
      relay.ssh.push([...e.argv]);
      return ok(e.argv.at(-2) === "studio" ? "shipgang wrote 100.101.7.3:47621\nshipgang installed\n" : "");
    }
    if (e.argv[1] === "status") return ok(JSON.stringify({ BackendState: "Running", Self: { UserID: 7 }, User: { 7: { LoginName: "owner@example.com" }, 8: { LoginName: "other@example.com" } }, Peer: {
      a: { DNSName: "studio.tail.ts.net.", TailscaleIPs: ["100.101.7.3"], Online: true, UserID: 7 },
      b: { DNSName: "guestbox.tail.ts.net.", TailscaleIPs: ["100.101.7.4"], Online: true, UserID: 8 },
      c: { DNSName: "ci.tail.ts.net.", TailscaleIPs: ["100.101.7.5"], Online: true, UserID: 7, Tags: ["tag:ci"] },
    } }));
    throw new Error("unexpected " + e.argv.join(" "));
  });
  on("ui.toast", (_, e) => { relay.toasts.push(e.text); return { value: undefined }; });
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

test("Host here shows the invite, and says which machine it let in; Stop keeps its membership for next time", async ($, on) => {
  const { ui, relay, clock } = await setup($, on, { host: true, joined: false, writes: true });
  relay.machines = [{ machine: "laptop", terminals: 1, seen: clock.now() }];
  await ui.press({ key: "host" });
  expect(relay.choice).toBe("on");
  expect(await ui.find({ key: "leave" })).toBeUndefined();
  expect(await ui.find({ key: "add" })).toBeUndefined();
  await ui.press({ key: "copy" });
  expect(relay.copied).toBe(INVITE + 1);
  relay.machines.push({ machine: "studio", terminals: 1, seen: clock.now() });
  relay.invite!.state = "used";
  relay.invite!.joined = [{ machine: "studio", at: clock.now() }];
  await clock.advance(4000);
  expect(await ui.find({ key: "copy" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: "Used: studio joined with it." })).toBeDefined();
  await ui.press({ key: "done" });
  await ui.press({ key: "add" });
  await ui.press({ key: "copy" });
  expect(relay.copied).toBe(INVITE + 2);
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
  expect(relay.paths).not.toContain("/leave");
  expect(await ui.find({ key: "host" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /previous machines reconnect/ })).toBeDefined();
  await ui.unmount();
});

test("Add a machine takes ssh names: each goes to ssh with nothing of the key, and each gets its line", async ($, on) => {
  const { ui, relay } = await setup($, on, { host: true });
  relay.joinFile = "100.101.7.3:47621 " + "k".repeat(43) + " " + PIN;
  await ui.press({ key: "add" });
  await ui.input({ key: "ssh-field", text: "studio, me@nas", kind: "submit" });
  expect(relay.ssh.map(a => a.slice(-3)).sort()).toEqual([["--", "me@nas", "sh -s"], ["--", "studio", "sh -s"]]);
  expect(relay.ssh.some(a => a.join(" ").includes("k".repeat(43)))).toBe(false);
  expect(await ui.find({ type: "Text", text: /^studio: wrote ~\/\.shipgang-machines\/join there .* for the relay at 100\.101\.7\.3:47621\. Installed ShipGang there.*\nme@nas: sh did not answer on me@nas/s })).toBeDefined();
  await ui.unmount();
});

test("/shipgang add and join <ssh name> run ssh only when typed in the terminal, and their reply is not for the model", async ($, on) => {
  const { ui, relay } = await setup($, on, { host: true, joined: false });
  relay.joinFile = "100.101.7.3:47621 " + "k".repeat(43) + " " + PIN;
  const run = (args: string, kind: "composer" | "sdk" = "composer") =>
    $.command.run({ command: "shipgang", args, origin: { kind } as never, presentation: { columns: 150, isFullscreen: true } });
  expect(await run("add studio", "sdk")).toEqual({ text: "Type /shipgang add in your Claude Code terminal.", isTextDisplayOnly: true });
  expect(await run("join studio", "sdk")).toEqual({ text: "Type /shipgang join in your Claude Code terminal.", isTextDisplayOnly: true });
  expect(relay.ssh).toHaveLength(0);
  const added = await run("add studio");
  expect(added.text).toMatch(/^studio: wrote ~\/\.shipgang-machines\/join there .* for the relay at 100\.101\.7\.3:47621\. Installed ShipGang there/);
  expect(added.isTextDisplayOnly).toBe(true);
  expect(relay.ssh.map(a => a.at(-2))).toEqual(["studio"]);
  const joined = await run("join studio");
  expect(joined.text).toMatch(/^Not joined: /);
  expect(joined.isTextDisplayOnly).toBe(true);
  expect(relay.ssh.map(a => a.at(-2))).toEqual(["studio", "studio"]);
  await ui.unmount();
});

test("a host nobody joined and with no invite, as after another session took its relay over, still adds a machine", async ($, on) => {
  const { ui, relay, clock } = await setup($, on, { host: true });
  relay.choice = "on";
  relay.machines = [];
  await clock.advance(4000);
  await ui.press({ key: "add" });
  expect(await ui.find({ type: "Text", text: INVITE + 1 })).toBeDefined();
  await ui.unmount();
});

test("another board replaces the open invite: only its new line can be shown and copied", async ($, on) => {
  const { ui, relay, clock } = await setup($, on, { host: true });
  await ui.press({ key: "add" });
  await ui.press({ key: "copy" });
  expect(relay.copied).toBe(INVITE + 1);
  relay.invites++;
  relay.invite = { ...relay.invite!, until: relay.invite!.until + 1000 };
  await clock.advance(4000);
  expect(await ui.find({ type: "Text", text: INVITE + 1 })).toBeUndefined();
  expect(await ui.find({ key: "copy" })).toBeUndefined();
  await ui.press({ key: "show" });
  expect(relay.paths).toContain("/admin/invited");
  expect(await ui.find({ type: "Text", text: INVITE + 2 })).toBeDefined();
  await ui.press({ key: "copy" });
  expect(relay.copied).toBe(INVITE + 2);
  await ui.unmount();
});

test("the relay machine adds a machine with the board's invite card and removes one after asking once", async ($, on) => {
  const { ui, relay, opened, clock } = await setup($, on, { host: true });
  expect(opened.text).toBe("Machines opened.");
  expect(await ui.find({ type: "Text", text: "3 sessions open" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: "offline · 2h ago" })).toBeDefined();
  expect(await ui.find({ key: "remove-studio" })).toBeUndefined();
  await ui.press({ key: "add" });
  expect(relay.paths).toContain("/admin/invite");
  expect(await ui.find({ type: "Text", text: INVITE + 1 })).toBeDefined();
  for (const words of ["Works once, 10 minutes left.", "All machines here can message each other's shared sessions."]) {
    expect(await ui.find({ type: "Text", text: words })).toBeDefined();
  }
  expect((await ui.find({ key: "ask" }))?.text).toMatch(/^\[ \]\s+Ask me before a machine joins$/);
  await ui.press({ key: "ask" });
  expect(relay.invite!.ask).toBe(true);
  expect((await ui.find({ key: "ask" }))?.text).toContain("[✓]");
  expect(await ui.find({ type: "Text", text: /nothing is shared until you press Accept/ })).toBeDefined();
  await ui.press({ key: "several" });
  expect(relay.invite!.kind).toBe("several");
  expect(await ui.find({ type: "Text", text: INVITE + 2 })).toBeDefined();
  await ui.press({ key: "copy" });
  expect(relay.copied).toBe(INVITE + 2);
  await ui.press({ key: "end" });
  expect(await ui.find({ type: "Text", text: "Ended. Machines already in stay in." })).toBeDefined();
  expect(await ui.find({ key: "copy" })).toBeUndefined();
  await ui.press({ key: "new" });
  expect(await ui.find({ type: "Text", text: INVITE + 3 })).toBeDefined();
  // Ten minutes of polls take the test past its time on a slow machine.
  Object.assign(relay.invite!, { state: "expired", until: clock.now() });
  await clock.advance(4000);
  expect(await ui.find({ type: "Text", text: "This invite ran out. Machines already in stay in." })).toBeDefined();
  await ui.press({ key: "done" });
  expect(await ui.find({ type: "Text", text: /^\/shipgang join sg1/ })).toBeUndefined();
  await ui.press({ key: "remove-macbook" });
  expect(await ui.find({ type: "Text", text: "Remove macbook? Its key stops working." })).toBeDefined();
  expect(relay.admin).toHaveLength(0);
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

test("a machine joined by the file leaves at one press and hears that /shipgang join brings it back", async ($, on) => {
  const { ui, relay } = await setup($, on, { file: true });
  expect(await ui.find({ key: "copy-run" })).toBeUndefined();
  await ui.press({ key: "leave" });
  expect(await ui.find({ key: "confirm-leave" })).toBeUndefined();
  expect(relay.paths).toContain("/leave");
  expect(relay.toasts).toEqual(["Left the relay · /shipgang join brings this machine back"]);
  expect(await ui.find({ key: "host" })).toBeDefined();
  await ui.unmount();
});

test("a machine that hosts shows the command that runs the relay without Claude, and copies it", async ($, on) => {
  const { ui, relay } = await setup($, on, { host: true, joined: false });
  await ui.press({ key: "host" });
  const said = await ui.find({ type: "Text", text: /^Without Claude: / });
  const run = /^Without Claude: Stop hosting, then run (node \S+\/dist\/relay\.mjs)$/.exec(said?.text ?? "")?.[1];
  expect(run).toBeDefined();
  await ui.press({ key: "copy-run" });
  expect(relay.copied).toBe(run);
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

test("the join field takes an invite: in at once, or waiting with the code both screens show", async ($, on) => {
  const word = "sg1." + btoa(JSON.stringify({ v: 1, h: "studio", a: ["100.101.7.3"], p: 47621, c: "ABCDEFGHJK", k: PIN })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const { ui, relay } = await setup($, on, { joined: false });
  relay.waits = true;
  await ui.press({ key: "join-form" });
  await ui.input({ key: "address", text: "/shipgang join " + word, kind: "submit" });
  expect(await ui.find({ type: "Text", text: "Waiting for the person at 100.101.7.3:47621 to accept this machine. Both screens show 123 456." })).toBeDefined();
  expect(await ui.find({ key: "address" })).toBeUndefined();
  await ui.press({ key: "withdraw" });
  expect(relay.paths.at(-1)).toBe("/leave");
  expect(await ui.find({ key: "withdraw" })).toBeUndefined();
  relay.waits = false;
  await ui.press({ key: "join-form" });
  await ui.input({ key: "address", text: "/shipgang join " + word, kind: "submit" });
  expect(relay.paths.filter(p => p === "/join")).toHaveLength(2);
  expect(await ui.find({ type: "Text", text: "laptop" })).toBeDefined();
  await ui.unmount();
});

test("a name written into its file by hand shows clean on this machine's board", async ($, on) => {
  const { ui, relay, clock } = await setup($, on, { joined: false, board: true });
  relay.given = "\u202EMáy <b>\u0007 1\n";
  await clock.advance(6000);
  expect(relay.reports.at(-1)?.name).toBe("may-b-1");
  await ui.unmount();
});

test("what another session of this machine asked shows on the board and here, and is taken back here", async ($, on) => {
  const { ui, relay, clock } = await setup($, on, { asked: true, joined: false, board: true });
  await clock.advance(6000);
  expect(relay.reports.at(-1)?.here).toMatchObject({ state: "asking", code: "123 456" });
  await ui.press({ key: "withdraw" });
  expect(relay.paths.at(-1)).toBe("/leave");
  await clock.advance(6000);
  expect(relay.reports.at(-1)?.here).toBeUndefined();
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

test("Share new sessions automatically changes the default, not the open sessions", async ($, on) => {
  const { ui, clock, hidden } = await setup($, on, { sessions: 4 });
  await ui.redraw(paneAt(48, 20).props);
  expect((await ui.find({ key: "share-new" }))?.text).toMatch(/\[✓\]\s+Share new sessions automatically/);
  expect(await ui.find({ type: "Text", text: /The ones above keep their own setting\./ })).toBeDefined();
  await ui.press({ key: "share-new" });
  await clock.advance(4000);
  expect((await ui.find({ key: "share-new" }))?.text).toContain("[ ]");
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
  expect(relay.admin).toHaveLength(0);
  await ui.unmount();
});

test("only the relay this machine joined gets Remove and Add; the name the relay knows it by wins", async ($, on) => {
  const { ui, relay, clock } = await setup($, on, { host: true, other: true });
  expect(await ui.find({ type: "Text", text: "3 sessions open" })).toBeDefined();
  expect(await ui.find({ key: "remove-macbook" })).toBeUndefined();
  expect(await ui.find({ key: "add" })).toBeUndefined();
  relay.me = "studio-2";
  relay.machines[0]!.machine = "studio-2";
  await clock.advance(4000);
  expect(await ui.findAll({ type: "Text", text: "studio-2" })).toHaveLength(1);
  await ui.press({ key: "rename" });
  expect((await ui.find({ key: "rename-field", type: "Input" }))?.props).toMatchObject({ value: "studio-2" });
  await ui.unmount();
});

test("a host with nobody else in says alone, as the board does; with a machine in, connected", async ($, on) => {
  const { ui, relay, clock } = await setup($, on, { host: true });
  relay.choice = "on";
  await clock.advance(4000);
  expect(await ui.find({ type: "Text", text: "● connected" })).toBeDefined();
  const others = relay.machines.splice(1);
  await clock.advance(4000);
  expect(await ui.find({ type: "Text", text: "alone" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: "● connected" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: "No other machine has joined yet." })).toBeDefined();
  relay.machines.push(...others);
  await clock.advance(4000);
  expect(await ui.find({ type: "Text", text: "● connected" })).toBeDefined();
  await ui.unmount();
});

test("a machine asking to join shows where it came from, and Refuse answers the relay with no", async ($, on) => {
  const { ui, relay, clock } = await setup($, on, { host: true });
  const id = "00000000-0000-4000-8000-000000000009";
  relay.asking = [{ id, machine: "mbp-office", from: "100.101.7.3", at: clock.now(), code: "123 456" }];
  await clock.advance(4000);
  expect(await ui.find({ type: "Text", text: "mbp-office asks to join · from 100.101.7.3 (Tailscale: studio, owner@example.com) · 123 456" })).toBeDefined();
  relay.asking = [];
  await ui.press({ key: "refuse:" + id });
  expect(relay.answered).toEqual([{ id, yes: false }]);
  expect(await ui.find({ key: "refuse:" + id })).toBeUndefined();
  await ui.unmount();
});

test("a relay of another Tailscale owner is shown with its owner and is joined by its line, not by one press", async ($, on) => {
  const { ui } = await setup($, on, { joined: false });
  await ui.press({ key: "join-form" });
  await ui.press({ key: "find" });
  expect(await ui.find({ key: "found-0", type: "Button" })).toBeDefined();
  expect(await ui.find({ type: "Text", text: "guestbox  100.101.7.4:47621 · other@example.com's: paste the line its machine shows" })).toBeDefined();
  expect(await ui.find({ key: "found-1", type: "Button" })).toBeUndefined();
  expect(await ui.find({ key: "found-2", type: "Button" })).toBeUndefined();
  await ui.unmount();
});

const lead = { name: "a-lead-connector", register(on: On) {
  on("contacts.list", async (_, e, next) => ({ value: [...(await next(e)).value ?? [], { id: "team:lead", name: "The Lead" }] }));
  on("contacts.send", async (_, e, next) => e.to === "team:lead" ? { value: { status: "sent" } } : next(e));
} };
test("the board hears of a contact only once this session asks it, by its address, and the talk row names that address", { plugins: [lead] }, async ($, on) => {
  const reports: Record<string, unknown>[] = [];
  on("mcp.call", { tool: "live_report" }, (_, e) => { reports.push(e.args as Record<string, unknown>); return { value: { content: [], isError: false } }; });
  on("prompt.submit", (_, e) => ({ text: e.text, origin: e.origin }));
  on("classic.SessionStart", () => ({}));
  on("session.redact", (_, e) => ({ value: e.text }));
  const { ui, clock } = await setup($, on, { joined: false, writes: true });
  await $.classic.SessionStart({ source: "startup", cwd: "/work/shop" });
  await $.prompt.submit({ text: "hello", wait: false, origin: { kind: "composer" } });
  await clock.advance(0);
  expect(reports.some(r => r.contacts)).toBe(false);
  const sent = await $.tool.call({ tool: "mcp__shipgang__message_contact", to: "The Lead", text: "ready?" });
  expect(JSON.stringify(sent)).toContain("Sent (id");
  await clock.advance(0);
  expect(reports.flatMap(r => (r.contacts ?? []) as { id: string; name: string }[]).map(c => [c.id, c.name])).toEqual([["team:lead", "The Lead"]]);
  expect(reports.flatMap(r => (r.talk ?? []) as { to: string; contact?: true; delivered?: boolean }[])).toMatchObject([{ to: "team:lead", contact: true, delivered: true }]);
  await ui.unmount();
});

const lastLook = (reports: Record<string, unknown>[]) => reports.at(-1) as { name?: string; here?: { state: string; code?: string }; note?: object; hosts?: boolean; found?: object[]; shares?: object } | undefined;

test("removed, this machine is alone again and names who did it; a pasted invite its host refuses leaves it alone with that no", async ($, on) => {
  const word = "sg1." + btoa(JSON.stringify({ v: 1, h: "studio", a: ["100.101.7.3"], p: 47621, c: "ABCDEFGHJK", k: PIN })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const { ui, relay, clock } = await setup($, on, { board: true });
  await clock.advance(5000);
  expect(lastLook(relay.reports)?.here?.state).toBe("connected");
  relay.known = false;
  await clock.advance(5000);
  expect(lastLook(relay.reports)?.here?.state).toBe("removed");
  relay.gone = true;
  await clock.advance(5000);
  expect(lastLook(relay.reports)).toMatchObject({ name: "laptop", note: { what: "removed", relay: "100.101.7.3:47621" } });
  expect(lastLook(relay.reports)?.here).toBeUndefined();
  relay.waits = true;
  await ui.press({ key: "join-form" });
  await ui.input({ key: "address", text: "/shipgang join " + word, kind: "submit" });
  await clock.advance(5000);
  expect(lastLook(relay.reports)).toMatchObject({ here: { state: "asking", code: "123 456" } });
  expect(lastLook(relay.reports)?.note).toBeUndefined();
  relay.refuses = true;
  await clock.advance(5000);
  await clock.advance(5000);
  expect(lastLook(relay.reports)).toMatchObject({ note: { what: "refused", relay: "100.101.7.3:47621", host: "studio" } });
  expect(relay.toasts.at(-1)).toBe("studio said no. · /shipgang");
  expect(lastLook(relay.reports)?.here).toBeUndefined();
  await ui.unmount();
});

test("a minute after its last other machine went, with no invite open, a host stops hosting and leaves its own relay; one nobody joined yet keeps on", async ($, on) => {
  const { ui, relay, clock } = await setup($, on, { host: true, board: true });
  relay.choice = "on";
  relay.machines = [{ machine: "studio", terminals: 1, seen: clock.now() }];
  await clock.advance(65_000);
  expect(relay.choice).toBe("on");
  expect(lastLook(relay.reports)?.hosts).toBe(true);
  // With nobody in it is alone, so it looks for others as one alone does.
  expect(lastLook(relay.reports)?.found).toMatchObject([{ name: "studio" }, { name: "guestbox" }, { name: "ci" }]);
  relay.machines.push({ machine: "macbook", terminals: 1, seen: clock.now() });
  await clock.advance(5000);
  relay.machines.pop();
  await clock.advance(50_000);
  // A refused or removed machine still has to hear it from this relay.
  expect(relay.choice).toBe("on");
  await clock.advance(15_000);
  expect(relay.choice).toBe("off");
  expect(relay.paths).toContain("/leave");
  expect(lastLook(relay.reports)?.here).toBeUndefined();
  expect(lastLook(relay.reports)?.hosts).toBeUndefined();
  await ui.unmount();
});

test("the board shares a session, changes what new sessions start with, and renames this machine, which keeps the name alone and joins with it", async ($, on) => {
  const { ui, relay, clock, hidden } = await setup($, on, { board: true, sessions: 2 });
  const ask = async (act: object) => {
    relay.slot = { v: 1, id: crypto.randomUUID(), at: clock.now(), ...act };
    await $.classic.FileChanged({ file_path: "/home/me/.shipgang/v1/live/76c8b7cf-c824-9a61-8dd3-28434a5ca6e9.req", event: "change" });
    for (let i = 0; i < 10; i++) await clock.advance(0);
  };
  await clock.advance(5000);
  expect(lastLook(relay.reports)?.shares).toMatchObject({ fresh: true, rows: expect.arrayContaining([{ id: "local-0", name: "local-0", on: true }]) });
  await ask({ act: "machine-share", session: "local-0", share: false });
  expect([...hidden]).toEqual(["local-0"]);
  await ask({ act: "machine-share", session: "new", share: false });
  await ask({ act: "machine-rename", text: "studio-2" });
  expect(relay.me).toBe("studio-2");
  await clock.advance(5000);
  expect(lastLook(relay.reports)).toMatchObject({ name: "studio-2", shares: { fresh: false, rows: expect.arrayContaining([{ id: "local-0", name: "local-0", on: false }]) } });
  Object.assign(relay, { known: false, gone: true });
  await clock.advance(5000);
  expect(lastLook(relay.reports)?.here).toBeUndefined();
  expect(lastLook(relay.reports)?.name).toBe("studio-2");
  expect(lastLook(relay.reports)?.shares).toMatchObject({ fresh: false });
  await ask({ act: "machine-rename", text: "My Mini!" });
  expect(lastLook(relay.reports)?.name).toBe("my-mini");
  relay.readOnly = true;
  await ask({ act: "machine-rename", text: "other" });
  expect(lastLook(relay.reports)?.name).toBe("my-mini");
  relay.readOnly = false;
  await ask({ act: "machine-paste", text: LINE });
  expect(relay.me).toBe("my-mini");
  await ui.unmount();
});
