import { expect, mock, test } from "claude-code/testing";
import type { On } from "claude-code";

const sessionId = "00000000-0000-4000-8000-000000000001";
const address = "claude:" + sessionId + "#00000000-0000-4000-8000-000000000002";
const start = { isInteractive: true, surface: "terminal", cwd: "/" } as const;
const command = { command: "shipgang", args: "share review", origin: { kind: "composer" }, presentation: { columns: 140, isFullscreen: true } } as const;

function fixture(on: On) {
  const state = { socket: "/one.sock", bad: false, removed: true, calls: [] as string[] };
  on("command.register", () => ({ value: { command: "shipgang" } }));
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("session.end", (_, e) => ({ sessionId: e.sessionId }));
  on("ui.panes", () => ({ value: [] }));
  on("session.id", () => ({ value: sessionId }));
  on("session.cwd", () => ({ value: "/project" }));
  on("env.get", { name: "CLAUDE_CODE_MESSAGING_SOCKET" }, () => ({ value: "uds:" + state.socket }));
  on("process.run", (_, e) => {
    const action = e.argv[2];
    state.calls.push(action + ":" + e.init?.stdin);
    const stdout = action === "register" ? (state.bad ? "" : JSON.stringify({ address })) : JSON.stringify({ removed: state.removed });
    return { value: { exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false } };
  });
  return state;
}

test("Interactive pairing is composer-only, needs its listed reply tool and never opts into the external relay", async ($, on) => {
  const state = fixture(on);
  mock.clock(on);
  const registered: string[] = [];
  const cmd = { ...command, args: "share review --interactive --app demo AAAA-AAAA-AAAA" };
  on("tool.list", () => ({ value: [{ name: "mcp__shipgang__team_proposal", description: "test", mcp: true,
    registeredBy: { plugin: "shipgang@fixture", tier: "user" as const } }] }));
  on("tool.register", (_, e) => {
    registered.push(e.name);
    return { value: { tool: "mcp__shipgang__" + e.name } };
  });
  await $.session.start(start);
  expect((await $.command.run({ ...cmd, origin: { kind: "sdk" } })).text).toContain("interactive terminal");
  expect((await $.command.run({ ...cmd, args: "share review --interactive" })).text).toContain("Usage");
  expect(registered).toHaveLength(0);
  expect((await $.command.run(cmd)).text).toContain("not listed");
  expect(registered).toEqual(["submit_answer", "search_project"]);
  expect((await $.command.run({ ...cmd, args: "channels" })).text).toContain("off");
  expect(state.calls).toHaveLength(0);
});

test("only the terminal can share; missing receipts still allow exact socket revocation", async ($, on) => {
  const state = fixture(on);
  await $.session.start(start);
  await $.command.run({ ...command, origin: { kind: "sdk" } });
  expect(state.calls).toHaveLength(0);
  state.bad = true;
  expect((await $.command.run(command)).text).toContain("not confirmed");
  expect((await $.command.run({ ...command, args: "unshare" })).text).toContain("sharing off");
  const { attemptId } = JSON.parse(state.calls[0]!.slice("register:".length));
  expect(typeof attemptId).toBe("string");
  expect(state.calls[1]).toBe("revoke-own:" + JSON.stringify({ sessionId, socketPath: state.socket, attemptId }));
});

test("a lost registration receipt pins cleanup before moving to another socket", async ($, on) => {
  const state = fixture(on);
  await $.session.start(start);
  state.bad = true;
  await $.command.run(command);
  const first = JSON.parse(state.calls[0]!.slice("register:".length));
  state.socket = "/two.sock";
  state.bad = false;
  expect((await $.command.run(command)).text).toContain(address);
  expect(state.calls[1]).toBe("revoke-own:" + JSON.stringify({ sessionId, socketPath: "/one.sock", attemptId: first.attemptId }));
  const second = JSON.parse(state.calls[2]!.slice("register:".length));
  expect(second.socketPath).toBe(state.socket);
  expect(second.attemptId === first.attemptId).toBe(false);
  await $.session.end({ reason: "clear", sessionId, resume: { id: sessionId } });
  expect(state.calls[3]).toBe("revoke:" + address);
});

test("a superseded attempt never falls back to a live path or claims sharing is off", async ($, on) => {
  const state = fixture(on);
  await $.session.start(start);
  state.bad = true;
  await $.command.run(command);
  state.removed = false;
  const unshare = { ...command, args: "unshare" };
  expect((await $.command.run(unshare)).text).toContain("No matching share");
  expect((await $.command.run(unshare)).text).toContain("No tracked share");
  expect(state.calls).toHaveLength(2);
});

test("lost alias update preserves the last confirmed address for session end", async ($, on) => {
  const state = fixture(on);
  await $.session.start(start);
  await $.command.run(command);
  state.bad = true;
  await $.command.run({ ...command, args: "share another" });
  const { attemptId } = JSON.parse(state.calls[1]!.slice("register:".length));
  state.socket = "/two.sock";
  await $.session.end({ reason: "clear", sessionId, resume: { id: sessionId } });
  expect(state.calls[2]).toBe("revoke-own:" + JSON.stringify({ sessionId, socketPath: "/one.sock", attemptId, address }));
});

test("switching sockets revokes the original address first, session end revokes the new share", async ($, on) => {
  const state = fixture(on);
  await $.session.start(start);
  expect((await $.command.run(command)).text).toContain(address);
  state.socket = "/two.sock";
  await $.command.run(command);
  expect(state.calls[1]).toBe("revoke:" + address);
  expect(state.calls[2]).toContain("/two.sock");
  await $.session.end({ reason: "clear", sessionId, resume: { id: sessionId } });
  expect(state.calls[3]).toBe("revoke:" + address);
});
