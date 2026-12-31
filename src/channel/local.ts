import { randomUUID } from "node:crypto";
import { LOCAL_APP, NAME, QUESTION_MS, UUID } from "../../plugin/shared/channel.ts";
import { listEndpoints } from "../messaging/registry.ts";
import { endpoint } from "../platform/ipc.ts";
import { outgoing, record, type Ask, type Limits, type Mode } from "./questions.ts";
import { call, fingerprint, pathFor } from "./wire.ts";

const OLD_TEXT = 4000;
const OLD_REPLY = 2000;

export async function askOnce(send: (ask: Ask) => Promise<unknown>, wait: (id: string) => Promise<unknown>, text: string, options: Pick<Ask, "mode" | "waitMs"> = {}) {
  const requestId = randomUUID();
  const receipt = await send({ text, threadId: "main", requestId, ...options });
  if (record(receipt) && receipt.state === "pending" && receipt.requestId === requestId) {
    // A lost wait is not proof the question failed. Never replay the turn.
    return wait(requestId).catch(() => ({ requestId, state: "unknown" }));
  }
  return receipt;
}

export function localSessions(dir: string) {
  async function sessions() {
    const result = [];
    for (const { alias, sessionId, instanceId } of await listEndpoints(dir)) {
      // Paired sessions never publish an alias in this registry.
      if (!alias || !NAME.test(alias)) continue;
      const path = pathFor(dir, fingerprint(LOCAL_APP, instanceId));
      try { result.push({ alias, sessionId, instanceId, path, identity: endpoint(path) }); }
      catch { /* The local listener may already have stopped. */ }
    }
    return result;
  }
  async function list() {
    return (await sessions()).map(({ alias, sessionId }) => ({ alias, sessionId }));
  }
  async function connect(name: string) {
    const matches = (await sessions()).filter(s => UUID.test(name) ? s.sessionId === name : s.alias === name.replace(/^@/, ""));
    if (matches.length !== 1) throw new Error(matches.length ? "Ambiguous session; use the full session ID" : "Local session not found");
    const { alias, sessionId, instanceId, path, identity } = matches[0];
    const client = randomUUID();
    // The registration ID is public. Access is restricted by the OS, not by a shared secret.
    const rpc = (data: object, wait = false) => call(path, identity, instanceId, { ...data, client }, wait);
    const target = await rpc({ op: "session" });
    if (!record(target) || target.sessionId !== sessionId || target.alias !== alias
      || typeof target.instanceId !== "string" || !UUID.test(target.instanceId)) throw new Error("Session changed");
    const instance = target.instanceId;
    const send = (input: Ask) => rpc({ ...outgoing(input), op: "ask", instanceId: instance });
    const wait = (requestId: string) => rpc({ op: "wait", requestId, instanceId: instance }, true);
    return {
      alias, sessionId, ask: (text: string, { mode, waitMs }: { mode?: Mode; waitMs?: number } = {}) => askOnce(send, wait, text, { mode, waitMs }), send, wait,
      /** "manual" only before 0.6.3, where the session's user could hold a reply for review. */
      async release() {
        const now = await rpc({ op: "session" });
        return record(now) && now.release === "auto" ? "auto" : "manual";
      },
      /** What this session accepts. Before 0.6.2 it doesn't say, and the old limits apply. */
      async limits(): Promise<Limits> {
        const now = await rpc({ op: "session" });
        return record(now) && record(now.limits) ? now.limits as Limits : { text: OLD_TEXT, reply: OLD_REPLY, waitMs: QUESTION_MS };
      },
      get: (requestId: string) => rpc({ op: "get", requestId, instanceId: instance }),
      cancel: (requestId: string) => rpc({ op: "cancel", requestId, instanceId: instance }),
    };
  }
  return { list, connect };
}
