import assert from "node:assert/strict";
import { test } from "node:test";
import type { Board } from "../src/board/view.ts";
import { type Orca, worker } from "../orca/worker.ts";
import { file, folder } from "./board-fixture.ts";

function orca(results: Record<string, unknown>) {
  const handlers = new Map<string, (input: unknown) => unknown>();
  const events = new Map<string, (e: unknown) => void>();
  const calls: { method: string; params: unknown }[] = [];
  const api = {
    host: { call: async (method: string, params: unknown) => {
      calls.push({ method, params });
      const r = results[method];
      return typeof r === "function" ? r(params) : r;
    } },
    events: { on: (event: string, handler: (e: unknown) => void) => events.set(event, handler) },
    panels: { handle: (name: string, handler: (input: unknown) => unknown) => handlers.set(name, handler), post: () => {} },
    log: () => {},
  } as unknown as Orca;
  return { api, calls, request: (name: string, input?: unknown) => handlers.get(name)!(input), emit: (e: unknown) => events.get("agent.status.changed")!(e) };
}

test("the first board after a start is whole, open goes only where Orca shows the terminal now, and seen outlives the worker", async t => {
  const { dir, put } = folder(t);
  const f = file(1);
  put(f.instance + ".json", f);
  const here = { terminalId: "t1", title: "s1", agent: "claude", state: "working", stateStartedAt: 1, sessionId: f.session.id };
  let agents: unknown[] = [here];
  const results = {
    "workspace.list": { workspaces: [{ id: "w1", name: "w", project: "proj", status: { terminalCount: 1 } }] },
    "agents.list": () => ({ agents }),
    "terminal.focus": () => ({ focused: true }),
  };
  const key = "i:" + f.instance;
  const first = worker({ home: dir, claude: async () => [] });
  t.after(first.deactivate);
  const o = orca(results);
  await first.activate(o.api);
  const board = await o.request("board") as Board;
  assert.deepEqual(board.parties.map(p => [p.key, p.opens, p.live]), [[key, true, true]]);

  agents = [];
  assert.deepEqual(await o.request("open", key), { focused: false });
  agents = [here];
  o.emit({ workspaceId: "w1", workspaceListId: "w1" });
  await new Promise(r => setTimeout(r, 300));
  assert.deepEqual(await o.request("open", key), { focused: true });
  assert.deepEqual(await o.request("open", "t:elsewhere"), { focused: false });
  assert.throws(() => o.request("act", { act: "introduce", on: key }), { code: "invalid_params" });
  assert.deepEqual(o.request("withdraw", "nobody's id"), { withdrawn: false });
  assert.deepEqual(o.calls.filter(c => c.method === "terminal.focus").map(c => c.params), [{ terminalId: "t1" }]);
  await o.request("seen", 1234);
  first.deactivate();

  const second = worker({ home: dir, claude: async () => [] });
  t.after(second.deactivate);
  const o2 = orca(results);
  await second.activate(o2.api);
  const next = await o2.request("board") as Board;
  assert.equal(next.seen, 1234);
  assert.ok(next.revision > board.revision);
  assert.deepEqual(next.parties.map(p => p.key), [key]);
});

test("an agent in a workspace newer than the last full list shows at its first event, not after the next full list", async t => {
  const { dir } = folder(t);
  let workspaces = [{ id: "w1", name: "w", project: "proj", status: { terminalCount: 1 } }];
  const agents: Record<string, unknown[]> = { w1: [], w2: [{ terminalId: "t2", title: "new", agent: "codex", state: "working", stateStartedAt: 1, sessionId: null }] };
  const w = worker({ home: dir, claude: async () => [] });
  t.after(w.deactivate);
  const o = orca({ "workspace.list": () => ({ workspaces }), "agents.list": (p: { workspaceId: string }) => ({ agents: agents[p.workspaceId] ?? [] }) });
  await w.activate(o.api);
  assert.deepEqual((await o.request("board") as Board).parties, []);
  workspaces = [...workspaces, { id: "w2", name: "w2", project: "proj2", status: { terminalCount: 1 } }];
  o.emit({ workspaceId: "w2" });
  await new Promise(r => setTimeout(r, 300));
  assert.deepEqual((await o.request("board") as Board).parties.map(p => p.key), ["t:t2"]);
});
