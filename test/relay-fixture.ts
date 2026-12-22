import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { registerEndpoint } from "../src/messaging/registry.ts";

export const cli = fileURLToPath(new URL("../src/message.ts", import.meta.url));
export const marker = "synthetic-private-body";

export async function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "fifo-"));
  const dir = join(home, ".shipgang-peers");
  const socketPath = join(home, "peer");
  const server = createServer(() => assert.fail("no endpoint probes"));
  t.after(() => {
    server.close();
    rmSync(home, { recursive: true, force: true });
  });
  server.listen(socketPath);
  await once(server, "listening");
  chmodSync(socketPath, 0o600);
  const sessionId = randomUUID();
  const { address } = await registerEndpoint(dir, { sessionId, socketPath });
  const env = { HOME: home, PATH: home };
  const args = [cli, "relay", "--experimental", address];
  function fake(script: string) {
    writeFileSync(join(home, "claude"), "#!" + process.execPath + "\n" + script, { mode: 0o700 });
  }
  function fifo(ticket: string = randomUUID()) {
    const path = join(dir, ticket + ".fifo");
    execFileSync("/usr/bin/mkfifo", ["-m", "600", path]);
    return { path, ticket };
  }
  return { home, dir, env, args, fake, fifo, address, sessionId };
}
