import { expect, mock, test, type Engine, type Mounted } from "claude-code/testing";
import type { On, RenderNode } from "claude-code";
import { dockRows, paneAt } from "./dock-rows";
import { installChecked } from "./installed";

const pane = paneAt(46, 17);
const small = { ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } } as const;
const split = { ...pane.props, bodyColumns: 36, scroll: { offset: 0, bodyRows: 12 } } as const;
const start = { isInteractive: true, surface: "terminal", cwd: "/" } as const;
const rows = ["agy", "codex", "grok", "muse", "opencode", "claude"].map((cli, index) => ({
  cli, name: cli === "agy" ? "Antigravity" : cli, activation: "Start a new chat.", path: "/demo/" + cli + "/RULES.md",
  state: ["off", "on", "blocked", "unsupported", "off", "on"][index],
  reason: index === 2 ? "Managed elsewhere" : index === 3 ? "No global file" : undefined,
}));
const token = "private-preview-token";
const added = "\n# Join\r\nUse the local helper.\n";
const removed = "Reply only.\n";
const error = { op: "error", message: "raw error: private data" };
type Request = { op: string; cli?: string; action?: string; token?: string };

async function setup($: Engine, on: On, interactive = true, sessions: object[] = []) {
  const clock = mock.clock(on);
  mock.store(on, installChecked);
  const state = {
    asks: [] as string[], scans: 0, requests: [] as Request[], wrongProcess: false, truncated: false,
    reply: (input: Request): unknown => {
      const { op, cli, action } = input;
      if (op === "list") return { op, rows };
      const row = rows.find(r => r.cli === cli)!;
      if (op === "preview") return {
        op, cli, action, token, path: row.path, activation: row.activation, creates: cli === "agy",
        added: action === "enable" ? added : "", removed: action === "disable" ? removed : "", contents: "private data",
      };
      return { op: "applied", row: { ...row, state: action === "enable" ? "on" : "off" }, backup: "/demo/old.md" };
    },
  };
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("prompt.submit", (_, e) => { state.asks.push(e.text); return { text: e.text, origin: e.origin }; });
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [] }));
  on("ui.toast", () => ({ value: undefined }));
  on("tool.call", { tool: "ListAgents" }, () => ({ result: { listing: "", sections: [] } }));
  on("mcp.call", () => ({ value: { content: [], structuredContent: { panelProtocol: "intent-v1", sessions: [] }, isError: false } }));
  on("process.run", async (_, e) => {
    const output = (data: unknown, truncated = false) => ({ value: {
      stdout: JSON.stringify(data), stderr: "private data", exitCode: 0, isStdoutTruncated: truncated, isStderrTruncated: false,
    } });
    if (e.argv[2] === "running") { state.scans++; return output({ sessions, unavailable: [] }); }
    if (e.argv[2] === "local-epoch") return output("00000000-0000-4000-8000-000000000001");
    if (e.argv.length !== 3 || e.argv[0] !== "node" || e.argv[1] !== e.init?.cwd + "/dist/channel.mjs"
      || e.argv[2] !== "auto-connect" || !e.init?.timeoutMs) state.wrongProcess = true;
    const input = JSON.parse(String(e.init?.stdin));
    state.requests.push(input);
    return output(await state.reply(input), state.truncated);
  });
  await $.session.start({ ...start, isInteractive: interactive });
  await $.command.run({ command: "shipgang", args: "peers", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  const ui = await $.ui.mount(pane);
  const press = (key: string) => ui.press({ key });
  const opened = state.requests.splice(0);
  return { ui, press, state, clock, opened };
}

type UI = Mounted<"terminal", "Pane">;
const text = async (ui: UI) => (await ui.findAll({ type: "Text" })).map(x => x.text).join(" ");

async function review(ui: UI, height = 17) {
  const pages = [];
  for (let i = 0; i < 50; i++) {
    expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(height);
    pages.push(await text(ui));
    if (!await ui.find({ key: "auto-next" }) && await ui.find({ key: "auto-confirm" })) return pages.join(" ");
    await ui.press({ key: "auto-next" });
  }
  throw new Error("Review did not finish");
}

test("Peers reads rule states only; previews on demand; only the reviewed CLI and token reach apply", async ($, on) => {
  let nav: unknown;
  on("state.set", { key: "nav" }, (_, e, next) => { nav = e.value; return next(e); });
  const { ui, press, state, clock, opened } = await setup($, on);
  await ui.redraw(split);
  expect(opened).toEqual([{ op: "list" }]);
  expect((await ui.find({ key: "peer-settings" }))?.text).toContain("Auto-connect rules");
  await press("peer-settings");
  expect((await ui.find({ key: "auto:agy" }))?.text).toMatch(/Antigravity +Off +Enable/);
  expect((await ui.find({ key: "auto:codex" }))?.text).toMatch(/codex +On +Next/);
  await press("auto:agy");
  const shown = (await review(ui, 12)).replace(/ +/g, " ");
  for (const part of ["Create global file", rows[0]!.path, rows[0]!.activation, "Model guidance only", "sender", "authentication", "tool grants", "OS consent", "paid turns",
    ...added.split(/(?<=\n)/).map(line => "+ " + JSON.stringify(line))]) expect(shown).toContain(part);
  expect(shown).not.toContain(token);
  expect(shown).not.toContain("private data");
  await press("auto-confirm");
  await clock.advance(500);
  const button = await ui.find({ key: "auto-confirm" });
  expect(button?.props.autoFocus).toBeUndefined();
  expect(button?.props.hotkey).toBeUndefined();
  await ui.redraw();
  expect(state.requests).toEqual([{ op: "list" }, { op: "preview", cli: "agy", action: "enable" }]);
  await Promise.all([press("auto-confirm"), press("auto-confirm")]);
  expect(state.requests.slice(2)).toEqual([{ op: "apply", cli: "agy", action: "enable", token }]);
  expect(state.wrongProcess).toBe(false);
  const next = await text(ui);
  expect(next).toContain("Rule on ≠ connected");
  expect(next).toContain("Select a session, review and Send.");
  expect(next).toContain("Wait for Connected to chat.");
  expect(next).not.toContain(rows[0]!.path);
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(12);
  expect((await ui.find({ key: "auto-find" }))?.text).toContain("Find agy sessions");
  expect((await ui.find({ key: "auto-ask" }))?.text).toContain("Ask Claude (paid turn)");
  expect(await ui.find({ key: "auto-confirm" })).toBeUndefined();
  const scans = state.scans;
  await press("auto-find");
  expect(nav).toMatchObject({ value: { page: "peers", setupCli: "agy" } });
  expect(state.scans).toBe(scans + 1);
  expect(state.asks).toHaveLength(0);
  await ui.unmount();
});

const agyId = "12345678-1234-4123-8123-123456789abc";
const codexId = "12345678-1234-4123-8123-123456789abd";
test("Find terminal: a CLI with its rule off offers Auto-connect beside the invitation and opens that CLI's review", async ($, on) => {
  const { ui, press, state, clock } = await setup($, on, true, [{ cli: "agy", id: agyId, name: "Build" }, { cli: "codex", id: codexId, name: "Fix" }]);
  expect(await ui.find({ key: "inspect:codex:" + codexId })).toBeDefined();
  expect(await ui.find({ key: "auto-rule:codex:" + codexId })).toBeUndefined();
  await ui.redraw(small);
  expect(await ui.find({ key: "auto-rule:agy:" + agyId })).toBeUndefined();
  await ui.redraw({ ...small, bodyColumns: 82, scroll: { offset: 0, bodyRows: 6 } });
  expect((await ui.find({ key: "inspect:agy:" + agyId }))?.text).toContain("Build");
  expect(await ui.find({ key: "auto-rule:agy:" + agyId })).toBeDefined();
  await ui.redraw(pane.props);
  await press("auto-rule:agy:" + agyId);
  const first = (await text(ui)).replace(/ +/g, " ");
  for (const part of ["Page 1 of", rows[0]!.path, "Model guidance only", "May start paid turns"]) expect(first).toContain(part);
  expect(await ui.find({ key: "auto-confirm" })).toBeDefined();
  expect(state.requests).toEqual([{ op: "list" }, { op: "preview", cli: "agy", action: "enable" }]);
  await press("auto-back");
  await press("auto-find");
  await press("inspect:agy:" + agyId);
  expect((await ui.find({ key: "connect-peer" }))?.text).toContain("Pair by copy");
  // The host gives the tree, not painted cells: a shared row would cut the invitation's own label at 28 columns.
  const shared = (node: RenderNode): boolean => {
    if (typeof node === "string" || !("children" in node)) return false;
    const kids = node.children ?? [];
    const keys = kids.map(child => typeof child !== "string" && "props" in child ? (child.props as { key?: string }).key : undefined);
    return node.type === "Box" && keys.includes("connect-peer") && keys.includes("inspect-auto-rule") || kids.some(shared);
  };
  expect(shared(await ui.drawn())).toBe(true);
  await ui.redraw({ ...pane.props, bodyColumns: 28 });
  expect(shared(await ui.drawn())).toBe(false);
  expect(await ui.find({ key: "inspect-auto-rule" })).toBeDefined();
  await press("inspect-auto-rule");
  expect(await text(ui)).toContain(rows[0]!.path);
  await clock.advance(500);
  await press("auto-confirm");
  expect(state.requests.at(-1)).toEqual({ op: "apply", cli: "agy", action: "enable", token });
  expect(await text(ui)).toContain("Rule on ≠ connected");
  expect(state.asks).toHaveLength(0);
  await ui.unmount();
});

test("24×5: every row, reasons and complete edit preview are reachable; disable is explicit", async ($, on) => {
  const { ui, press, state, clock } = await setup($, on);
  await ui.redraw(small);
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await press("peer-settings");
  for (const row of rows) {
    if (!(await ui.find({ key: "auto:" + row.cli }))) await press("auto-next");
    expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
    const button = await ui.find({ key: "auto:" + row.cli });
    expect(button).toBeDefined();
    expect(button!.text.length).toBeLessThanOrEqual(24);
    if (row.reason) {
      await press("auto:" + row.cli);
      expect(await text(ui)).toContain(row.reason);
      expect(await ui.find({ key: "auto-confirm" })).toBeUndefined();
      await press("auto-back");
    }
  }
  expect(state.requests).toEqual([{ op: "list" }]);
  await press("auto-prev");
  await press("auto-prev");
  await press("auto:codex");
  expect(state.requests).toEqual([{ op: "list" }]);
  expect((await ui.find({ key: "auto-find" }))?.text).toContain("Find codex sessions");
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await press("auto-details");
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  await press("auto-disable");
  const shown = await review(ui, 5);
  for (const part of ["Edit global file", rows[1]!.path, "Disable codex?", "- " + JSON.stringify(removed)]) expect(shown).toContain(part);
  await clock.advance(500);
  await press("auto-prev");
  await press("auto-confirm");
  expect(state.requests).toHaveLength(2);
  await press("auto-next");
  await press("auto-confirm");
  expect(state.requests).toHaveLength(2);
  await clock.advance(500);
  await press("auto-confirm");
  expect(state.requests[2]).toEqual({ op: "apply", cli: "codex", action: "disable", token });
  expect(await text(ui)).toContain("Rule now: Off");
  expect(await ui.find({ key: "auto-find" })).toBeUndefined();
  expect(await ui.find({ key: "auto-settings" })).toBeDefined();
  expect(await text(ui)).not.toContain("/demo/old.md");
  await press("auto-details");
  await ui.redraw(pane.props);
  expect(await text(ui)).toContain("/demo/old.md");
  await press("auto-back");
  await press("auto-peers");
  expect(await ui.find({ key: "peer-settings" })).toBeDefined();
  await ui.unmount();
});

test("An already enabled CLI goes straight to Find; only Ask Claude submits a paid turn", async ($, on) => {
  const { ui, press, state } = await setup($, on);
  await ui.redraw(split);
  await press("peer-settings");
  await press("auto:codex");
  expect((await ui.find({ key: "auto-find" }))?.text).toContain("Find codex sessions");
  expect(await ui.find({ key: "auto-confirm" })).toBeUndefined();
  await press("auto-details");
  expect(await text(ui)).toContain(rows[1]!.path);
  await press("auto-back");
  await press("auto-disable");
  expect(await review(ui, 12)).toContain("Disable codex");
  await press("auto-back");
  expect(await ui.find({ key: "auto-find" })).toBeDefined();
  expect(state.requests).toEqual([{ op: "list" }, { op: "preview", cli: "codex", action: "disable" }]);
  expect(state.asks).toHaveLength(0);
  await press("auto-ask");
  expect(state.asks).toHaveLength(1);
  expect(state.asks[0]).toContain('"cli":"codex"');
  expect(state.asks[0]).not.toContain('"cli":"agy"');
  await press("auto-settings");
  await ui.redraw(small);
  expect((await ui.find({ key: "auto-ask" }))?.text).toMatch(/Ask Claude.*paid/);
  await press("auto-ask");
  expect(state.asks).toHaveLength(2);
  expect(state.asks[1]).toContain('"cli":"agy"');
  expect(state.asks[1]).toContain('"cli":"codex"');
  await ui.unmount();
});

test("A cancelled, resized, expired, reloaded or abandoned review does not authorize a save", async ($, on) => {
  const { ui, press, state, clock } = await setup($, on);
  await press("peer-settings");
  await ui.redraw(small);
  await press("auto:agy");
  await review(ui, 5);
  await clock.advance(500);
  await ui.redraw({ ...small, bodyColumns: 23 });
  expect(await text(ui)).not.toContain("Enable");
  await ui.redraw(small);
  expect(await ui.find({ key: "auto-confirm" })).toBeUndefined();
  await review(ui, 5);
  await ui.redraw({ ...small, bodyColumns: 28 });
  await ui.redraw(small);
  expect(await ui.find({ key: "auto-confirm" })).toBeUndefined();
  await press("auto-back");
  await ui.redraw(pane.props);
  await press("auto:agy");
  await review(ui);
  await clock.advance(300001);
  await ui.redraw();
  expect(await ui.find({ key: "auto-confirm" })).toBeUndefined();
  await press("auto-refresh");
  await press("auto:agy");
  await review(ui);
  const reads = state.requests.length;
  await $.session.start(start);
  await ui.redraw();
  expect(await text(ui)).toContain("Not loaded");
  expect(await text(ui)).not.toContain("Rules unavailable");
  expect(state.requests).toHaveLength(reads);
  expect(await ui.find({ key: "auto-confirm" })).toBeUndefined();
  await press("auto-refresh");
  await press("auto:agy");
  await review(ui);
  await press("auto-back");
  await press("auto-peers");
  expect(await ui.find({ key: "peer-settings" })).toBeDefined();
  expect(await ui.find({ key: "auto-confirm" })).toBeUndefined();
  expect(state.requests.filter(r => r.op === "apply")).toHaveLength(0);
  await ui.unmount();
});

test("A late preview cannot replace another visit or authorize another CLI", async ($, on) => {
  const { ui, press, state, clock } = await setup($, on);
  const reply = state.reply;
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  state.reply = async input => {
    if (input.op === "preview" && input.cli === "agy") await pending;
    return reply(input);
  };
  await press("peer-settings");
  const first = press("auto:agy");
  await clock.settle();
  expect(await text(ui)).toContain("Preparing preview");
  await press("auto-back");
  await clock.settle();
  await press("auto:codex");
  await press("auto-disable");
  finish();
  await first;
  expect(await review(ui)).toContain("Disable codex");
  expect(await text(ui)).not.toContain("Enable agy");
  expect(state.requests.map(r => r.op)).toEqual(["list", "preview", "list", "preview"]);
  await ui.unmount();
});

test("An outdated CLI offers Update and Disable independently, including at 24×5", async ($, on) => {
  const { ui, press, state, clock } = await setup($, on);
  const row = { ...rows[4]!, state: "outdated" };
  const list = { op: "list", rows: [rows[0], row, rows[1]] };
  state.reply = ({ op, action, cli }) => {
    if (op === "list") return list;
    if (op === "preview") return { op, action, cli, token: action + "-token", path: row.path, activation: row.activation,
      creates: false, removed: "helper-v1\n", added: action === "update" ? "helper-v2\n" : "" };
    return { op: "applied", row: { ...row, state: action === "update" ? "on" : "off" } };
  };
  await press("peer-settings");
  expect(await text(ui)).toContain("Outdated");
  expect((await ui.find({ key: "auto-update:opencode" }))?.text).toContain("Update");
  expect((await ui.find({ key: "auto-disable:opencode" }))?.text).toContain("Disable");
  await ui.redraw(small);
  await press("auto-next");
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  expect(await text(ui)).toContain("opencode Outdated");
  expect(state.requests).toEqual([{ op: "list" }]);
  await press("auto-update:opencode");
  expect(await ui.find({ key: "auto-confirm" })).toBeUndefined();
  const shown = await review(ui, 5);
  for (const part of ["Update opencode?", "Before · remove", "helper-v1", "After · add", "helper-v2"]) expect(shown).toContain(part);
  expect(shown.indexOf("helper-v1")).toBeLessThan(shown.indexOf("helper-v2"));
  expect((await ui.find({ key: "auto-confirm" }))?.text).toContain("Update");
  await press("auto-confirm");
  await press("auto-back");
  await press("auto-disable:opencode");
  const disable = await review(ui, 5);
  expect(disable).toContain("helper-v1");
  expect(disable).not.toContain("helper-v2");
  expect((await ui.find({ key: "auto-confirm" }))?.text).toContain("Disable");
  await clock.advance(500);
  await press("auto-confirm");
  expect(await text(ui)).toContain("Rule now: Off");
  expect(state.requests.filter(r => r.op === "apply")).toEqual([{ op: "apply", cli: row.cli, action: "disable", token: "disable-token" }]);
  await ui.unmount();
});

test("Update round-trips both sides and long paths across narrow pages before applying once", async ($, on) => {
  const { ui, press, state, clock } = await setup($, on);
  const path = "/demo/" + "a".repeat(50) + "  x/‮.json";
  const before = "\r\n" + "old line ".repeat(8) + "\n\n";
  const after = "new rule:\n" + "ab\t".repeat(30) + "\u001b(no newline)";
  const row = { ...rows[0], path, state: "outdated" };
  state.reply = input => {
    if (input.op === "list") return { op: "list", rows: [row] };
    if (input.op === "apply") return { op: "applied", row: { ...row, state: "on" }, backup: "/demo/update.bak" };
    return { ...input, path, creates: false, added: after, removed: before, activation: "New session", token };
  };
  await ui.redraw(small);
  await press("peer-settings");
  await press("auto-update:agy");
  const changes: string[] = [];
  let quoted = "";
  for (let i = 0; i < 30; i++) {
    const lines = await ui.findAll({ type: "Text" });
    const root = await ui.drawn();
    const header = root.type === "Box" && root.children?.[0];
    if (!header || typeof header === "string" || header.type !== "Box") throw new Error("Missing navigation");
    const navigation = new Set(header.children?.flatMap(n => typeof n === "string" ? [] : n.type === "Button" ? [n.props.label] : []));
    for (const { text, props } of lines) {
      expect(text.length).toBeLessThanOrEqual(24);
      expect(text).not.toMatch(/[\p{Cc}\p{Bidi_Control}]/u);
      if (!navigation.has(text) && props.color === "merged" && (text.startsWith('"/') || (quoted && !quoted.endsWith('"')))) quoted += text;
      if (/^[+-] /.test(text)) changes.push(text);
      else if (text.startsWith("  ") && changes.length) changes[changes.length - 1] += text.slice(2);
    }
    if (!await ui.find({ key: "auto-next" })) break;
    await press("auto-next");
  }
  expect(JSON.parse(quoted)).toBe(path);
  const bytes = (mark: string) => changes.filter(line => line.startsWith(mark)).map(line => JSON.parse(line.slice(2))).join("");
  expect(bytes("+")).toBe(after);
  expect(bytes("-")).toBe(before);
  expect(state.requests).toEqual([{ op: "list" }, { op: "preview", cli: "agy", action: "update" }]);
  await clock.advance(500);
  await Promise.all([press("auto-confirm"), press("auto-confirm")]);
  expect(await text(ui)).toContain("Rule on ≠ connected");
  expect((await ui.find({ key: "auto-find" }))?.text).toContain("Find agy sessions");
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  expect(state.asks).toHaveLength(0);
  expect(await text(ui)).not.toContain("/demo/update.bak");
  await press("auto-details");
  await ui.redraw(pane.props);
  expect(await text(ui)).toContain("/demo/update.bak");
  await press("auto-back");
  expect(await ui.find({ key: "auto-find" })).toBeDefined();
  expect(state.requests.slice(2)).toEqual([{ op: "apply", cli: "agy", action: "update", token }]);
  await ui.unmount();
});

test("Mismatched, truncated and rejected previews expose no data or save control", async ($, on) => {
  const { ui, press, state } = await setup($, on);
  await press("peer-settings");
  const reply = state.reply;
  for (const patch of [{ cli: "codex" }, { path: "/wrong" }, { action: "disable" }, { token: "" }, { removed, creates: false }, { removed }, { added: "" }, error, {}]) {
    state.reply = input => input.op === "preview" ? { ...reply(input) as object, ...patch } : reply(input);
    state.truncated = Object.keys(patch).length === 0;
    await press("auto:agy");
    expect(await text(ui)).toContain("Preview unavailable");
    expect(await text(ui)).not.toContain("private data");
    expect(await ui.find({ key: "auto-confirm" })).toBeUndefined();
    state.truncated = false;
    await press("auto-back");
  }
  state.reply = () => ({ op: "list", rows: [rows[0], rows[0]] });
  await press("auto-refresh");
  expect(await ui.find({ key: "auto:agy" })).toBeUndefined();
  expect(await text(ui)).toContain("Rules unavailable");
  expect(state.requests.some(r => r.op === "apply")).toBe(false);
  await ui.unmount();
});

test("An incomplete Update or a replacement disguised as Disable cannot be confirmed", async ($, on) => {
  const { ui, press, state } = await setup($, on);
  const row = { ...rows[4]!, state: "outdated" };
  state.reply = () => ({ op: "list", rows: [row] });
  await press("peer-settings");
  for (const [action, patch] of [["update", { added: "" }], ["update", { removed: "" }], ["update", { creates: true }],
    ["disable", {}], ["disable", { action: "update" }]] as const) {
    state.reply = input => input.op === "list" ? { op: "list", rows: [row] } : {
      ...input, path: row.path, activation: row.activation, token, creates: false, added, removed, ...patch,
    };
    await press("auto-" + action + ":" + row.cli);
    expect(await text(ui)).toContain("Preview unavailable");
    expect(await ui.find({ key: "auto-confirm" })).toBeUndefined();
    await press("auto-back");
  }
  expect(state.requests.some(r => r.op === "apply")).toBe(false);
  await ui.unmount();
});

const outcomes = ["refused", "lost", "wrong receipt", "unreadable", "unavailable", "uncertain swap", "uncertain create", "missing recovery"];
for (const outcome of outcomes) test("Apply: " + outcome + " → read once, no replay", async ($, on) => {
  const { ui, press, state, clock } = await setup($, on);
  await press("peer-settings");
  const row = outcome === "uncertain swap" || outcome === "missing recovery" ? rows[4]! : rows[0]!;
  await press("auto:" + row.cli);
  await review(ui);
  state.reply = input => {
    if (input.op === "list") return outcome === "unreadable" ? error : { op: "list", rows: [{ ...row, state: outcome === "unavailable" ? "off" : "on" }] };
    if (outcome === "refused") return { ...error, stale: true };
    if (outcome === "unavailable") return { ...error, unavailable: true };
    if (outcome === "missing recovery") return { op: "unconfirmed" };
    if (outcome === "uncertain swap" || outcome === "uncertain create") return { op: "unconfirmed", recovery: "/demo/.saved.bak" };
    if (outcome === "wrong receipt") return { op: "applied", row: rows[1] };
    throw new Error("private data");
  };
  await clock.advance(500);
  await press("auto-confirm");
  await ui.redraw();
  const shown = await text(ui);
  if (outcome === "refused") expect(shown).toContain("File or settings changed");
  if (outcome === "uncertain swap") expect(shown).toContain("/demo/.saved.bak");
  else expect(shown).not.toMatch(/recovery copy|\.bak/);
  if (outcome === "unavailable") {
    expect(shown).toContain("ShipGang made no change");
    expect(shown).toContain("Python 3");
  } else expect(shown).not.toContain("Python 3");
  if (outcome === "unavailable" || outcome === "refused") expect(shown).toContain("Save failed");
  else {
    expect(shown).toContain("Unconfirmed");
    expect(shown).toContain("No retry");
  }
  expect(shown).toContain(outcome === "unreadable" ? "Rule now: Unknown" : outcome === "unavailable" ? "Rule now: Off" : "Rule now: On");
  expect(shown).not.toContain("private data");
  expect(await ui.find({ key: "auto-confirm" })).toBeUndefined();
  expect((await ui.find({ key: "auto-back" }))?.text).toBe("Settings");
  expect(await ui.find({ key: "auto-peers" })).toBeDefined();
  expect(await ui.find({ key: "auto-find" })).toBeUndefined();
  expect(state.requests.map(r => r.op)).toEqual(["list", "preview", "apply", "list"]);
  await ui.unmount();
});

test("an outdated rule is named once per install outside Settings, and no file is changed", async ($, on) => {
  const clock = mock.clock(on);
  mock.store(on, {});
  const toasts: string[] = [];
  const requests: Request[] = [];
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("ui.panes", () => ({ value: [] }));
  on("ui.toast", (_, e) => { toasts.push(e.text); return { value: undefined }; });
  on("process.run", (_, e) => {
    const listed = { op: "list", rows: rows.map(r => r.cli === "codex" ? { ...r, state: "outdated" } : r) };
    if (e.argv[2] === "auto-connect") requests.push(JSON.parse(String(e.init?.stdin)));
    return { value: { stdout: JSON.stringify(listed), stderr: "", exitCode: e.argv[2] === "auto-connect" ? 0 : 1,
      isStdoutTruncated: false, isStderrTruncated: false } };
  });
  for (let i = 0; i < 2; i++) {
    await $.session.start(start);
    await clock.settle();
  }
  expect(toasts).toEqual(["Auto-connect rule for codex is from an older ShipGang · update it with /shipgang setup codex"]);
  expect(requests).toEqual([{ op: "list" }]);
});

test("No settings entry or lookup in a noninteractive session", async ($, on) => {
  const { ui, state } = await setup($, on, false);
  expect(await ui.find({ key: "peer-settings" })).toBeUndefined();
  expect(state.requests).toHaveLength(0);
  await ui.unmount();
});
