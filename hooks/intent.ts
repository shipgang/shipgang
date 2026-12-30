import type { EngineInterface } from "claude-code";
import { notVerified } from "../shared/helper-exit";

const INTENT_MS = 3000;

export async function intentFor($: EngineInterface, stdin: unknown) {
  const root = $.plugin.root;
  const proof = await $.process.run(["node", root + "/dist/intent.mjs"], {
    cwd: root, timeoutMs: INTENT_MS, stdin: JSON.stringify(stdin),
  }).catch(() => undefined);
  const intent = proof?.stdout.trim();
  if (!proof || proof.exitCode !== 0 || proof.isStdoutTruncated || !intent || !/^[a-f0-9-]{36}$/.test(intent)) {
    throw new Error(notVerified(proof?.exitCode));
  }
  return intent;
}
