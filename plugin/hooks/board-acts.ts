import type { EngineInterface, On } from "claude-code";
import { SERVER } from "./model";
import { liveLost, livePaths, reportAnswer, reportTakes, type Answer } from "./live-feed";
import { pairFromBoard, unpairFromBoard } from "./connections";
import { answerAppFromBoard, unshareFromBoard } from "./channel";
import { introduction } from "../shared/board-words";
import { handleMachineAct } from "./machine-acts";
import type { Terminal } from "../contacts/hooks/main";

// A viewer's request reaches this session through one file Claude Code watches for it (~0.7 s); nothing polls.
export type Request = { v: 1; id: string; at: number; act: string } & Record<string, unknown>;
export type Peer = { name: string; address: string };
export type Done = Omit<Answer, "id">;

const PING_MS = 3000;
// Another hook's watch list replaces ours (measured on a cd), and one can do so on every change: two pings in a row prove it holds.
const START_PINGS = 2;
const QUEUED_MS = 300;

const watch = { nonce: 0, pending: 0, left: 0, taking: false, again: false };

// Claude Code cannot watch a path whose folder is missing, and the server makes it only later.
async function ensureFolder($: EngineInterface, folder: string) {
  await $.process.run(["/bin/sh", "-c", "umask 077 && mkdir -p \"$1\"", "sh", folder], { timeoutMs: PING_MS });
}

function ping($: EngineInterface) {
  const n = ++watch.nonce;
  watch.pending = n;
  void (async () => {
    const paths = await livePaths($);
    if (!paths) return;
    await $.fs.write(paths.ping, String(n));
    await $.clock.after(PING_MS, () => {
      if (watch.pending !== n) return;
      watch.pending = 0;
      watch.left = 0;
      reportTakes($, false);
    });
  })().catch(() => { watch.pending = 0; reportTakes($, false); });
}

function pinged($: EngineInterface) {
  if (!watch.pending) return;
  watch.pending = 0;
  if (--watch.left > 0) return ping($);
  reportTakes($, true);
  void take($);
}

// One take at a time; a change while one runs takes again after it.
async function take($: EngineInterface) {
  if (watch.taking) { watch.again = true; return; }
  watch.taking = true;
  try {
    do {
      watch.again = false;
      const got: { request?: Request; peer?: Peer } = await $.mcp.call(SERVER, "live_take", {}).then(r => JSON.parse(textOf(r)), () => ({}));
      if (got.request) await run($, got.request, got.peer);
    } while (watch.again);
  } finally { watch.taking = false; }
}

function textOf(result: unknown) {
  const content = (result as { content?: { type: string; text?: string }[] })?.content;
  return content?.find(c => c.type === "text")?.text ?? "{}";
}

// The server has checked the act and its fields; each act checks its ids against this session as it is now.
let here: Terminal | undefined;

async function perform($: EngineInterface, request: Request, peer?: Peer): Promise<Done> {
  switch (request.act) {
    case "introduce": return introduce($, request, peer);
    case "pair": return pairFromBoard($, String(request.cli), String(request.conversation));
    case "unpair": return unpairFromBoard($, String(request.cli), String(request.conversation));
    case "app-answer": return answerAppFromBoard($, request.ask, request.allow);
    case "unshare": return unshareFromBoard($, String(request.app));
  }
  if (request.act.startsWith("machine-") && here) return handleMachineAct($, here, request);
  return { state: "refused", say: "not available here" };
}

async function run($: EngineInterface, request: Request, peer?: Peer) {
  const answer = await perform($, request, peer).catch((): Done => ({ state: "refused", say: "failed" }));
  reportAnswer($, { id: request.id, ...answer });
}

async function introduce($: EngineInterface, request: Request, peer?: Peer): Promise<Done> {
  const text = peer && introduction(peer, String(request.text));
  if (!text) return { state: "refused", say: "that session cannot be reached" };
  // Resolves when the prompt entered, or with drop when it never will: Esc or a Stop removes a queued one.
  const submitted = $.prompt.submit({ text }).then((r): Done => r.drop === undefined ? { state: "done", say: "told" } : { state: "refused", say: "not told: removed before its turn" },
    (): Done => ({ state: "refused", say: "not told" }));
  const soon = await Promise.race([submitted, new Promise<undefined>(resolve => void $.clock.after(QUEUED_MS, () => resolve(undefined)))]);
  if (soon) return soon;
  void submitted.then(answer => reportAnswer($, { id: request.id, ...answer }));
  return { state: "queued", say: "waits for the turn under way" };
}

export function boardActs(on: On, ctx: Terminal) {
  here = ctx;
  on("classic.SessionStart", { hook_event_name: "SessionStart" }, async ($, e, next) => {
    const result = await next(e);
    const paths = await livePaths($).catch(() => undefined);
    if (!paths) return result;
    await ensureFolder($, paths.folder).catch(() => {});
    watch.left = START_PINGS;
    void $.clock.after(PING_MS / 3, () => ping($));
    // Keep what other hooks asked to watch: this list replaces the session's.
    return { ...result, watchPaths: [...result.watchPaths ?? [], paths.slot, paths.ping, paths.file] };
  }).catch((_, e, next) => next(e));

  on("classic.FileChanged", async ($, e, next) => {
    const result = await next(e);
    const paths = await livePaths($).catch(() => undefined);
    if (!paths) return result;
    // Act on the file being there, whatever the event is called on this system.
    if (e.file_path === paths.file) { if (!await $.fs.exists(paths.file)) liveLost($); return result; }
    if (e.file_path === paths.ping) pinged($);
    else if (e.file_path === paths.slot) { void take($); ping($); }
    else ping($);
    return result;
  }).catch((_, e, next) => next(e));

  on("classic.CwdChanged", async ($, e, next) => {
    const result = await next(e);
    ping($);
    return result;
  }).catch((_, e, next) => next(e));
}
