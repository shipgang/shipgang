import { expect, mock, test, type Engine } from "claude-code/testing";
import { paneAt } from "./dock-rows";
import { advance, leavePermission, permissionFrame, visible } from "../hooks/permission-state";
import { drawn, enterAction, focusField, focusedButton, moveRing, onEnter, returnWaits, ringOnButton } from "../hooks/form-focus";
import type { On } from "claude-code";
import type { AgentRow } from "../types";

const pane = paneAt(36, 5, "inline");
const intent = "11111111-1111-4111-8111-111111111111";
const command = "OUTSIDE sandbox · " + "界e\u0301".repeat(55) + "end-of-command";

async function open($: Engine, on: On, choices: ("allow" | "reject")[], text = command) {
  const clock = mock.clock(on);
  const pending = { id: "req", kind: "permission" as const, text, choices };
  const row: AgentRow = { id: "session", agent: "agent", instance: "one", revision: "one:1", status: "needs_input",
    cwd: "/repo", sandbox: "none", transcript: "/log", pending, current: "Permission", recent: ["recent"], response: "previous reply" };
  const sent: unknown[] = [];
  on("ui.toast", () => ({ value: undefined }));
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  on("mcp.call", { tool: "agent_list" }, () => ({ value: { isError: false, content: [],
    structuredContent: { panelProtocol: "intent-v1", sessions: [row, { ...row, id: "other", instance: "two", pending: undefined }], manager: { protocol: "manager-v1", server: "server", catalog: [], history: [] } } } }));
  on("process.run", () => ({ value: { exitCode: 0, stdout: intent, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } }));
  on("mcp.call", { tool: "agent_panel" }, (_, e) => {
    sent.push(e.args);
    return { value: { isError: true, content: [{ type: "text", text: "Stale request" }] } };
  });
  await $.command.run({ command: "shipgang", args: "", origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } });
  // The only waiting session: /shipgang opens it at its permission.
  const ui = await $.ui.mount(pane);
  return { ui, row, pending, sent, clock };
}

test("a five-row pane exposes the entire permission in order before Allow once", async ($, on) => {
  const focus: string[] = [];
  on("ui.focus", { plugin: "*" }, (_, e) => { if (e.element) focus.push(e.element); return {}; });
  const { ui, sent, clock } = await open($, on, ["allow", "reject"]);
  expect(await ui.find({ key: "allow:req" })).toBeUndefined();
  expect(await ui.find({ key: "reject:req" })).toBeDefined();
  expect((await ui.find({ key: "permission-text" }))?.text).not.toContain("end-of-command");
  await ui.press({ key: "review:req" });
  const pages: string[] = [];
  for (let i = 1; i <= 10; i++) {
    expect(await ui.find({ type: "Text", text: new RegExp("Page " + i + "/") })).toBeDefined();
    expect(await ui.find({ key: "reject:req" })).toBeDefined();
    const body = await ui.find({ key: "permission-text" });
    const lines = body!.text.split("\n");
    expect(lines.length).toBeLessThanOrEqual(2);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(pane.props.bodyColumns);
      expect(line.startsWith("\u0301")).toBe(false);
    }
    pages.push(lines.join(""));
    const next = await ui.find({ key: "next:req" });
    if (!next) break;
    expect(next.props.hotkey).toBeUndefined();
    expect(await ui.find({ key: "allow:req" })).toBeUndefined();
    await ui.press({ key: "next:req" });
  }
  expect(pages.length).toBeGreaterThan(2);
  expect(pages.join("")).toBe(command);
  const allow = await ui.find({ key: "allow:req" });
  expect(allow?.text).toBe("Allow once");
  expect(allow?.props.hotkey).toBeUndefined();
  await ui.press({ key: "prev:req" });
  expect(focus).toEqual(Array(pages.length + 1).fill("row:session"));
  expect(await ui.find({ key: "allow:req" })).toBeUndefined();
  expect((await ui.find({ key: "permission-text" }))?.text.replaceAll("\n", "")).toBe(pages.at(-2));
  await ui.press({ key: "next:req" });
  expect(sent).toHaveLength(0);
  await clock.advance(449);
  await ui.press({ key: "allow:req" });
  expect(sent).toHaveLength(0);
  await clock.advance(1);
  await ui.press({ key: "allow:req" });
  expect(sent).toEqual([{ intent, session: "session", revision: "one:1", request: "req", message: "allow" }]);
  expect(await ui.find({ type: "Text", text: /Stale request/ })).toBeDefined();
  await ui.unmount();
});

