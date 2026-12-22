import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cli, fixture, marker } from "./relay-fixture.ts";

// Node 22 applies the CLI timeout to the file, including the real 20-second transport deadline.
test("real relay deadlines before and after handoff never retry or leave a FIFO", { timeout: 35_000 }, async t => {
  await Promise.all([false, true].map(async receive => {
    const { home, env, args, fake, dir } = await fixture(t);
    const file = join(home, "attempts");
    const take = 'require("node:child_process").execFileSync(process.execPath, [' + JSON.stringify(cli) + ', "read", process.env.SHIPGANG_HANDOFF]);';
    fake([
      'const record = phase => require("node:fs").appendFileSync(' + JSON.stringify(file) + ', phase);',
      'record("start");',
      receive ? take + ' record("read");' : '',
      'setTimeout(() => process.exit(2), 30000);',
    ].join("\n"));
    const caller = spawn(process.execPath, args, { env, timeout: 28_000 });
    let output = "";
    caller.stdout.on("data", data => { output += data; });
    caller.stdin.end(marker);
    const [status, signal] = await once(caller, "close");
    assert.equal(status, 1, signal ?? output);
    assert.deepEqual(JSON.parse(output), { state: "unknown" });
    assert.equal(readFileSync(file, "utf8"), receive ? "startread" : "start");
    assert.deepEqual(readdirSync(dir).filter(n => n.endsWith(".fifo")), []);
  }));
});
