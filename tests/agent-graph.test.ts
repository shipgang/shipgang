import { expect, mock, test, type Engine } from "claude-code/testing";
import type { On } from "claude-code";

const proposal = "mcp__shipgang__team_proposal";
const pane = {
  plugin: "shipgang", component: "Pane", requestId: "shipgang", surface: "terminal",
  props: { title: "ShipGang", isFocused: true, bodyColumns: 48, placement: "dock", scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const;
const command = { command: "shipgang", args: "suggest", origin: { kind: "composer" }, presentation: { columns: 164, isFullscreen: true } } as const;
const secret = "private-test";
const edge = (from: string, to: string) => ({ from, to, state: "proposed", kind: from === "main" ? "coordinate" : "review" });

async function setup($: Engine, on: On) {
  const clock = mock.clock(on);
  const s = { prompts: [] as string[], refused: false, pending: false };
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.panes", () => ({ value: [{ id: pane.requestId, title: "ShipGang", isFocused: true, isShown: true, isPlaced: true }] }));
  on("ui.toast", () => ({ value: undefined }));
  on("agent.list", () => ({ value: [] }));
  on("agent.limits", () => ({ value: { isBackgroundEnabled: true, concurrent: 2, depth: 2 } }));
  on("mcp.call", (_, e) => {
    if (e.tool === "agent_check") return { value: { isError: false, content: [{ type: "text", text: JSON.stringify({ checks: ["codex","grok","pi","agy","opencode","muse"].map(agent => ({ agent, status: "found" })) }) }] } };
    expect(e.tool).toBe("agent_list");
    return { value: { isError: false, content: [], structuredContent: { panelProtocol: "intent-v1",
      sessions: [{ instance: "private-instance", alias: secret, id: "private-id", agent: "codex", current: secret, recent: [secret], cwd: secret, status: "running" }],
      manager: { protocol: "manager-v1", server: "private-server", catalog: ["codex", "grok"].map(agent => ({ agent, sandboxes: [], policy: "Test profile" })), history: [] } } } };
  });
  on("prompt.submit", (_, e) => {
    s.prompts.push(e.text);
    if (s.pending) throw new Error(secret);
    return s.refused ? { drop: secret } : { text: e.text, origin: e.origin };
  });
  on("tool.check", () => ({ decision: "allow" }));
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("tool.list", () => ({ value: [{ name: proposal, description: "Team proposal", mcp: true, registeredBy: { plugin: "shipgang@inline", tier: "user" as const } }] }));
  await $.session.start({ isInteractive: true, surface: "terminal", cwd: "/" });
  await $.command.run(command);
  const ui = await $.ui.mount(pane);
  const press = (key: string) => ui.press({ key });
  return { s, ui, clock, press };
}

const goal = "Please review before implementing";
const members = [
  { name: "Option", role: "Builder", agent: "claude", brief: "Try a small fix" },
  { name: "A", role: "Reviewer", agent: "codex", brief: "Review performance" },
  { name: "B", role: "Reviewer", agent: "grok", brief: "Review usability" },
];
const links = [edge("main", "n1"), edge("n1", "n2"), edge("n1", "n3")];

test("A proposed handoff selects its source, not the first slot or a downstream direct report", async ($, on) => {
  const { ui, s, press } = await setup($, on);
  await ui.input({ key: "map-goal", text: goal, kind: "change" });
  await press("ask-team");
  const ticket = s.prompts[0]!.match(/ticket=([a-f0-9-]+)/)![1]!;
  const input = { tool: proposal, ticket, members: [
    { name: "Judge", role: "Reviewer", agent: "codex", brief: "Assess evidence" },
    { name: "Evidence", role: "Researcher", agent: "grok", brief: "Collect evidence" },
  ], links: [edge("main", "n1"), edge("main", "n2"), { ...edge("n2", "n1"), kind: "handoff" }] } as const;
  expect((await $.tool.call(input)).result).toContain("Draft ready");
  await press("apply-proposal");
  expect((await ui.find({ key: "review-role" }))?.text).toContain("Review Evidence");
  await press("run-guide");
  expect(await ui.find({ type: "Text", text: /Suggested first: #2 Evidence/ })).toBeDefined();
  expect(await ui.find({ type: "Text", text: /#2 → #1 Judge · handoff/ })).toBeDefined();
  await press("guide-role:0");
  expect((await ui.find({ key: "review-role" }))?.text).toContain("Review Judge");
  expect(await ui.find({ key: "member-confirm" })).toBeUndefined();
  expect(s.prompts).toHaveLength(1);
  await ui.unmount();
});

test("The complete proposal preserves sparse edges and original IDs across toggles", async ($, on) => {
  const { ui, s, press } = await setup($, on);
  await ui.input({ key: "map-goal", text: goal, kind: "change" });
  await press("ask-team");
  const ticket = s.prompts[0]!.match(/ticket=([a-f0-9-]+)/)![1]!;
  const input = { tool: proposal, ticket, members: [...members, { ...members[1], name: "Final" }],
    links: [...links, { ...edge("n2", "n4"), kind: "consult" }, { ...edge("n3", "n4"), kind: "handoff" }] } as const;
  expect((await $.tool.call(input)).result).toContain("Draft ready");
  await press("apply-proposal");
  for (const pass of [0, 1]) {
    if (pass) await press("toggle:0");
    expect((await ui.find({ key: "all-links" }))?.text).toContain("5 links");
    await press("all-links");
    for (const text of [/Main → #1 Option · coordinate/, /#1 Option → #2 A · review/, /#1 Option → #3 B · review/,
      /#2 A → #4 Final · consult/, /#3 B → #4 Final · handoff/]) expect(await ui.find({ type: "Text", text })).toBeDefined();
    expect(await ui.find({ type: "Text", text: /#1 Option → #4/ })).toBeUndefined();
    await press("flow-back");
  }
  await press("duplicate-role");
  expect(await ui.find({ key: "all-links" })).toBeUndefined();
  expect(s.prompts).toHaveLength(1);
  await ui.unmount();
});

test("Team proposal requires an exact main ticket and DAG, and applies with the Builder excluded", async ($, on) => {
  const { ui, s, press } = await setup($, on);
  await ui.input({ key: "map-goal", text: goal, kind: "change" });
  expect(await ui.find({ key: "seat:0" })).toBeUndefined();
  await press("ask-team");
  expect(s.prompts).toHaveLength(1);
  expect(s.prompts[0]).toContain(goal);
  const ticket = s.prompts[0]!.match(/ticket=([a-f0-9-]+)/)![1]!;
  const input = { tool: proposal, ticket, members, links } as const;
  expect((await $.tool.run({ ...input, agentId: "other", tool_use_id: "test" })).deny).toBeDefined();
  expect((await $.tool.call({ ...input, ticket: "wrong" })).isError).toBe(true);
  expect((await $.tool.call({ ...input, links: [...links, edge("n2", "n1")] })).result).toContain("CYCLE");
  expect((await $.tool.call({ ...input, members: [{ ...members[0], approved: true }] })).result).toContain("only");
  expect((await $.tool.call(input)).result).toContain("Draft ready");
  expect((await $.tool.call(input)).isError).toBe(true);
  expect(await ui.find({ key: "review-role" })).toBeUndefined();
  await press("apply-proposal");
  expect(await ui.find({ key: "include-role" })).toBeDefined();
  expect(s.prompts).toHaveLength(1);
  await ui.unmount();
});

for (const reason of ["dismiss", "expire", "refused"]) test("Team proposal does not replay after " + reason, async ($, on) => {
  const { ui, s, press, clock } = await setup($, on);
  s.refused = reason === "refused";
  s.pending = !s.refused;
  await ui.input({ key: "map-goal", text: goal, kind: "change" });
  await press("ask-team");
  if (reason === "dismiss") await press("plan-cancel");
  if (reason === "expire") await clock.advance(301000);
  const ticket = s.prompts[0]!.match(/ticket=([a-f0-9-]+)/)![1]!;
  expect((await $.tool.call({ tool: proposal, ticket, members, links })).isError).toBe(true);
  expect(s.prompts).toHaveLength(1);
  expect(await ui.find({ key: "apply-proposal" })).toBeUndefined();
  await ui.unmount();
});