test("narrow dock keeps Reject accessible without siblings or a synthesized Allow", async ($, on) => {
  const { ui, sent } = await open($, on, ["reject"], "a".repeat(450) + "… [truncated]");
  await ui.redraw({ ...pane.props, bodyColumns: 24, placement: "dock", scroll: { offset: 0, bodyRows: 26 } });
  expect(await ui.find({ key: "row:other" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /previous reply/ })).toBeUndefined();
  await ui.press({ key: "review:req" });
  for (let i = 0; i < 5; i++) {
    expect(await ui.find({ key: "reject:req" })).toBeDefined();
    expect(await ui.find({ key: "allow:req" })).toBeUndefined();
    if (!await ui.find({ key: "next:req" })) break;
    await ui.press({ key: "next:req" });
  }
  expect((await ui.find({ key: "permission-text" }))?.text.replaceAll("\n", "")).toContain("[truncated]");
  await ui.press({ key: "reject:req" });
  expect(sent).toEqual([{ intent, session: "session", revision: "one:1", request: "req", message: "reject" }]);
  expect(await ui.find({ type: "Text", text: /Stale request/ })).toBeDefined();
  await ui.press({ key: "row:session" });
  expect(await ui.find({ key: "row:other" })).toBeDefined();
  await ui.unmount();
});

test("Reject still works before review when the pane cannot fit a single line", async ($, on) => {
  const { ui, sent } = await open($, on, ["allow", "reject"]);
  await ui.redraw({ ...pane.props, scroll: { offset: 0, bodyRows: 2 } });
  expect(await ui.find({ key: "row:session" })).toBeDefined();
  expect(await ui.find({ key: "allow:req" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /Enlarge pane/ })).toBeDefined();
  await ui.press({ key: "reject:req" });
  expect(sent).toEqual([{ intent, session: "session", revision: "one:1", request: "req", message: "reject" }]);
  await ui.unmount();
});

test("progress does not carry over to changed page boundaries, content, project, revision or request", async ($, on) => {
  const { ui, row, pending, sent, clock } = await open($, on, ["allow"], "a".repeat(90));
  await ui.press({ key: "review:req" });
  await ui.press({ key: "next:req" });
  expect(await ui.find({ key: "allow:req" })).toBeDefined();
  await ui.redraw({ ...pane.props, bodyColumns: 40 });
  for (const change of [() => { pending.text = "b".repeat(90); }, () => { row.cwd = "/else"; }, () => { row.revision = "one:2"; }, () => { pending.id = "new"; }]) {
    expect(await ui.find({ key: "allow:req" })).toBeUndefined();
    expect(await ui.find({ key: "reject:req" })).toBeUndefined();
    await ui.press({ key: "review:req" });
    await ui.press({ key: "next:req" });
    expect(await ui.find({ key: "allow:req" })).toBeDefined();
    change();
    await clock.advance(2000);
  }
  expect(await ui.find({ key: "review:new" })).toBeDefined();
  expect(await ui.find({ key: "allow:new" })).toBeUndefined();
  expect(await ui.find({ key: "allow:req" })).toBeUndefined();
  expect(sent).toHaveLength(0);
  await ui.unmount();
});

test("short permissions require a separate review even after dwell; no choices means no action", async ($, on) => {
  const { ui, pending, clock } = await open($, on, ["allow"], "Read file?");
  await clock.advance(600);
  expect(await ui.find({ key: "allow:req" })).toBeUndefined();
  await ui.press({ key: "review:req" });
  expect(await ui.find({ key: "allow:req" })).toBeDefined();
  expect(await ui.find({ key: "reject:req" })).toBeUndefined();
  pending.choices = [];
  await clock.advance(2000);
  expect(await ui.find({ key: "allow:req" })).toBeUndefined();
  expect(await ui.find({ key: "reject:req" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: /No one-time options/ })).toBeDefined();
  await ui.unmount();
});

