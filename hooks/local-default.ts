import type { EngineInterface } from "claude-code";
import { NAME, UUID } from "../shared/channel";

const KEY = "local-terminal-v1";
const choice = { plugin: "shipgang", key: "localChoice" } as const;
const EPOCH_MS = 1000;
const SHORT_ID = 8;
export const localName = (id: string) => "session-" + id.slice(0, SHORT_ID);
export type Preference = { epoch: string; automatic: boolean; version: number };

async function generation($: EngineInterface, revoke?: string) {
  const cwd = $.plugin.root;
  const action = revoke ? ["stop-local", revoke] : ["local-epoch"];
  const result = await $.process.run(["node", cwd + "/dist/channel.mjs", ...action], { cwd, timeoutMs: EPOCH_MS });
  if (result.exitCode !== 0 || result.isStdoutTruncated) throw new Error("Local setting unavailable");
  const epoch = JSON.parse(result.stdout);
  if (typeof epoch !== "string" || !UUID.test(epoch) || epoch === revoke) throw new Error("Invalid Local generation");
  return epoch;
}

export async function preference($: EngineInterface): Promise<Preference> {
  const [epoch, saved] = await Promise.all([generation($), $.store.get(KEY, { isVersioned: true })]);
  return { epoch, version: saved.version, automatic: saved.value === epoch };
}

export async function rememberLocal($: EngineInterface, pref: Preference) {
  if (await generation($) !== pref.epoch) return false;
  const result = await $.store.set(KEY, pref.epoch, { ifVersion: pref.version });
  return result.isSet && await generation($) === pref.epoch;
}

export async function stopAllLocal($: EngineInterface, pref: Preference) {
  // Rotate first: even a concurrent or interrupted store write can only retain a dead generation.
  await generation($, pref.epoch);
  await $.store.delete(KEY, { ifVersion: pref.version }).catch(() => {});
}

// The transcript is editable, so consent lives in the store. Stop all Local rotates the epoch and voids it.
const autoKey = (sessionId: string) => "auto-reply:" + sessionId;
export async function savedAuto($: EngineInterface, sessionId: string, epoch: string) {
  return await $.store.get(autoKey(sessionId)) === epoch;
}

export async function saveAuto($: EngineInterface, sessionId: string, epoch?: string) {
  if (epoch) await $.store.set(autoKey(sessionId), epoch);
  else await $.store.delete(autoKey(sessionId));
}

export async function sessionChoice($: EngineInterface, sessionId: string, alias = "") {
  const result = await $.state.set(choice, { sessionId, alias }, { lasts: "transcript" });
  if (!result.isSet) throw new Error("Session choice not saved");
}

export async function automaticLocal($: EngineInterface, expected?: string) {
  const saved = await $.store.get(KEY);
  if (typeof saved !== "string" || !UUID.test(saved)) return;
  const [info, sessionId, held, legacy] = await Promise.all([$.session.info(), $.session.id(), $.state.get(choice),
    $.state.get({ plugin: "shipgang", key: "share" })]);
  if (info.isHosted !== false || info.isWorkspaceRemote || !UUID.test(sessionId) || expected && expected !== sessionId
    || legacy.value?.value) return;
  const alias = held.value?.sessionId === sessionId ? held.value.alias : localName(sessionId);
  if (!alias || !NAME.test(alias)) return;
  const pref = await preference($);
  if (pref.automatic && pref.epoch === saved) return { sessionId, alias, pref };
}
