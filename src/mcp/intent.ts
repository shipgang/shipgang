import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PANEL_MODE_EXIT, PANEL_OWNER_EXIT } from "../../plugin/shared/helper-exit.ts";
import { isErrno } from "../platform/errno.ts";

type PaneAction = { session: string; revision: string; message: string; request?: string };
type IntentAction = PaneAction | { payload: string };
const TTL_MS = 15_000;
const MODE = 0o777;
const FILE = /^[a-f0-9]{64}$/;

export class PanelFault extends Error {
  readonly exitCode: number;
  constructor(exitCode: number) {
    super("Expected private pane directory");
    this.exitCode = exitCode;
  }
}

function directory(create: boolean) {
  const dir = join(homedir(), ".shipgang-panel");
  if (create) mkdirSync(dir, { mode: 0o700, recursive: true });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.geteuid!()) throw new PanelFault(PANEL_OWNER_EXIT);
  if ((stat.mode & MODE) !== 0o700) throw new PanelFault(PANEL_MODE_EXIT);
  return dir;
}

// Binding to the parent process means an MCP request alone cannot make a pane submission; the helper must run as a
// sibling of this server. That is no boundary within the OS account: a model's shell can exec the helper as a sibling
// too. Only the hook keeps the pane-only tools from the model, so a host that does not load the hook offers them.
function digest(action: IntentAction, nonce: string) {
  if ("payload" in action) {
    const fields = ["manager-v1", process.ppid, action.payload, nonce];
    return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
  }
  const { session, revision, message, request } = action;
  const fields = ["pane-v1", process.ppid, session, revision, request ?? null, message, nonce];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

export function issueIntent(action: IntentAction) {
  const dir = directory(true);
  const now = Date.now();
  for (const name of readdirSync(dir)) {
    if (!FILE.test(name)) continue;
    const path = join(dir, name);
    try {
      const stat = lstatSync(path);
      if (stat.isFile() && now - stat.ctimeMs > TTL_MS) unlinkSync(path);
    } catch (e) {
      if (!isErrno(e, "ENOENT")) throw e;
    }
  }
  const nonce = randomUUID();
  writeFileSync(join(dir, digest(action, nonce)), "", { mode: 0o600, flag: "wx" });
  return nonce;
}

export function consumeIntent(action: IntentAction, nonce: string) {
  try {
    const path = join(directory(false), digest(action, nonce));
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.uid !== process.geteuid!() || stat.nlink !== 1 || stat.size !== 0
      || (stat.mode & MODE) !== 0o600) return false;
    // Only the caller winning unlink may dispatch, even on concurrent replay.
    unlinkSync(path);
    const age = Date.now() - stat.ctimeMs;
    return age >= -1 && age <= TTL_MS;
  } catch { return false; }
}