test("consent does not revive on resize, Back, switching tabs, expiry or reload", async ($, on) => {
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  const { ui, sent, clock } = await open($, on, ["allow"], "Read ".repeat(18));
  const press = (key: string) => ui.press({ key });
  for (const reset of [
    async () => { await ui.redraw({ ...pane.props, bodyColumns: 40 }); await ui.redraw(pane.props); },
    async () => { await press("row:session"); await press("row:session"); },
    async () => { for (const args of ["peers", ""]) await $.command.run({ command: "shipgang", args, origin: { kind: "composer" }, presentation: { columns: 150, isFullscreen: true } }); },
    async () => { await clock.advance(300_000); await ui.redraw(pane.props); },
    async () => { await $.session.start({ isInteractive: true, surface: "terminal", cwd: "/" }); await ui.redraw(pane.props); },
  ]) {
    await press("review:req");
    await press("next:req");
    expect(await ui.find({ key: "allow:req" })).toBeDefined();
    await reset();
    expect(await ui.find({ key: "allow:req" })).toBeUndefined();
    expect(await ui.find({ key: "review:req" })).toBeDefined();
  }
  expect(sent).toHaveLength(0);
  await ui.unmount();
});

test("retained final-page handlers fail after Prev, another Next or the same view reopening", () => {
  leavePermission();
  const first = permissionFrame("same", 1);
  expect(advance(first, 2, 1)).toBe(true);
  const allow = permissionFrame("same", 3);
  expect(visible(allow, 500)).toBe(true);
  expect(advance(allow, 501, 0)).toBe(true);
  expect(visible(allow, 502)).toBe(false);
  expect(advance(permissionFrame("same", 502), 503, 1)).toBe(true);
  expect(visible(allow, 1200)).toBe(false);
  const latest = permissionFrame("same", 1201);
  leavePermission();
  permissionFrame("same", 1202);
  expect(visible(latest, 1800)).toBe(false);
  leavePermission();
});

test("quarantine prevents Allow even for short requests but does not remove Reject", async ($, on) => {
  const { ui, row, sent, clock } = await open($, on, ["allow", "reject"], "Read?");
  await ui.press({ key: "review:req" });
  await ui.press({ key: "allow:req" });
  expect(sent).toHaveLength(0);
  row.accessWarning = "mode changed";
  await clock.advance(2000);
  expect(await ui.find({ key: "allow:req" })).toBeUndefined();
  await ui.press({ key: "reject:req" });
  expect(sent).toHaveLength(1);
  await ui.unmount();
});

test("24 columns anchor Reject before every navigation gesture and keep Next clear of Allow", async ($, on) => {
  const { ui, clock, sent } = await open($, on, ["allow", "reject"], "Read ".repeat(20));
  await ui.redraw({ ...pane.props, bodyColumns: 24 });
  for (const step of ["review", "next", "next", "allow"]) {
    const buttons = (await ui.findAll({ type: "Button" })).filter(b => b.key?.endsWith(":req") && !b.key.startsWith("stop:"));
    expect(buttons[0]?.key).toBe("reject:req");
    const left = (await ui.find({ key: "permission-nav" }))!.text;
    expect(left).toContain("Reject");
    if (step === "allow") { expect(left).not.toContain("Allow"); break; }
    if (step === "next") {
      expect(left).toContain("Next");
      expect(buttons.map(b => b.text).join(" ").length).toBeLessThan(24 - "Allow once".length);
    } else expect(left).not.toContain("Review");
    await ui.press({ key: step + ":req" });
  }
  await clock.advance(300001);
  await ui.press({ key: "reject:req" });
  expect(sent).toHaveLength(1);
  await ui.unmount();
});

