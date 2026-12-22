import type { EngineInterface } from "claude-code";

const READ_MS = 8000;
const waiting = new Error("Waiting for the previous host read");
const timedOut = new Error("Host read timed out");
export function readIssue(error: unknown) {
  return error === waiting ? "waiting" : error === timedOut ? "timeout" : "unavailable";
}

// A timed-out host read is still live. Don't accumulate abandoned requests on every tick.
export function singleRead() {
  let pending = false;
  const run = async <T>(read: () => Promise<T>) => {
    if (pending) throw waiting;
    pending = true;
    try { return await read(); } finally { pending = false; }
  };
  run.pending = () => pending;
  return run;
}

const RECEIPT_MS = 165_000;

// Only bound the final receipt. A timeout cannot cancel a write or justify a retry.
export function deliveryReceipt<T>($: EngineInterface, receipt: Promise<T>) {
  return withDeadline($, receipt, RECEIPT_MS, new Error("Delivery unknown"));
}

export function readWithDeadline<T>($: EngineInterface, read: Promise<T>, timeoutMs = READ_MS) {
  return withDeadline($, read, timeoutMs, timedOut);
}

async function withDeadline<T>($: EngineInterface, task: Promise<T>, timeoutMs: number, failure: Error) {
  let expire!: () => void;
  const deadline = new Promise<never>((_, reject) => { expire = () => reject(failure); });
  const timer = $.clock.after(timeoutMs, expire);
  try { return await Promise.race([task, deadline]); }
  finally { timer.cancel(); }
}
