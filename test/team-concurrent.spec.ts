import { test } from "node:test";
import { teamPool } from "./team-pool.ts";

for (const mcp of [false, true]) test("twelve concurrent Team runs isolate questions, evidence and teardown · tools " + mcp, async t => {
  const pool = await teamPool(t, mcp);
  await pool.round();
  await pool.teardown();
});