test("a pane with no room for the folder row offers only Reject at any width", async ($, on) => {
  const { ui, sent } = await open($, on, ["allow", "reject"], "Read?");
  await ui.redraw({ ...pane.props, bodyColumns: 110, scroll: { offset: 0, bodyRows: 3 } });
  expect(await ui.find({ type: "Text", text: "Enlarge pane to review" })).toBeDefined();
  expect(await ui.find({ key: "review:req" })).toBeUndefined();
  expect(await ui.find({ key: "allow:req" })).toBeUndefined();
  expect(sent).toHaveLength(0);
  await ui.unmount();
});

test("expired single-page review stays on the left when Allow appears on the right", async ($, on) => {
  const { ui, clock, sent } = await open($, on, ["allow", "reject"], "Read?");
  const narrow = { ...pane.props, bodyColumns: 24 };
  await ui.redraw(narrow);
  await clock.advance(300001);
  await ui.redraw(narrow);
  expect((await ui.find({ key: "permission-nav" }))?.text).toContain("Review");
  await ui.press({ key: "review:req" });
  await clock.advance(501);
  expect((await ui.find({ key: "permission-nav" }))?.text).toBe("Reject");
  expect(await ui.find({ key: "allow:req" })).toBeDefined();
  expect(sent).toHaveLength(0);
  await ui.unmount();
});

test("native approval shows the project and sandbox; both choices stay neutral", async ($, on) => {
  const { ui, row, sent, clock } = await open($, on, ["allow", "reject"], "Write A · relative.txt");
  row.alias = "Write A";
  row.label = "Review checkout";
  await clock.advance(2000);
  for (const [placement, bodyColumns, bodyRows] of [["inline", 82, 6], ["dock", 48, 26]] as const) {
    await ui.redraw({ ...pane.props, placement, bodyColumns, scroll: { offset: 0, bodyRows } });
    expect(await ui.find({ type: "Text", text: /▌ Permission/ })).toBeDefined();
    expect(await ui.find({ type: "Text", text: "no sandbox ·" })).toBeDefined();
    expect(await ui.find({ type: "Text", text: '"/repo"' })).toBeDefined();
    expect(await ui.find({ type: "Text", text: /repo.*relative.txt/ })).toBeUndefined();
    if (placement === "dock") expect(await ui.find({ type: "Text", text: /agent · Write A · Review checkout/ })).toBeDefined();
    expect(await ui.find({ key: "allow:req" })).toBeUndefined();
    await ui.press({ key: "review:req" });
    for (const text of ["Reject", "Allow once"]) {
      expect((await ui.find({ type: "Text", text }))?.props).toMatchObject({ bold: true, backgroundColor: "userMessageBackground" });
    }
  }
  await ui.press({ key: "row:session" });
  expect(sent).toHaveLength(0);
  await ui.unmount();
});

test("one question's choices fill the reply without sending or replacing typed text; several only list them", async ($, on) => {
  const { ui, row, sent, clock } = await open($, on, []);
  const key = "acp:one:question";
  const options = [{ label: "Plain", description: "Your card was declined." }, { label: "Helpful", description: "Try another card or contact your bank." }];
  row.pending = { id: "question", kind: "question", text: "fallback", questions: [{ question: "Which tone should the declined-card message use?", options }] };
  await clock.advance(2000);
  await ui.redraw({ ...pane.props, placement: "dock", bodyColumns: 48, scroll: { offset: 0, bodyRows: 16 } });
  expect(await ui.find({ key: "next:question" })).toBeUndefined();
  await ui.press({ key: "choice:question:1" });
  expect((await ui.find({ key }))?.props.value).toBe("Helpful");
  await ui.input({ key, kind: "change", text: "Friendly" });
  await ui.press({ key: "choice:question:0" });
  expect((await ui.find({ key }))?.props.value).toBe("Friendly");
  row.pending = { id: "two", kind: "question", text: "fallback", questions: [{ question: "Tone?", options }, { question: "Length?", multiSelect: true, options }] };
  await clock.advance(2000);
  expect(await ui.find({ key: "choice:two:0" })).toBeUndefined();
  expect(await ui.find({ type: "Text", text: "One answer applies to every question." })).toBeDefined();
  expect(sent).toHaveLength(0);
  await ui.unmount();
});

