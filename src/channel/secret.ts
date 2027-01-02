// The membership and join files through the SDK's own checks, so the plugin refuses and repairs what the SDK's apps do.
import { createSecret, pinHash, readJoinFile, readSecret, relayPath, writeSecret } from "../../sdk/src/local-files.ts";
import { isRecord } from "../../sdk/src/protocol.ts";
import { answerSign, answerText, publicOf } from "../../sdk/src/invite.ts";
import { join } from "node:path";

type Answer = { file?: string; text?: string; error?: string };
const message = (e: unknown) => e instanceof Error ? e.message : String(e);

export async function secret(input: unknown): Promise<Answer> {
  if (!isRecord(input)) throw new Error("Invalid input");
  const { op, text } = input;
  if (op === "join" && typeof input.file === "string") return readJoinFile(input.file).then(t => ({ text: t ?? "" }), e => ({ error: message(e) }));
  if (typeof input.dir !== "string" || typeof input.pin !== "string") throw new Error("Invalid input");
  const file = relayPath(input.dir, await pinHash(input.pin));
  try {
    // Only the answers it words itself, so this key signs nothing a caller makes up; "key" gives the public key alone.
    if (op === "near") {
      const text = input.what === "key" ? "" : answerText(input.what, input.pin, input.member);
      const seed = (await readSecret(join(input.dir, "nearby.key")))?.trim() ?? "";
      if (text === undefined || !/^[\da-f]{64}$/.test(seed)) throw new Error(text === undefined ? "Invalid input" : "no nearby.key yet");
      return { text: JSON.stringify(text ? { key: publicOf(seed), sig: answerSign(seed, text) } : { key: publicOf(seed) }) };
    }
    if (op === "check") return { file, text: await readSecret(file) };
    if (typeof text !== "string") throw new Error("Invalid input");
    if (op === "create") return { file, text: await createSecret(file, text) };
    if (op === "replace") return await writeSecret(file, text), { file };
  } catch (e) {
    return { file, error: message(e) };
  }
  throw new Error("Invalid command");
}
