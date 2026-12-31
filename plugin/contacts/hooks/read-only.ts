import type { EngineInterface } from "claude-code";
import { SECRET_PATH } from "./secret-files";

const STAT_MS = 8000;

/** Whether Read may open this path while a turn answers a message: a file inside the session's folder, away from secrets. */
export async function readable($: EngineInterface, path: unknown) {
  // Read expands ~ and trims spaces, so it would open another file than the one checked here.
  if (typeof path !== "string" || path !== path.trim() || path.startsWith("~")) return false;
  const find = (name: string) => bounded($, $.fs.stat(name, { resolve: true })).catch(() => undefined);
  const [root, file] = await Promise.all([$.session.cwd().then(find), find(path)]);
  const base = root?.realPath, real = file?.realPath;
  return !!base && !!real?.startsWith(base + "/") && !SECRET_PATH.test(real.slice(base.length)) && !SECRET_PATH.test(path);
}

async function bounded<T>($: EngineInterface, task: Promise<T>) {
  let expire!: () => void;
  const late = new Promise<never>((_, reject) => { expire = () => reject(new Error("Host read timed out")); });
  const timer = $.clock.after(STAT_MS, expire);
  try { return await Promise.race([task, late]); }
  finally { timer.cancel(); }
}
