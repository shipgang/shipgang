import type { EngineInterface } from "claude-code";
import { UUID } from "../shared/channel";
import { validName } from "./channel-tools";

// Consent to manually reviewed replies must not authorize automatic replies.
const KEY = "local-terminal-v2";
const choice = { plugin: "shipgang", key: "localChoice" } as const;
const EPOCH_MS = 1000;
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

export async function sessionChoice($: EngineInterface, sessionId: string, alias = "", stopped?: true) {
  const result = await $.state.set(choice, { sessionId, alias, ...stopped && { stopped } }, { lasts: "transcript" });
  if (!result.isSet) throw new Error("Session choice not saved");
}

// Stop here holds for the session, also for a name it took on purpose, until the person starts sharing in it again.
export async function stoppedHere($: EngineInterface, sessionId: string) {
  const held = (await $.state.get(choice)).value;
  return held?.sessionId === sessionId && held.stopped === true;
}

// Local is on for this account and can run in this session.
export async function localHere($: EngineInterface) {
  const saved = await $.store.get(KEY);
  if (typeof saved !== "string" || !UUID.test(saved)) return;
  const [info, legacy] = await Promise.all([$.session.info(), $.state.get({ plugin: "shipgang", key: "share" })]);
  if (info.isHosted !== false || info.isWorkspaceRemote || legacy.value?.value) return;
  const pref = await preference($);
  if (pref.automatic && pref.epoch === saved) return pref;
}

export async function automaticLocal($: EngineInterface, expected: string | undefined, named: () => Promise<string[]>, here?: Preference) {
  const [sessionId, held] = await Promise.all([$.session.id(), $.state.get(choice)]);
  if (!UUID.test(sessionId) || expected && expected !== sessionId) return;
  const pref = here ?? await localHere($);
  if (!pref) return;
  // The name chosen on the page for this session, empty once stopped here; otherwise the session's own.
  const names = held.value?.sessionId === sessionId ? [held.value.alias] : await named();
  if (names.length && names.every(validName)) return { sessionId, names, pref };
}
