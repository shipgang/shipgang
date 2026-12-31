import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { UUID } from "../../plugin/shared/channel.ts";
import { codexInvite, codexSessions } from "./codex.ts";
import { record } from "./questions.ts";
import { running } from "./running.ts";
import { providerIds } from "./orca-identity.ts";
import { changed, label, localCommand, selected, vendors, type Candidate, type Target } from "./targets.ts";
import { LiveError } from "./rendezvous.ts";
import { fingerprint, Unconfirmed } from "./wire.ts";
import { isErrno } from "../platform/errno.ts";

const handle = (v: unknown): v is string => typeof v === "string" && v.startsWith("term_") && UUID.test(v.slice("term_".length));
const ORCA = ["--environment", "local", "--json"];
type Terminal = Candidate & { address: string };
function vendor(name: string) {
  if (name === "antigravity") return "agy";
  if (name === "opencode2") return "opencode";
  return name;
}

export function terminals(data: unknown) {
  if (!record(data) || data.ok !== true || !record(data.result) || !Array.isArray(data.result.worktrees)
    || (data.result.truncated !== undefined && data.result.truncated !== false)
    || !record(data._meta) || typeof data._meta.runtimeId !== "string" || !data._meta.runtimeId) throw changed();
  const rows: (Terminal & { pane: string })[] = [];
  const counts = new Map<string, number>();
  for (const tree of data.result.worktrees) {
    if (!record(tree) || (tree.hostId !== undefined && tree.hostId !== "local")) continue;
    if (!Array.isArray(tree.agents) || typeof tree.worktreeId !== "string" || !tree.worktreeId) throw changed();
    for (const r of tree.agents) {
      if (!record(r) || r.hasLivePty !== true) continue;
      // An omitted host cannot prove locality or rule out a local collision.
      const pane = JSON.stringify([tree.worktreeId, r.paneKey]);
      for (const key of [r.orcaSessionId, r.address, pane]) {
        if (typeof key === "string") counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      if (tree.hostId !== "local" || typeof r.agentType !== "string" || r.restoredUnconfirmed || r.structuredHostOwned
        || typeof r.address !== "string" || !handle(r.address) || typeof r.paneKey !== "string" || !r.paneKey
        || typeof r.orcaSessionId !== "string" || !UUID.test(r.orcaSessionId)) continue;
      const cli = vendor(r.agentType), id = r.orcaSessionId, address = r.address;
      if (!vendors.includes(cli) || address === process.env.ORCA_TERMINAL_HANDLE) continue;
      const pin = fingerprint("orca", JSON.stringify([data._meta.runtimeId, tree.worktreeId, r.paneKey, address, id, cli]));
      rows.push({ cli, id, pane, name: label(r.conversationName ?? r.displayName ?? r.taskTitle), route: "orca", pin, address,
        noSender: !handle(process.env.ORCA_TERMINAL_HANDLE), blocked: r.state !== "done" || !!r.interrupted });
    }
  }
  return rows.flatMap(({ pane, ...row }) =>
    counts.get(row.id) === 1 && counts.get(row.address) === 1 && counts.get(pane) === 1 ? [row] : []);
}
async function orca() {
  return terminals(await localCommand("orca", ["worktree", "ps", "--limit", "1000", ...ORCA]));
}
export async function resolveIds(rows: Terminal[], targets: Pick<Target, "cli" | "id">[], home?: string) {
  if (!rows.length) return rows;
  const ids = await providerIds(targets, home).catch(() => undefined);
  for (const row of rows) {
    const native = ids?.get(row.id);
    if (!native || native.cli !== row.cli) continue;
    row.id = native.id;
    row.pin = fingerprint(row.pin, native.id);
    row.mapped = true;
  }
  return rows;
}
async function muse() {
  const result = await localCommand("muse", ["sessions", "--json"]);
  if (!record(result) || !Array.isArray(result.sessions)) throw changed();
  const rows: Candidate[] = [];
  for (const r of result.sessions) {
    if (!record(r) || r.sideOf || typeof r.sessionId !== "string" || !UUID.test(r.sessionId)) continue;
    rows.push({ id: r.sessionId, cli: "muse", route: "muse", name: label(r.name),
      pin: fingerprint("muse", JSON.stringify([r.sessionId, r.binaryVersion, r.openedBy])) });
  }
  return rows;
}

type Detection = { cli: string; name: string; id: string };
export function combineTargets(detected: Detection[], candidates: Candidate[]) {
  const key = (row: Detection) => row.cli + ":" + row.id;
  const native = new Map(detected.map(row => [key(row), row]));
  const sessions: (Detection | Candidate)[] = [];
  const routed = new Set<string>();
  // Native queues precede Orca. An unlinked Orca UUID never shadows a vendor UUID.
  for (const row of candidates) {
    const id = key(row);
    if (row.route === "orca" && !row.mapped) { sessions.push(row); continue; }
    if (routed.has(id)) continue;
    routed.add(id);
    const name = native.get(id)?.name;
    sessions.push(name && name !== "Untitled" ? { ...row, name } : row);
  }
  for (const row of detected) if (!routed.has(key(row))) sessions.push(row);
  return sessions.sort((a, b) => vendors.indexOf(a.cli) - vendors.indexOf(b.cli));
}

export async function scanTargets(automatic: boolean) {
  const unavailable: string[] = [];
  const scan = async <T extends Candidate>(name: string, run: () => Promise<T[]>) => {
    try { return await run(); } catch (error) {
      if (!isErrno(error, "ENOENT")) unavailable.push(name);
      return [];
    }
  };
  const [detected, codex, local, panes] = await Promise.all([
    running(),
    scan("codex", codexSessions),
    process.env.SHIPGANG_MUSE || existsSync(join(homedir(), ".local/bin/muse")) ? scan("muse", muse) : [],
    !automatic || handle(process.env.ORCA_TERMINAL_HANDLE) ? scan("orca", orca) : [],
  ]);
  await resolveIds(panes, [...detected.sessions, ...codex, ...local]);
  const sessions = [...codex, ...local, ...panes.map(({ cli, id, route, pin, name, blocked, noSender, mapped }) => ({ cli, id, route, pin, name, blocked, noSender, mapped }))];
  return { sessions: combineTargets(detected.sessions, sessions), unavailable: [...detected.unavailable, ...unavailable] };
}

// Already-delivered mail can outlive a conversation switch. Revalidate the binding on redemption too.
export async function verifyJoin(to: Target, proof: unknown, ticket: string) {
  if (!record(proof)) return false;
  if (to.route === "queue") return proof.thread === fingerprint(ticket, to.id);
  if (to.route === "muse") return proof.muse === fingerprint(ticket, to.id);
  const matches = (await resolveIds(await orca(), [to])).filter(r => r.cli === to.cli && r.id === to.id);
  const context = to.cli === "codex" ? proof.thread : proof[to.cli];
  if (matches[0]?.mapped && context && context !== fingerprint(ticket, to.id)) return false;
  return matches.length === 1 && matches[0].pin === to.pin && fingerprint(ticket, matches[0].address) === proof.terminal;
}

function uncertain(error: unknown): never {
  if (error instanceof LiveError) throw error;
  throw new Unconfirmed();
}
export async function bootstrap(to: Target, text: string, offered: () => boolean) {
  if (to.route === "queue") return codexInvite(to, text, offered);
  if (to.route === "muse") {
    selected(await muse(), to);
    if (!offered()) return;
    const result = await localCommand("muse", ["session-message", "send", "--target", to.id, "--json"], text).catch(uncertain);
    if (!record(result) || result.schema_version !== 1 || result.error_code
      || !Array.isArray(result.receipts) || !result.receipts.length || !result.receipts.every(record)) throw new Unconfirmed();
    return;
  }
  const { address } = selected(await resolveIds(await orca(), [to]), to);
  if (!handle(process.env.ORCA_TERMINAL_HANDLE)) throw changed();
  if (!offered()) return;
  // Immediate delivery only accepts dispatch:<id>, never terminal mail.
  const result = await localCommand("orca", ["orchestration", "send", ...ORCA, "--full", "--from", process.env.ORCA_TERMINAL_HANDLE, "--to", address, "--type", "question",
    "--subject", "ShipGang connection request", "--body-file", "-"], text).catch(uncertain);
  if (!record(result) || result.ok !== true || !record(result.result) || !record(result.result.message)
    || typeof result.result.message.id !== "string" || !result.result.message.id.trim()) throw new Unconfirmed();
}
