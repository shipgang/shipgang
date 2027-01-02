import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { pairingCLIs } from "../../plugin/shared/auto-connect.ts";
import { CODE, UUID } from "../../plugin/shared/channel.ts";
import { isRecord } from "../../sdk/src/protocol.ts";
import { LiveError, validText } from "./rendezvous.ts";

export const vendors = pairingCLIs;
export type Target = { cli: string; id: string; route: "orca" | "queue" | "muse"; pin: string };
export type Candidate = Target & { name: string; mapped?: boolean; blocked?: boolean; noSender?: boolean };
const MAX_TITLE = 200;
const MAX_OUTPUT = 4_194_304;
const TIMEOUT = 4000;
export const label = (value: unknown) => validText(value) && value.length <= MAX_TITLE && !value.includes("\n") ? value.trim() : "Untitled";
export const changed = () => new LiveError("Session changed or not ready. Refresh and select again.");
export function target(value: unknown): Target {
  if (!isRecord(value) || typeof value.cli !== "string" || !vendors.includes(value.cli) || typeof value.id !== "string" || !UUID.test(value.id)
    || typeof value.pin !== "string" || !CODE.test(value.pin) || !(value.route === "orca" || value.route === "muse" && value.cli === "muse"
      || value.route === "queue" && value.cli === "codex")) throw changed();
  return { cli: value.cli, id: value.id, route: value.route, pin: value.pin };
}
export function selected<T extends Candidate>(list: T[], to: Target) {
  const rows = list.filter(r => r.cli === to.cli && r.route === to.route && r.id === to.id);
  if (rows.length !== 1 || rows[0].pin !== to.pin || rows[0].blocked) throw changed();
  return rows[0];
}

// Never resolve a workspace binary or inherit remote selectors, shell startup or provider credentials.
export function localCommand(tool: "muse" | "orca", args: string[], text = "") {
  const home = homedir();
  const binary = tool === "orca" ? process.env.SHIPGANG_ORCA ?? "/Applications/Orca.app/Contents/Resources/bin/orca"
    : process.env.SHIPGANG_MUSE ?? join(home, ".local", "bin", "muse");
  if (!isAbsolute(binary)) throw new LiveError("Use an absolute CLI path");
  const env = { HOME: home, PATH: "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin", LANG: "en_US.UTF-8",
    ...(tool === "orca" && { ORCA_TERMINAL_HANDLE: process.env.ORCA_TERMINAL_HANDLE }) };
  return new Promise<unknown>((resolve, reject) => {
    const child = execFile(binary, args, { cwd: home, env, timeout: TIMEOUT, killSignal: "SIGKILL", maxBuffer: MAX_OUTPUT }, (error, out) => {
      try {
        const response = JSON.parse(out);
        if (tool === "orca" && response.ok === false) {
          const failure = response.error;
          const applied = failure?.data?.effectsApplied ?? failure?.effectsApplied;
          if (applied === false || (applied === undefined && failure?.code === "invalid_argument")) {
            return reject(args[0] === "orchestration" ? new LiveError("Orca rejected the request · use Pair by copy") : changed());
          }
        }
        if (!error) return resolve(response);
        if (tool === "muse" && response.status === "target_gone") return reject(changed());
      } catch { /* Output may be truncated after dispatch. */ }
      reject(error ?? new Error("Invalid CLI response"));
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(text);
  });
}
