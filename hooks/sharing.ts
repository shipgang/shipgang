import { atom, read, update, type EngineInterface } from "claude-code";
import type { Share } from "../types";

// Leave headroom for the host's session.end deadline.
const TIMEOUT_MS = 1000;
const ALIAS = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const ADDRESS = /^claude:[0-9a-f-]{36}#[0-9a-f-]{36}$/i;
const active = atom({ plugin: "shipgang", key: "share" } as const, null as Share | null, { shape: "share-1" });
type TrackedShare = Share & { attemptId?: string };
let pending: Promise<string> | undefined;

async function helper($: EngineInterface, action: "register" | "revoke" | "revoke-own", stdin: string) {
  const root = $.plugin.root;
  const result = await $.process.run(["node", root + "/skills/relay-message/scripts/message.mjs", action], {
    cwd: root, stdin, timeoutMs: TIMEOUT_MS,
  });
  if (result.exitCode !== 0 || result.isStdoutTruncated) throw new Error("Registry unavailable");
  return JSON.parse(result.stdout);
}

async function own($: EngineInterface): Promise<Share> {
  const sessionId = await $.session.id();
  const socketPath = (await $.env.get("CLAUDE_CODE_MESSAGING_SOCKET"))?.replace(/^uds:/, "");
  if (!socketPath?.startsWith("/")) throw new Error("Missing inbox");
  return { sessionId, socketPath };
}

async function revoke($: EngineInterface, target: TrackedShare) {
  if (!target.attemptId && !target.address) throw new Error("Unknown share instance");
  const result = target.attemptId ? await helper($, "revoke-own", JSON.stringify(target))
    : await helper($, "revoke", target.address!);
  if (typeof result.removed !== "boolean") throw new Error("Revoke not confirmed");
  await update($, active, () => null);
  return result.removed;
}

async function change($: EngineInterface, alias?: string) {
  const previous: TrackedShare | null = await read($, active);
  if (alias === undefined) {
    if (!previous) return "No tracked share. Check the registry before assuming sharing is off. A session shared with your other machines is turned off by its tick on the Machines page (/shipgang machines).";
    return await revoke($, previous) ? "External relay sharing off."
      : "No matching share. Check the registry for other instances.";
  }
  if (!ALIAS.test(alias)) return "Usage: /shipgang share <alias> · letters, digits, dots, underscores and hyphens";
  const binding = await own($);
  let addressBefore = previous?.address;
  if (previous && (previous.attemptId || previous.sessionId !== binding.sessionId || previous.socketPath !== binding.socketPath)) {
    await revoke($, previous);
    addressBefore = undefined;
  }
  // Alias updates can fail either side of publication. Keep both exact cleanup identities until confirmed.
  const attemptId = crypto.randomUUID();
  const tracked = { ...binding, attemptId, ...(addressBefore ? { address: addressBefore } : {}) };
  await update($, active, () => tracked);
  const { address } = await helper($, "register", JSON.stringify({ ...binding, attemptId, alias }));
  if (!ADDRESS.test(address) || !address.startsWith("claude:" + binding.sessionId + "#")) throw new Error("Binding not confirmed");
  await update($, active, () => ({ ...binding, address }));
  return "Shared @" + alias + " with experimental relay senders · native inbound policy still applies. /shipgang unshare to stop.\n" + address;
}

export async function sharing($: EngineInterface, alias?: string) {
  if (pending && alias !== undefined) return "Share update in progress. Try again.";
  const previous = pending;
  const work = previous ? previous.then(() => change($, alias), () => change($, alias)) : change($, alias);
  pending = work;
  try { return await work; }
  catch { return "Share update not confirmed. Check the local inbox and registry before retrying."; }
  finally { if (pending === work) pending = undefined; }
}

export async function endShare($: EngineInterface) {
  if (pending || await read($, active)) await sharing($);
}
