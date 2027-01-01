// The membership and join files through the SDK's own checks, so the plugin refuses and repairs what the SDK's apps do.
import { createSecret, pinHash, readJoinFile, readSecret, relayPath, writeSecret } from "../../sdk/src/local-files.ts";
import { isRecord } from "../../sdk/src/protocol.ts";

type Answer = { file?: string; text?: string; error?: string };
const message = (e: unknown) => e instanceof Error ? e.message : String(e);

export async function secret(input: unknown): Promise<Answer> {
  if (!isRecord(input)) throw new Error("Invalid input");
  const { op, text } = input;
  if (op === "join" && typeof input.file === "string") return readJoinFile(input.file).then(t => ({ text: t ?? "" }), e => ({ error: message(e) }));
  if (typeof input.dir !== "string" || typeof input.pin !== "string") throw new Error("Invalid input");
  const file = relayPath(input.dir, await pinHash(input.pin));
  try {
    if (op === "check") return { file, text: await readSecret(file) };
    if (typeof text !== "string") throw new Error("Invalid input");
    if (op === "create") return { file, text: await createSecret(file, text) };
    if (op === "replace") return await writeSecret(file, text), { file };
  } catch (e) {
    return { file, error: message(e) };
  }
  throw new Error("Invalid command");
}
