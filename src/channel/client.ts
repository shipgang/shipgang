import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { CHANNEL_DIR, NAME, UUID } from "../../shared/channel.ts";
import { endpoint } from "../platform/ipc.ts";
import { record, type Ask, type Target } from "./questions.ts";
import { askOnce } from "./local.ts";
import { advertise } from "./offers.ts";
import { call, fingerprint, pathFor } from "./wire.ts";

export class SelectionError extends Error {}

export function createChannel(app: string, alias: string) {
  if (!NAME.test(app) || !NAME.test(alias)) throw new Error("Invalid app or alias");
  const key = randomUUID();
  const code = fingerprint(app, key);
  let requested = false;
  let binding: { target: Target; identity: string; path: string } | undefined;
  async function session() {
    const path = pathFor(join(homedir(), CHANNEL_DIR), code);
    const identity = binding?.identity ?? endpoint(path);
    const data = await call(path, identity, key, { op: "session" });
    if (!record(data) || data.alias !== alias || typeof data.sessionId !== "string" || !UUID.test(data.sessionId)
      || typeof data.instanceId !== "string" || !UUID.test(data.instanceId)) throw new SelectionError("Wrong session");
    if (binding && (binding.target.instanceId !== data.instanceId || binding.target.sessionId !== data.sessionId
      || binding.identity !== identity)) throw new Error("Session changed");
    binding = { target: { alias, sessionId: data.sessionId, instanceId: data.instanceId }, identity, path };
    return { ...binding.target };
  }
  async function request(op: string, params: Partial<Ask>) {
    if (!binding) throw new SelectionError("Select a paired session first");
    const { target, identity, path } = binding;
    return call(path, identity, key, { ...params, op, instanceId: target.instanceId }, op === "wait");
  }
  return {
    pair: "/shipgang share " + alias + " --interactive --app " + app + " " + code,
    async requestPairing() {
      if (binding || requested) throw new SelectionError("Create a new client for a fresh pairing request");
      requested = true;
      return advertise(join(homedir(), CHANNEL_DIR), app, alias, code);
    },
    session,
    // Mount on a trusted paired backend. Credentials never go into the Claude request.
    withAuth<T>(authorize: (context: T, target: Readonly<Target>, text: string) => boolean | Promise<boolean>) {
      return async (context: T, text: string) => {
        if (!binding) throw new SelectionError("Select a paired session first");
        if (typeof text !== "string" || await authorize(context, { ...binding.target }, text) !== true) return { error: "denied" };
        return askOnce(input => request("ask", input), requestId => request("wait", { requestId }), text);
      };
    },
    async ask(to: string, input: Ask) {
      if (!binding || (to !== "@" + alias && to !== binding.target.sessionId)) throw new SelectionError("Select the paired session");
      return request("ask", { ...input, text: input.text.replaceAll("\r\n", "\n") });
    },
    get: (requestId: string) => request("get", { requestId }),
    wait: (requestId: string) => request("wait", { requestId }),
    cancel: (requestId: string) => request("cancel", { requestId }),
  };
}
