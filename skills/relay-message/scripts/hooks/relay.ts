import type { EngineInterface, Register } from "claude-code";

const TIMEOUT_MS = 4000;
const NAME = "shipgang-relay";
let ticket = "";
let outgoing: { address: string; text: string; checked: boolean } | undefined;

async function helper($: EngineInterface, action: "read" | "check", id: string) {
  const root = $.plugin.root;
  const result = await $.process.run(["node", root + "/message.mjs", action, id], { cwd: root, timeoutMs: TIMEOUT_MS });
  if (result.exitCode || result.isStdoutTruncated) throw new Error("Handoff unavailable");
  return JSON.parse(result.stdout);
}

export const register: Register = on => {
  on("session.start", async ($, e, next) => {
    if (!e.isInteractive) ticket = await $.env.get("SHIPGANG_HANDOFF") || "";
    if (ticket) await $.command.register({ name: "shipgang-handoff", description: "Deliver one external message" });
    return next(e);
  });

  // The engine resolves the session ID before this hook. Reject a different live instance.
  on("session.send", async ($, e, next) => {
    if (e.origin.kind !== "plugin" || e.origin.name !== NAME) return next(e);
    const request = outgoing;
    if (request && !request.checked && e.text === request.text) {
      const target = await helper($, "check", request.address).catch(() => null);
      if (target && e.to === "uds:" + target.socketPath) {
        request.checked = true;
        return next(e);
      }
    }
    return { isDelivered: false, reason: "Handoff binding unavailable" };
  }).catch((_, e, next) => next.called ? next(e) : { isDelivered: false, reason: "Handoff guard failed" });

  on("command.run", { command: "shipgang-handoff" }, async ($, e) => {
    const id = ticket;
    ticket = "";
    try {
      if (!id || e.args || e.origin.kind !== "sdk") throw new Error("Missing ticket");
      const { sessionId, address, text, receipt } = await helper($, "read", id);
      outgoing = { address, text, checked: false };
      const result = await $.session.send({ to: { sessionId }, text });
      if (result.isDelivered && !outgoing.checked) throw new Error("Unconfirmed");
      return { text: receipt + (result.isDelivered ? ":queued" : ":refused") };
    } catch { return { text: "Handoff unconfirmed", exitCode: 1 }; }
    finally { outgoing = undefined; }
  });
};
