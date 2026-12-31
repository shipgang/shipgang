import type { EngineInterface } from "claude-code";

// A killed terminal never says goodbye: it counts as gone once its last beat is this old.
export const BEAT_MS = 5000;
export const GONE_MS = 20_000;
// How long the terminal the person typed in last may take to ask for a message before another one takes it: a
// connector asks every 15 s when nothing is awaited, and one that only sends never asks. A dead one stops counting
// sooner, by its beat.
export const WAIT_MS = 45_000;
const KEEP_MS = 14 * 86_400_000;
const DAY_MS = 86_400_000;
// A conversation can be resumed long after it closed, and the file is empty.
const UNSHARED_KEEP_MS = 365 * DAY_MS;

/** One open terminal. `polled`: when its connector last offered it a message. */
export type Alive = { project: string; started: number; beat: number; typed: number; polled: number; title?: string; name?: string; unshared?: true };
/** `asked`: the question this terminal began the thread with; `moved`: since then the conversation changed under it. */
export type Thread = { session: string; at: number; asked?: string; moved?: boolean };
export type Offer = { at: number };
/** A terminal put the message in a prompt and has not seen its turn start yet. */
export type Showing = { session: string; at: number };
export type Got = { from: string; name: string; thread: string; at: number };
export type Answer = { id: string; status: string; at: number };

export const keys = {
  thread: (thread: string) => "thread/" + thread,
  seen: (id: string) => "seen/" + id,
  got: (id: string) => "got/" + id,
  answer: (question: string) => "answer/" + question,
  offer: (id: string) => "offer/" + id,
  showing: (id: string) => "showing/" + id,
};

export async function read<T>($: EngineInterface, key: string) {
  return (await $.store.get(key)) as T | undefined;
}

/** Where the terminals of this machine find each other: a file each, since the store is one file every beat would rewrite. */
export type Files = { alive: string; active: string; pruned: string; unshared: string };
export async function filesOf($: EngineInterface): Promise<Files> {
  const home = (await $.env.get("HOME")) ?? (await $.env.get("USERPROFILE")) ?? ".";
  const config = ((await $.env.get("CLAUDE_CONFIG_DIR")) || home + "/.claude").replace(/[\\/]+$/, "");
  const dir = config + "/plugins/store/shipgang-machines";
  return { alive: dir + "/alive", active: dir + "/active", pruned: dir + "/pruned", unshared: dir + "/unshared" };
}

/** The open terminals: a file's age is its last beat. */
export async function alive($: EngineInterface, dir: string) {
  const now = await $.clock.now();
  const found = new Map<string, Alive>();
  const entries = await $.fs.list(dir).catch(() => []);
  await Promise.all(entries.filter(f => f.kind === "file" && f.name.endsWith(".json") && now - f.mtimeMs < GONE_MS).map(async f => {
    const text = await $.fs.read(dir + "/" + f.name).catch(() => "") as string;
    let a: Alive;
    // Read while it was being written: the terminal is open, what it said is not known yet.
    try { a = JSON.parse(text) as Alive; } catch { a = { project: "", started: 0, beat: 0, typed: 0, polled: 0 }; }
    found.set(f.name.slice(0, -".json".length), { ...a, beat: f.mtimeMs });
  }));
  return { now, found };
}

/** The terminal a message belongs in: its thread's own while that one lives, else the project's the person typed in last. */
export function pick(found: Map<string, Alive>, now: number, offered: number, project: string, owner?: string) {
  const receiving = (a?: Alive) => !!a && (a.polled >= offered || now - offered < WAIT_MS);
  if (owner && receiving(found.get(owner))) return owner;
  return [...found].filter(([, a]) => a.project === project && receiving(a))
    .sort(([i, a], [j, b]) => b.typed - a.typed || b.started - a.started || (i < j ? -1 : 1))[0]?.[0];
}

/** Worktrees and second clones share a remote; spellings of one remote compare equal. */
export function sameRemote(url: string) {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)[:/](.+?)(?:\.git)?\/*$/i.exec(url.trim());
  return (m ? m[1] + "/" + m[2] : url.trim()).toLowerCase();
}

/** The project a terminal is in, and the name a message shows for it. */
export async function projectOf($: EngineInterface, cwd: string) {
  const repo = await $.session.repo().catch(() => null);
  const where = repo?.remote ?? repo?.root ?? cwd;
  const name = where.replace(/(?:\.git)?\/*$/, "").split(/[/:]/).pop() || where;
  return { key: repo?.remote ? sameRemote(repo.remote) : where, name };
}

/** The same terminal goes on under a new session id, so the answers to what it asked still come to it. */
export async function moveThreads($: EngineInterface, from: string, to: string) {
  const now = await $.clock.now();
  for (const k of await $.store.keys()) {
    const t = k.startsWith("thread/") ? await read<Thread>($, k) : undefined;
    if (t?.session === from) await $.store.set(k, { ...t, session: to, at: now, moved: true });
  }
}

/** Reading every record is slow on a big store: once a day per machine is enough to keep it small. */
export async function prune($: EngineInterface, files: Files) {
  const now = await $.clock.now();
  const last = await $.fs.stat(files.pruned).then(s => s.mtimeMs, () => 0);
  if (now - last < DAY_MS) return;
  await $.fs.write(files.pruned, String(now));
  const open = new Set<string>();
  for (const f of await $.fs.list(files.alive).catch(() => [])) {
    if (f.kind !== "file") continue;
    if (now - f.mtimeMs > GONE_MS) await $.fs.remove(files.alive + "/" + f.name).catch(() => undefined);
    else open.add(f.name.replace(/\.json$/, ""));
  }
  // A closed session may be resumed, and is then not shared as it was; an open one keeps its file however old.
  for (const f of await $.fs.list(files.unshared).catch(() => [])) {
    if (!open.has(f.name) && now - f.mtimeMs > UNSHARED_KEEP_MS) await $.fs.remove(files.unshared + "/" + f.name).catch(() => undefined);
  }
  for (const k of await $.store.keys()) {
    if (!/^(?:thread|seen|got|answer|offer|showing)\//.test(k)) continue;
    if (now - ((await read<{ at?: number }>($, k))?.at ?? 0) > KEEP_MS) await $.store.delete(k);
  }
}
