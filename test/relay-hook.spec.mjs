import assert from "node:assert/strict";
import { test } from "node:test";
import { register } from "../plugin/skills/relay-message/scripts/hooks/relay.ts";

const target = { address: "fixture#123", sessionId: "session-id", socketPath: "/fixture.sock" };
const request = { ...target, receipt: "nonce", text: "synthetic" };

// Exercise the shipped hooks together; the fake engine resolves the session ID before session.send.
async function fixture(options = {}) {
  const hooks = {};
  const fallback = {};
  register((event, ...args) => {
    hooks[event] = args.at(-1);
    return { catch(handler) { fallback[event] = handler; } };
  });
  let dispatches = 0;
  const $ = {
    env: { get: async () => "ticket" },
    command: { register: async () => {} },
    plugin: { root: "/fixture" },
    process: { run: async ([, , action, id]) => {
      if (action === "check" && options.revoked) throw new Error("revoked");
      assert.equal(id, action === "read" ? "ticket" : target.address);
      return { exitCode: 0, stdout: JSON.stringify(action === "read" ? request : target) };
    } },
    session: { send: async ({ to, text }) => {
      assert.deepEqual(to, { sessionId: target.sessionId });
      const event = {
        to: options.destination ?? "uds:" + target.socketPath, text: options.text ?? text,
        origin: { kind: "plugin", name: "shipgang-relay" },
      };
      if (options.guardFailed) {
        const next = Object.assign(() => { dispatches++; return { isDelivered: true }; }, { called: false });
        return fallback["session.send"]($, event, next);
      }
      return hooks["session.send"]($, event, async () => {
        dispatches++;
        if (options.disconnect) throw new Error("transport lost");
        return { isDelivered: !options.refused };
      });
    } },
  };
  await hooks["session.start"]($, { isInteractive: false }, async e => e);
  return {
    send: (kind = "sdk") => hooks["command.run"]($, { origin: { kind }, args: "" }),
    dispatches: () => dispatches,
  };
}

test("native handoff uses the pinned ID and consumes the ticket only once", async () => {
  const sender = await fixture();
  const [first, second] = await Promise.all([sender.send(), sender.send()]);
  assert.equal(first.text, "nonce:queued");
  assert.equal(second.exitCode, 1);
  assert.equal(sender.dispatches(), 1);
});

test("renamed socket, revoked endpoint, mutated message and wrong origin never dispatch", async () => {
  for (const options of [{ destination: "uds:/other.sock" }, { revoked: true }, { text: "other" }, { origin: "composer" }]) {
    const sender = await fixture(options);
    assert.doesNotMatch((await sender.send(options.origin)).text, /queued/);
    assert.equal(sender.dispatches(), 0);
  }
});

test("a host hook failure before binding verification refuses without invoking core", async () => {
  const sender = await fixture({ guardFailed: true });
  assert.equal((await sender.send()).text, "nonce:refused");
  assert.equal(sender.dispatches(), 0);
});

test("a native refusal differs from losing confirmation after dispatch; neither retries", async () => {
  const refused = await fixture({ refused: true });
  assert.equal((await refused.send()).text, "nonce:refused");
  assert.equal(refused.dispatches(), 1);
  const unknown = await fixture({ disconnect: true });
  assert.equal((await unknown.send()).exitCode, 1);
  assert.equal(unknown.dispatches(), 1);
});
