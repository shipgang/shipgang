// "Find machines on this network": the board writes it, every session's server reads it.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "./writer.ts";

/** The switch: undefined until a board was first opened here, as nothing may touch the network before the person can see why. */
export function findSwitch(home: string): boolean | undefined {
  try { const on = (JSON.parse(readFileSync(join(home, "find.json"), "utf8")) as { on?: unknown }).on; return typeof on === "boolean" ? on : undefined; } catch { return undefined; }
}
export function setFind(home: string, on: boolean) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  writeAtomic(join(home, "find.json"), JSON.stringify({ on }));
}
