import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const PS_MS = 5000;
// ps prints start times to the second.
const START_SLACK_MS = 2000;

export function alive(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

const PS = ["/bin/ps", "/usr/bin/ps"];

// One ps for all: a reused pid belongs to a process that started later than the file says.
export async function startTimes(pids: number[]) {
  const ps = PS.find(p => existsSync(p));
  if (!ps || !pids.length) return new Map<number, number>();
  // A refused spawn can throw before the callback. A partial listing still identifies the pids it contains.
  const output = await new Promise<string>(resolve => {
    execFile(ps, ["-o", "pid=,lstart=", "-p", pids.join(",")], { env: { PATH: "/bin:/usr/bin", LC_ALL: "C", TZ: "UTC" }, timeout: PS_MS },
      (_, stdout) => resolve(stdout ?? ""));
  }).catch(() => "");
  return processStarts(output);
}

export function processStarts(output: string) {
  const starts = new Map<number, number>();
  for (const line of output.split("\n")) {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    // ps prints local time with no zone: asked for UTC, read as UTC, whatever TZ this process has.
    const at = m ? Date.parse(m[2]! + " GMT") : NaN;
    if (m && Number.isFinite(at)) starts.set(Number(m[1]), at);
  }
  return starts;
}

const PROC_START = 19;
/** When a process started, as the system recorded it: the same words each time, also after the clock was set. */
export async function startMark(pid: number): Promise<string | undefined> {
  if (process.platform === "linux") {
    // The name in brackets may hold spaces; the fields after it do not. ps would count from a boot time that moves with the clock.
    try { return readFileSync("/proc/" + pid + "/stat", "utf8").split(") ").at(-1)!.split(" ")[PROC_START]; } catch { return; }
  }
  const at = (await startTimes([pid])).get(pid);
  return at === undefined ? undefined : String(at);
}

export const sameStart = (a: number, b: number) => Math.abs(a - b) <= START_SLACK_MS;