test("Return reaches the button the terminal highlights after a page change, and a field only when focus is known", async () => {
  const frame = (...keys: string[]) => ({ type: "Box", props: {}, children: keys.map(key => ({ type: "Button", props: { key }, children: [] })) });
  drawn(frame("row:a", "tab:settings", "stop"), 0);
  moveRing("tab:settings");
  drawn(frame("tab:chat", "rename", "stop"), 0);
  expect(focusedButton()).toBe("rename");
  drawn(frame("row:a", "tab:settings"), 0);
  moveRing("row:a");
  drawn(frame("machines", "team", "settings", "row:a", "new"), 0);
  expect(focusedButton()).toBe("machines");
  drawn(frame("edit", "edit", "start:direct"), 0);
  moveRing("start:direct");
  drawn(frame("cancel", "share"), 0);
  expect(focusedButton()).toBeUndefined();
  drawn(frame("edit", "edit", "start:direct"), 0);
  expect(focusedButton()).toBeUndefined();
  const engine = {
    state: { get: async () => ({ version: 0 }) },
    ui: { open: async () => ({ isPlaced: true }), focus: async () => ({}) },
  } as unknown as Parameters<typeof focusField>[0];
  const review = () => {};
  moveRing("back");
  drawn(frame("back", "start:direct"), 0);
  onEnter("new-prompt", review);
  drawn([frame("back"), { type: "Input", props: { key: "new-prompt" } }], 0);
  await focusField(engine, "new-prompt");
  expect(ringOnButton()).toBe(false);
  expect(enterAction()).toBe(review);
});

test("Return waits after a redraw changes what is highlighted, a held one keeps waiting, a ring the person moved does not", () => {
  const frame = (...keys: string[]) => ({ type: "Box", props: {}, children: keys.map(key => ({ type: "Button", props: { key }, children: [] })) });
  drawn(frame("row:w", "close"), 0);
  moveRing("close", true);
  drawn(frame("cancel", "close-worker"), 1000);
  expect(focusedButton()).toBe("close-worker");
  expect(returnWaits(1300, 450)).toBe(true);
  for (const at of [1333, 1366, 1600, 2000]) expect(returnWaits(at, 450)).toBe(true);
  expect(returnWaits(2450, 450)).toBe(false);
  drawn(frame("cancel", "close-worker"), 3000);
  expect(returnWaits(3001, 450)).toBe(false);
  drawn(frame("row:w", "close"), 4000);
  expect(returnWaits(4450, 450)).toBe(false);
  drawn(frame("cancel", "close-worker"), 5000);
  moveRing("cancel", true);
  expect(returnWaits(5010, 450)).toBe(false);
});

test("question pages keep the provider text and bind replies to the displayed request", async ($, on) => {
  const { ui, row, sent, clock } = await open($, on, []);
  const text = 'Which option? {"id":"A"} ' + "optional context ".repeat(9) + "last";
  row.pending = { id: "question", kind: "question", text };
  await clock.advance(2000);
  await ui.redraw({ ...pane.props, bodyColumns: 82, scroll: { offset: 0, bodyRows: 6 } });
  let read = "";
  for (let i = 0; i < 10; i++) {
    read += (await ui.find({ key: "question-text" }))?.text;
    if (!await ui.find({ key: "next:question" })) break;
    await ui.press({ key: "next:question" });
  }
  expect(read).toBe(text);
  expect(await ui.find({ key: "allow:question" })).toBeUndefined();
  await ui.input({ key: "acp:one:question", text: "my answer", kind: "change" });
  expect(sent).toHaveLength(0);
  row.pending = { id: "replacement", kind: "question", text: "Another?" };
  await clock.advance(2000);
  expect(await ui.find({ key: "send:acp:one:question" })).toBeUndefined();
  expect((await ui.find({ key: "acp:one:replacement" }))?.props.value).toBe("");
  await ui.input({ key: "acp:one:replacement", text: "new answer", kind: "change" });
  await ui.press({ key: "send:acp:one:replacement" });
  expect(sent).toEqual([{ intent, session: "session", revision: "one:1", request: "replacement", message: "new answer" }]);
  await ui.unmount();
});
