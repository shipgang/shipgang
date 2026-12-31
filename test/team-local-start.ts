// Opt-in, outside npm test: starts and closes one worker with the installed CLI and this OS account; no prompt is sent.
// Startup may still use the account, the network and plugins.
//   node test/team-local-start.ts --use-local-profile grok   (or agy, muse)
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { TeamPool } from "../plugin/types/index.d.ts";
import { setup } from "./team-fixture.ts";

const [flag, agent, ...extra] = process.argv.slice(2);
if (flag !== "--use-local-profile" || !["grok", "agy", "muse"].includes(agent) || extra.length) {
  throw new Error("Requires explicit --use-local-profile grok|agy|muse. Starts a real CLI; no task or prompt.");
}

test(agent + " · native profile · signed startup and close only", { timeout: 180_000 }, async t => {
  const { connect, home, cwd } = setup(t);
  assert.ok(isAbsolute(homedir()) && homedir() !== home);
  // Keep pane intents and the board disposable. Only the selected CLI uses the OS account's home.
  const env = { HOME: homedir(), TMPDIR: home, ...(agent === "agy" && { AGY_CLI_DISABLE_AUTO_UPDATE: "true" }) };
  writeFileSync(join(home, "test-agents.json"), JSON.stringify({ agents: { [agent]: { env, ...(agent === "grok" && { defaultSandbox: "read-only" }) } } }));
  const a = await connect();
  await a.control({ op: "create", board: "smoke", cwd });
  const pool = async (): Promise<TeamPool> => (await a.call("team_view", { tab: "workers" })).pool;
  const { launch } = await pool();
  const { instance } = await a.control({ ...await a.ref(), op: "start_worker", agent, launch, mcp: true });
  try {
    const limit = Date.now() + 150_000;
    let worker = (await pool()).rows[0];
    while (worker.state === "starting" && Date.now() < limit) {
      await delay(400);
      worker = (await pool()).rows[0];
    }
    assert.ok(worker.instance === instance && worker.agent === agent);
    assert.equal(worker.state, "idle", worker.reason ?? "Native worker not idle");
    assert.equal(worker.sandbox, agent === "grok" ? "read-only" : undefined);
    assert.ok(!worker.task && !worker.promptId && !worker.pending);
    t.diagnostic("Idle · Team tools: " + (worker.mcp ?? "off") + " · no task sent");
  } finally {
    await a.control({ ...await a.ref(), op: "close_worker", instance });
  }
  assert.equal((await pool()).rows.length, 0);
  assert.equal(readdirSync(cwd).length, 0);
});
