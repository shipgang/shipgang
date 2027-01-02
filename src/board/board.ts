import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../live/writer.ts";
import { boardActs, type Placed } from "./acts.ts";
import { claudeAgents, type ClaudeRow } from "./claude.ts";
import type { Host, HostAgent } from "./host.ts";
import { Joiner } from "./join.ts";
import { LiveFiles, shipgangV1 } from "./live.ts";
import { findSwitch, setFind } from "../live/find.ts";
import { reporter, writeOpen } from "./machines.ts";
import type { Board } from "./view.ts";

// A page asks again at least once a minute while it is shown; past the lease nothing is watched or run.
export const LEASE_MS = 90_000;
const CLAUDE_MS = 60_000;
const CLAUDE_SOON_MS = 5000;
const RESCAN_MS = 10_000;
const SOON_MS = 100;
const POST_MS = 300;
const FUTURE_MS = 60_000;
const SEEN_MAX = 1024;
// Claude's list takes well under a second; a hung one must not keep the page empty.
const FIRST_MS = 2000;
const OPEN_AGAIN_MS = 30_000;

export type BoardOptions = {
  /** Tells the open pages that a newer board can be asked for. */
  changed(revision: number): void;
  log?(message: string): void;
  /** The ShipGang folder that holds live/; tests pass their own. */
  home?: string;
  claude?: () => Promise<ClaudeRow[]>;
  /** How soon after a change Claude's list is asked again; tests pass a shorter one. */
  claudeSoonMs?: number;
};

/** The requests a page makes, whichever door it came through. */
export type Door = {
  board(): Promise<Board>;
  open(key: unknown): Promise<{ focused: boolean }>;
  seen(at: unknown): { seen: number };
  /** A drop: each request placed for a session, or why not. What the session made of it comes in its answers. */
  act(input: unknown): { placed: Placed[] };
  withdraw(id: unknown): { withdrawn: boolean };
  close(): void;
};

function readSeen(path: string) {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const s = fstatSync(fd);
    if (!s.isFile() || s.uid !== process.geteuid!() || (s.mode & 0o777) !== 0o600 || s.size > SEEN_MAX) return;
    const seen = JSON.parse(readFileSync(fd, "utf8"))?.seen;
    return typeof seen === "number" && Number.isFinite(seen) ? seen : undefined;
  } catch { return; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function writeSeen(path: string, seen: number) {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  writeAtomic(path, JSON.stringify({ seen }));
}

function hold(p: Promise<void>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<void>(resolve => { timer = setTimeout(resolve, ms); })]).finally(() => clearTimeout(timer));
}

