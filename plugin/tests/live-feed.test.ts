import { expect, test } from "claude-code/testing";

test("a server that reconnected is told who this session is at the next prompt", async ($, on) => {
  const sessions: unknown[] = [];
  on("mcp.call", (_, e) => {
    if (e.tool === "live_report" && e.args?.session) sessions.push(e.args.session);
    return { value: { content: [], isError: false } };
  });
  on("classic.SessionStart", () => ({}));
  on("classic.UserPromptSubmit", () => ({}));
  await $.classic.SessionStart({ source: "startup", cwd: "/work/shop", session_title: "fix the build" });
  await $.classic.UserPromptSubmit({ prompt: "go on", cwd: "/work/shop", session_title: "fix the build" });
  expect(sessions.length).toBe(2);
  expect(sessions[1]).toMatchObject({ name: "fix the build", cwd: "/work/shop" });
});

test("an untitled session goes by its folder, and /clear takes the new title or the folder again", async ($, on) => {
  const names: unknown[] = [];
  on("mcp.call", (_, e) => {
    if (e.tool === "live_report" && e.args?.session) names.push((e.args.session as { name?: unknown }).name);
    return { value: { content: [], isError: false } };
  });
  on("classic.SessionStart", () => ({}));
  await $.classic.SessionStart({ source: "startup", cwd: "/work/shop" });
  await $.classic.SessionStart({ source: "clear", cwd: "/work/shop", session_title: "fix the build" });
  await $.classic.SessionStart({ source: "clear", cwd: "/work/shop" });
  await $.classic.SessionStart({ source: "clear", cwd: "/work/shop", session_title: "x".repeat(300) });
  expect(names).toEqual(["shop", "fix the build", "shop", "x".repeat(200)]);
});

test("the board hears a turn end even if no message follows", async ($, on) => {
  const states: unknown[] = [];
  on("mcp.call", (_, e) => {
    if (e.tool === "live_report" && e.args?.activity) states.push((e.args.activity as { status: string }).status);
    return { value: { content: [], isError: false } };
  });
  on("classic.SessionStart", () => ({}));
  on("clock.now", () => ({ value: 1000 }));
  on("session.state", (_, e) => ({ status: e.status }));
  await $.classic.SessionStart({ source: "startup", cwd: "/work/shop" });
  await $.session.state({ status: "busy" });
  await $.session.state({ status: "idle" });
  expect(states).toEqual(["busy", "idle"]);
});

test("what a session waits for is told again when it changes, keeps its start, and goes when the waiting ends", async ($, on) => {
  const sent: unknown[] = [];
  let now = 1000;
  on("mcp.call", (_, e) => {
    if (e.tool === "live_report" && e.args?.activity) sent.push([e.args.activity, e.args.waitingFor]);
    return { value: { content: [], isError: false } };
  });
  on("classic.SessionStart", () => ({}));
  on("clock.now", () => ({ value: now }));
  on("session.state", (_, e) => ({ status: e.status }));
  await $.classic.SessionStart({ source: "startup", cwd: "/work/shop" });
  await $.session.state({ status: "waiting", waitingFor: "permission prompt" });
  now = 2000;
  await $.session.state({ status: "waiting", waitingFor: "input needed" });
  now = 3000;
  await $.session.state({ status: "busy" });
  expect(sent).toEqual([[{ status: "waiting", at: 1000 }, "permission prompt"], [{ status: "waiting", at: 1000 }, "input needed"], [{ status: "busy", at: 3000 }, undefined]]);
});
