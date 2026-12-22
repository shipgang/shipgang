import { existsSync } from "node:fs";

// Shift only the disposable owner's elapsed clock, leaving wall time and real timers intact.
const real = performance.now.bind(performance);
Object.defineProperty(performance, "now", { value: () => real() + (existsSync("expired") ? 1_801_000 : existsSync("skew") ? 1_795_000 : 0) });