export function openBoard(host: Host, options: BoardOptions): Door {
  const home = options.home ?? shipgangV1();
  const claude = options.claude ?? (() => claudeAgents());
  const log = options.log ?? (() => {});
  const claudeSoon = options.claudeSoonMs ?? CLAUDE_SOON_MS;
  // The Orca panel and the web page share one "you were here".
  const seenFile = join(home, "board.json");
  const joiner = new Joiner();
  const acts = boardActs(join(home, "live"), joiner);
  let board: Board | undefined;
  let content = "";
  let leaseUntil = 0;
  let agents: HostAgent[] = [];
  let claudeAt = -Infinity;
  let listedAt = -Infinity;
  let claudeRows: ClaudeRow[] = [];
  let claudeRunning = false;
  // A change can bring a new name or a session that has not reported its own state.
  let poked = false;
  // What a session works on changes each second and brings neither: Claude's list, a process of its own, is not asked for it.
  let heard = "";
  let seen = readSeen(seenFile);
  let opened = { who: "", until: 0 };
  const timers = { rescan: undefined as ReturnType<typeof setInterval> | undefined, soon: undefined as ReturnType<typeof setTimeout> | undefined, post: undefined as ReturnType<typeof setTimeout> | undefined, claude: undefined as ReturnType<typeof setTimeout> | undefined };
  const leased = () => Date.now() < leaseUntil;

  const post = () => {
    if (timers.post || !leased()) return;
    timers.post = setTimeout(() => { timers.post = undefined; if (board) options.changed(board.revision); }, POST_MS);
  };

  async function step() {
    try { agents = await host.agents(); } catch (error) { log("host agents: " + (error as Error).message); }
    await live.scan();
    const told = JSON.stringify([...live.files.values()].map(f => ({ ...f, at: 0, work: undefined })));
    if (told !== heard) { heard = told; poked = true; }
    const wait = claudeAt + (poked ? claudeSoon : CLAUDE_MS) - Date.now();
    if (leased() && !claudeRunning && wait <= 0) {
      claudeAt = Date.now();
      claudeRunning = true;
      poked = false;
      // Awaited only for the first board, so the page does not grow in front of the person; later ones show the host at once.
      // A failed call keeps the last rows: without them every Claude-only session would vanish until the next one.
      const asked = claude().then(rows => { claudeRows = rows; listedAt = claudeAt; }, () => {}).finally(() => { claudeRunning = false; void refresh(); });
      if (!board) await hold(asked, FIRST_MS);
    } else if (leased() && poked && !claudeRunning) {
      clearTimeout(timers.claude);
      timers.claude = setTimeout(() => void refresh(), wait);
    }
    const files = [...live.files.values()];
    const open = reporter(files)?.session.id;
    const built = joiner.build({ agents, claude: claudeRows, listedAt, live: files, open, find: findSwitch(home) });
    const sessions = [...joiner.files.values()].map(f => ({ id: f.session.id, name: f.session.name })).sort((a, b) => a.id.localeCompare(b.id));
    const who = JSON.stringify([open, sessions]);
    if (open && leased() && (who !== opened.who || leaseUntil - opened.until > OPEN_AGAIN_MS)) {
      try { writeOpen(home, open, leaseUntil, sessions); opened = { who, until: leaseUntil }; } catch (error) { log("board.open: " + (error as Error).message); }
    }
    const next = JSON.stringify(built);
    if (board && next === content) return;
    content = next;
    // Date.now() keeps it rising over a restart, whose page still holds the last one.
    board = { ...built, revision: Math.max((board?.revision ?? 0) + 1, Date.now()) };
    post();
  }

  let queued: Promise<void> | undefined;
  let chain = Promise.resolve();
  function refresh() {
    queued ??= chain = chain.then(() => { queued = undefined; return step(); });
    return queued;
  }
  const soon = () => {
    if (!leased() || timers.soon) return;
    timers.soon = setTimeout(() => { timers.soon = undefined; void refresh(); }, SOON_MS);
  };
  const live = new LiveFiles(join(home, "live"), soon);
  host.listen?.(() => { poked = true; soon(); });

  function lease() {
    const was = leased();
    leaseUntil = Date.now() + LEASE_MS;
    timers.rescan ??= setInterval(() => {
      if (leased()) return void refresh();
      clearInterval(timers.rescan);
      timers.rescan = undefined;
      live.close();
    }, RESCAN_MS);
    timers.rescan.unref?.();
    return was;
  }

  return {
    async board() {
      // Finding machines starts with the first board, beside which the system's question about the network makes sense.
      if (findSwitch(home) === undefined) try { setFind(home, true); } catch (error) { log("find: " + (error as Error).message); }
      // Without a lease nothing was watched, so the board may be old.
      if (!lease() || !board) await refresh();
      acts.shown(board!.asks);
      // The Orca panel and the web page may both be open, each writing it.
      seen = readSeen(seenFile) ?? seen;
      return { ...board!, ...(seen === undefined ? {} : { seen }) };
    },
    async open(key) {
      const place = typeof key === "string" ? joiner.places.get(key) : undefined;
      if (!place) return { focused: false };
      const focused = await host.open(place).catch(() => false);
      if (!focused) void refresh();
      return { focused };
    },
    seen(at) {
      if (typeof at !== "number" || !Number.isFinite(at) || at <= 0 || at > Date.now() + FUTURE_MS) throw Object.assign(new Error("seen needs a time"), { code: "invalid_params" });
      seen = at;
      try { writeSeen(seenFile, at); } catch (error) { log("seen: " + (error as Error).message); }
      return { seen };
    },
    act(input) {
      const result = acts.act(input);
      void refresh();
      return result;
    },
    withdraw: id => acts.withdraw(id),
    close() {
      clearInterval(timers.rescan);
      clearTimeout(timers.soon);
      clearTimeout(timers.post);
      clearTimeout(timers.claude);
      live.close();
    },
  };
}
