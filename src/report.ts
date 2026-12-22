import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { SHIPGANG_HOME } from "./config.ts";
import { redact } from "./redaction.ts";

export const REPORT_LIMIT = 1_048_576;
const INSTANCE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PRIVATE = 0o700;
const LEGACY = 0o755;
const FILE = 0o600;
const MASK = 0o7777;

function directory(path: string, home = false) {
  if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: PRIVATE, recursive: true });
  const info = lstatSync(path, { bigint: true });
  const mode = Number(info.mode) & MASK;
  if (!info.isDirectory() || info.uid !== BigInt(process.geteuid!()) || (mode !== PRIVATE && !(home && mode === LEGACY))) {
    throw new Error("Unsafe report directory");
  }
  return info;
}

export function saveReport(instance: string, answer: string) {
  if (!INSTANCE.test(instance) || answer.length > REPORT_LIMIT) throw new Error("Invalid report");
  const text = redact(answer.toWellFormed());
  if (!text.trim()) throw new Error("Empty report");
  if (SHIPGANG_HOME.split("/").includes("..")) throw new Error("Ambiguous report home");
  const home = resolve(SHIPGANG_HOME);
  const parent = dirname(home);
  const canonical = realpathSync.native(parent);
  if (canonical !== parent && !(process.platform === "darwin" && /^\/(tmp|var)(\/|$)/.test(parent) && canonical === "/private" + parent)) {
    throw new Error("Symlinked report home");
  }
  const root = directory(home, true);
  const dir = join(home, "reports");
  const original = directory(dir);
  const path = join(dir, instance + ".md");
  const stage = join(dir, "." + randomUUID());
  const fd = openSync(stage, "wx", FILE);
  try {
    const file = fstatSync(fd, { bigint: true });
    const verify = () => {
      const base = lstatSync(home, { bigint: true });
      const current = lstatSync(dir, { bigint: true });
      const target = lstatSync(stage, { bigint: true });
      if (base.dev !== root.dev || base.ino !== root.ino || base.mode !== root.mode
        || current.dev !== original.dev || current.ino !== original.ino || current.mode !== original.mode
        || target.dev !== file.dev || target.ino !== file.ino || !target.isFile() || target.nlink !== 1n
        || (Number(target.mode) & MASK) !== FILE || target.uid !== original.uid) throw new Error("Report storage changed");
    };
    verify();
    writeFileSync(fd, text);
    fsyncSync(fd);
    verify();
    // Unlike rename, link cannot clobber an existing report or follow its symlink.
    linkSync(stage, path);
  } finally {
    try { closeSync(fd); } finally { unlinkSync(stage); }
  }
  return path;
}
