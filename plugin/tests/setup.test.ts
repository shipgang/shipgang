import { expect, mock, test, type Engine } from "claude-code/testing";
import type { On } from "claude-code";
import { dockRows, paneAt } from "./dock-rows";
import { installChecked } from "./installed";

const pane = paneAt(46, 17);
const id = "12345678-1234-4123-8123-123456789abc";
const pin = "1234567890abcdef12345678";
const sessions = [
  { cli: "agy", name: "private title", id },
  { cli: "codex", name: "agy", id, route: "queue", pin },
];

async function start($: Engine, on: On) {
  const clock = mock.clock(on);
  mock.store(on, installChecked);
  const state = { rule: "on", calls: [] as string[], prompts: [] as string[], sessions, unavailable: [] as string[], wait: undefined as Promise<void> | undefined };
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [] }));
  on("ui.toast", () => ({ value: undefined }));
  on("tool.call", { tool: "ListAgents" }, () => ({ result: { listing: "", sections: [] } }));
  on("mcp.call", () => ({ value: { content: [], structuredContent: { panelProtocol: "intent-v1", sessions: [] }, isError: false } }));
  on("process.run", (_, e) => {
    if (e.argv[1]?.endsWith("/dist/hub.mjs")) {
      expect(e.argv).toEqual(["node", e.init?.cwd + "/dist/hub.mjs", "web"]);
      state.calls.push("web");
      return { value: { stdout: "Opened the board.", stderr: "", exitCode: 0, isStdoutTruncated: false, isStderrTruncated: false } };
    }
    const op = e.argv[2] === "auto-connect" ? JSON.parse(String(e.init?.stdin)).op : e.argv[2];
    if (op !== "local-epoch") state.calls.push(op);
    const data = op === "running" ? { sessions: state.sessions, unavailable: state.unavailable } : op === "list" ? {
      op, rows: ["agy", "codex"].map(cli => ({ cli, name: cli, activation: "private advice", path: "/private/file", state: state.rule })),
    } : id;
    return { value: { stdout: JSON.stringify(data), stderr: "", exitCode: 0, isStdoutTruncated: false, isStderrTruncated: false } };
  });
  on("prompt.submit", async (_, e) => {
    state.prompts.push(e.text);
    await state.wait;
    return { text: e.text, origin: e.origin };
  });
  await $.session.start({ isInteractive: true, surface: "terminal", cwd: "/" });
  const run = (args: string, plugin = false) => $.command.run({ command: "shipgang", args,
    origin: plugin ? { kind: "plugin", name: "other" } : { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  return { run, state, clock };
}

test("only a typed web command launches the board, once and without a prompt", async ($, on) => {
  const { run, state } = await start($, on);
  expect((await run("web", true)).text).toContain("terminal");
  expect(state.calls).toEqual([]);
  const result = await run("web");
  expect(result.text).toBe("Opened the board.");
  expect(result.isTextDisplayOnly).toBe(true);
  expect(state.calls).toEqual(["web"]);
  expect(state.prompts).toEqual([]);
});

test("setup agy finds exact sessions, not titles, and leaves pairing to the user", async ($, on) => {
  const { run, state } = await start($, on);
  expect((await run("setup agy enable")).text).toContain("Usage:");
  expect((await run("setup agy", true)).text).toContain("terminal");
  expect(state.calls).toEqual([]);
  await run("setup agy");
  const ui = await $.ui.mount(pane);
  expect(state.calls).toEqual(["list"]);
  await ui.press({ key: "auto-find" });
  expect(await ui.find({ key: "inspect:queue:codex:" + id + ":" + pin })).toBeUndefined();
  await ui.press({ key: "inspect:agy:" + id });
  expect((await ui.find({ key: "connect-peer" }))?.text).toContain("Pair by copy");
  expect(state.calls).toEqual(["list", "running", "list"]);
  expect(state.prompts).toEqual([]);
  await ui.press({ key: "inspect-back" });
  await ui.press({ key: "setup-all" });
  expect(await ui.find({ key: "inspect:queue:codex:" + id + ":" + pin })).toBeDefined();
});

test("partial discovery is not an empty result, even in a five-row pane", async ($, on) => {
  const { run, state } = await start($, on);
  state.rule = "off";
  state.sessions = [];
  state.unavailable = ["agy"];
  await run("setup agy");
  const ui = await $.ui.mount(pane);
  expect(await ui.find({ key: "auto-enable" })).toBeDefined();
  expect(state.calls).toEqual(["list"]);
  await ui.press({ key: "auto-find" });
  await ui.redraw({ ...pane.props, placement: "inline", bodyColumns: 24, scroll: { offset: 0, bodyRows: 5 } });
  expect(dockRows(await ui.drawn())).toBeLessThanOrEqual(5);
  expect((await ui.findAll({ type: "Text" })).some(x => x.text.includes("Partial"))).toBe(true);
  expect(await ui.find({ key: "refresh" })).toBeDefined();
});

test("Ask Claude sends only anonymous observations once, even across navigation while awaiting idle", async ($, on) => {
  const { run, state, clock } = await start($, on);
  await run("setup");
  const ui = await $.ui.mount(pane);
  expect(await ui.find({ key: "auto-ask" })).toBeDefined();
  await run("setup agy");
  expect(state.prompts).toEqual([]);
  let finish!: () => void;
  state.wait = new Promise(resolve => { finish = resolve; });
  const press = ui.press({ key: "auto-ask" });
  await clock.advance(2200);
  await press;
  const prompt = state.prompts[0]!;
  expect(prompt).toContain("shipgang:live-chat");
  expect(prompt).toContain("Find agy sessions");
  for (const value of [id, pin, "private title", "/private/file", "private advice"]) expect(prompt).not.toContain(value);
  expect(JSON.parse(prompt.split("\n").at(-1)!)).toEqual([{ cli: "agy", rule: "on", partial: false, counts: { Manual: 1 } }]);
  await run("setup");
  await ui.press({ key: "auto-ask" });
  finish();
  expect(state.prompts).toHaveLength(1);
});
