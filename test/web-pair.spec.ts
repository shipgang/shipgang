import assert from "node:assert/strict";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { OrcaHost, type Orca } from "../orca/host.ts";
import { openBoard } from "../src/board/board.ts";
import { resolveIds, terminals } from "../src/channel/bootstrap.ts";
import { orcaRoster } from "../src/channel/orca-roster.ts";
import { takeRequest } from "../src/live/requests.ts";
import { webHost } from "../src/web/orca.ts";
import { file, folder, uuid } from "./board-fixture.ts";

function identities(home: string, rows: string[][]) {
  const folder = join(home, process.platform === "darwin" ? "Library/Application Support" : ".config", "Orca/agent-hooks");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, "agent-identities.db");
  const db = new DatabaseSync(path);
  try {
    db.exec("CREATE TABLE provider_links(execution_host, wsl_distro, agent, provider_session_id, locator, orca_session_id)");
    const insert = db.prepare("INSERT INTO provider_links VALUES ('local','',?,?,'',?)");
    for (const row of rows) insert.run(...row);
  } finally { db.close(); }
  chmodSync(path, 0o600);
}

function roster(names: string[]) {
  const slots = names.map((_, i) => ({ worktreeId: "checkout", tabId: "tab", leafId: uuid(10 + i), connected: true,
    handle: "term_" + uuid(20 + i), executionHostId: "local", verdict: "live" }));
  const agents = names.map((agentType, i) => ({ agentType, orcaSessionId: agentType === "grok" ? "grok_" + uuid(30 + i).replaceAll("-", "_") : uuid(30 + i), address: i % 2 ? undefined : slots[i].handle,
    hasLivePty: true, state: "done", paneKey: "tab:" + slots[i].leafId, conversationName: "same title" }));
  const tree = { worktreeId: "checkout", hostId: "local", agents };
  const run = async (args: string[]) => ({ ok: true, _meta: { runtimeId: "one" },
    result: args[0] === "worktree" ? { worktrees: [tree] } : { terminals: slots } });
  return { run, slots, agents };
}

test("both doors request the provider conversation that the invitation scan finds, even without a worktree address", async t => {
  const { dir, live, put } = folder(t);
  const f = file(1, { takes: true });
  put(f.instance + ".json", f);
  const names = ["codex", "grok", "muse", "antigravity", "opencode2", "claude", "pi"];
  const { run, slots, agents } = roster(names);
  const ids = names.map((agent, i) => agent === "claude" ? f.session.id : uuid(50 + i));
  identities(dir, agents.map((a, i) => [a.agentType, ids[i], a.orcaSessionId]));
  const web = webHost(run, dir);
  const prepare = t.mock.method(DatabaseSync.prototype, "prepare");
  const rows = await web.agents();
  assert.deepEqual(rows.map(r => r.sessionId), ids);
  assert.equal(prepare.mock.callCount(), 1);
  prepare.mock.restore();
  const scanned = await resolveIds(terminals(await orcaRoster(run)), dir);
  assert.deepEqual(scanned.map(r => r.cli), ["codex", "grok", "muse", "agy", "opencode"]);
  assert.ok(scanned.every((r, i) => r.mapped && r.address === slots[i].handle && r.id === ids[i]));
  const panel = new OrcaHost({
    host: { call: async (method: string) => method === "workspace.list" ? { workspaces: [{ id: "checkout", name: "checkout" }] }
      : { agents: names.map((agent, i) => ({ agent, terminalId: slots[i].handle, sessionId: ids[i], title: "same title", state: "done", stateStartedAt: 1 })) } },
    events: { on() {} },
  } as unknown as Orca);
  for (const host of [web, panel]) {
    const door = openBoard(host, { home: dir, claude: async () => [], changed() {} });
    t.after(door.close);
    const board = await door.board();
    assert.deepEqual(board.parties.filter(p => p.pairs).map(p => p.key).sort(), scanned.map(r => "t:" + r.address).sort());
    const on = "i:" + f.instance;
    for (const target of scanned) {
      door.act({ act: "pair", on, to: "t:" + target.address });
      const taken = takeRequest(live, f.instance);
      assert.ok(taken && "request" in taken && taken.request.act === "pair");
      assert.deepEqual([taken.request.cli, taken.request.conversation], [target.cli, target.id]);
    }
    assert.throws(() => door.act({ act: "pair", on, to: "t:" + slots[6].handle }), { code: "invalid_params" });
    door.close();
  }
});

test("no provider id is guessed from the title, an Orca id, a different agent or an ambiguous link", async t => {
  const { dir } = folder(t);
  const { run, agents } = roster(["grok", "codex", "antigravity", "opencode"]);
  identities(dir, [["codex", uuid(50), agents[0].orcaSessionId], ["codex", uuid(51), uuid(31)], ["codex", uuid(52), uuid(31)], ["opencode", "not-a-uuid", uuid(33)]]);
  const rows = await webHost(run, dir).agents();
  assert.equal(rows.length, 4);
  assert.ok(rows.every(r => r.opens && !r.sessionId));
});
