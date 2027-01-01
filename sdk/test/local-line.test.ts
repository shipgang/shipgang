import { test } from "node:test";
import assert from "node:assert/strict";
import type { Socket } from "node:net";
import { PassThrough } from "node:stream";
import { readLine, writeLine } from "../src/local-line.ts";

// wire.ts frames through these with a shorter limit than a socket's.
test("readLine and writeLine hold a line to the limit they are given", async () => {
  const incoming = new PassThrough();
  const read = readLine(incoming, 32);
  incoming.write("x".repeat(33) + "\n");
  assert.deepEqual(await read, { fault: "large" });
  const out = new PassThrough() as unknown as Socket;
  assert.equal(writeLine(out, { a: "x".repeat(40) }, 32), false);
  assert.equal(writeLine(out, { a: "x" }, 32), true);
});
