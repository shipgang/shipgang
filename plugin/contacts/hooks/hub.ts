import type { EngineInterface } from "claude-code";

const START_MS = 30_000;
const WAKE_MS = 25_000;
const TOLD_MS = 2500;
// Every answer of its own has one of these; any other was said on the way there.
const FAILED = 400, UNKNOWN = 404, LEAVING = 503;

/** Its message is for the person. */
export class Unreachable extends Error {}
/** Nothing was done: the next one can be asked. */
export class Leaving extends Error {}
const blocked = (why: string) => new Unreachable("This session cannot reach ShipGang's background process: " + why.trim().split("\n")[0]);

/** Starts ShipGang's background process when none runs, and says where it listens. */
export async function startHub($: EngineInterface): Promise<string> {
  const root = $.plugin.root;
  const result = await $.process.run(["node", root + "/dist/hub.mjs", "start"], { cwd: root, timeoutMs: START_MS });
  const { socket, error } = result.exitCode === 0 ? JSON.parse(result.stdout) : {};
  if (typeof socket === "string") return socket;
  throw new Unreachable(typeof error === "string" ? error : "ShipGang's background process did not start. Try again.");
}

export async function askHub($: EngineInterface, socketPath: string, path: string, body: object, timeoutMs: number) {
  const { ok, status, text } = await $.http.fetch("http://localhost" + path, { method: "POST", body: JSON.stringify(body), socketPath, timeoutMs })
    .catch((error: Error) => { throw blocked(error.message); });
  if (!ok && status !== FAILED && status !== UNKNOWN && status !== LEAVING) throw blocked(text || "HTTP " + status);
  const answer = JSON.parse(text);
  if (!ok) throw status === LEAVING ? new Leaving(String(answer.error)) : new Error(String(answer.error));
  return answer;
}

export type Wake = { id: string; address: string; text: string };
/** From this session: the background process has another's login and PATH. */
export async function handOver($: EngineInterface, { socket, key }: { socket: string; key: string }, { id, address, text }: Wake) {
  const root = $.plugin.root;
  const run = await $.process.run(["node", root + "/dist/channel.mjs", "wake"], { cwd: root, stdin: JSON.stringify({ address, text }), timeoutMs: WAKE_MS }).catch(() => undefined);
  const state = run?.exitCode === 0 ? JSON.parse(run.stdout).state : "unknown";
  await askHub($, socket, "/listen/woke", { key, id, state }, TOLD_MS).catch(() => undefined);
}
