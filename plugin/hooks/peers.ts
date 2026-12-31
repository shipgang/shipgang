import { atom, read, update, type EngineInterface } from "claude-code";
import { getDraft } from "./state";
import { leavePermission } from "./permission-state";
import { CODE, NAME, UUID } from "../shared/channel";
import { hiddenCharacters } from "../shared/characters";
import { readWithDeadline } from "./deadline";
import { listSettings } from "./auto-connect";
import type { Navigation, Peer, PeerList, RunningPeer } from "../types";

const MAX_ADDRESS = 300;
const start: Navigation = { page: "agents", peer: "", filter: "" };
const nav = atom({ plugin: "shipgang", key: "nav" } as const, start, { shape: "nav-1" });
const peers = atom({ plugin: "shipgang", key: "peers" } as const, { items: [] } as PeerList, { shape: "peers-1" });

export function location($: EngineInterface) { return read($, nav); }
export async function onBoard($: EngineInterface) {
  const current = await location($);
  return current.page === "team" && current.board;
}
export function members($: EngineInterface) { return read($, peers); }
let revision = 0;
export function peerRevision() { return revision; }

export function navigate($: EngineInterface, values: Partial<Navigation>) {
  revision++;
  if (values.page) leavePermission();
  return update($, nav, state => ({
    ...state, settings: undefined,
    ...(values.page || values.filter !== undefined ? { setupCli: undefined } : {}),
    ...(values.page && { fromSettings: undefined, fromSessions: undefined, apps: undefined, appsAlias: undefined, live: undefined, inspect: undefined }), ...values,
  }));
}

export function settingsView($: EngineInterface, expected: string | undefined, next?: string, find?: string) {
  return update($, nav, state => state.page === "peers" && !state.peer && !state.apps && !state.live && !state.inspect && state.settings === expected
    ? { ...state, settings: next, ...(find !== undefined && { filter: "", setupCli: find || undefined, fromSettings: undefined }) } : state);
}

export function appView($: EngineInterface, expected: string | undefined, next?: string, resetName = false) {
  return update($, nav, state => state.page === "peers" && !state.peer && !state.settings && state.apps === expected
    ? { ...state, page: next ? state.page : "settings" as const, apps: next, appsAlias: next && !resetName ? state.appsAlias : undefined } : state);
}

export function editAlias($: EngineInterface, token: string, name: string) {
  return update($, nav, state => state.page === "peers" && state.apps === token
    ? { ...state, appsAlias: name } : state);
}

export const address = (p: Pick<Peer, "name" | "ref">) => p.name + " [" + p.ref + "]";

const PARTIAL = "Partial list · only unique local refs shown";
// Never parse display text or fall back to a name, prefix, subagent or remote session.
async function discover($: EngineInterface): Promise<PeerList> {
  try {
    const reply = await readWithDeadline($, $.tool.call({ tool: "ListAgents" }));
    if (reply.deny !== undefined || reply.isError || !reply.result?.sections) {
      return { items: [], notice: "Local discovery unavailable. Check /peers." };
    }
    const local = reply.result.sections.filter(section => section.kind === "sessions");
    const items: Peer[] = [];
    const seen = new Set<string>();
    const ambiguous = new Set<string>();
    let omitted = false;
    for (const { rows } of local) {
      for (const { name, ref, status } of rows) {
        if (ref) {
          const key = ref.toLowerCase();
          if (seen.has(key)) ambiguous.add(key);
          seen.add(key);
        }
        if (!name || !ref || !/^[a-f0-9]{6}$/i.test(ref) || address({ name, ref }).length > MAX_ADDRESS
          || name !== name.trim() || hiddenCharacters(name) || /\p{Cc}|\[[a-f0-9]{6}\]|^(?:uds|bridge):/iu.test(name)) {
          omitted = true;
          continue;
        }
        items.push({ name, ref, status: status === "busy" || status === "idle" ? status : "live" });
      }
    }
    const unique = items.filter(p => !ambiguous.has(p.ref.toLowerCase()));
    const clipped = local.some(s => s.total > s.rows.length);
    return { items: unique, ...((clipped || omitted || ambiguous.size > 0) && { notice: PARTIAL }) };
  } catch { return { items: [], notice: "Discovery failed. Refresh to retry." }; }
}

const SCAN_MS = 7000;
const MAX_TITLE = 200;
export const conversationKey = (row: RunningPeer) => (row.route === "orca" && !row.mapped ? "orca:" : "native:") + row.cli + ":" + row.id;
export const runningKey = (row: RunningPeer) => (row.route ? row.route + ":" : "") + row.cli + ":" + row.id + (row.pin ? ":" + row.pin : "");

export async function detected($: EngineInterface): Promise<Pick<PeerList, "running" | "scanIssue">> {
  try {
    const root = $.plugin.root;
    const out = await $.process.run(["node", root + "/skills/live-chat/scripts/live.mjs", "running", "auto"], { cwd: root, timeoutMs: SCAN_MS });
    if (out.exitCode !== 0 || out.isStdoutTruncated) throw new Error();
    const { sessions, unavailable } = JSON.parse(out.stdout);
    if (!Array.isArray(sessions) || !Array.isArray(unavailable)) throw new Error();
    const running: RunningPeer[] = [];
    for (const { cli, id, name, pin, route, blocked, noSender, mapped } of sessions) {
      if (typeof cli !== "string" || !NAME.test(cli) || typeof id !== "string" || !UUID.test(id)
        || typeof name !== "string" || !name.trim() || name.length > MAX_TITLE || hiddenCharacters(name) || /\p{Cc}/u.test(name)) continue;
      if (route !== undefined && (!["queue", "orca", "muse"].includes(route) || typeof pin !== "string" || !CODE.test(pin))) continue;
      running.push({ cli, id, name, route, pin, blocked: !!blocked, noSender: !!noSender, mapped: mapped === true });
    }
    return { running, scanIssue: unavailable.length ? "Unavailable: " + unavailable.filter((v: unknown) => typeof v === "string" && NAME.test(v)).join(", ") : undefined };
  } catch { return { running: [], scanIssue: "Terminal discovery unavailable" }; }
}

let scanNumber = 0;
// A background scan that fails keeps the rows it had: only Refresh replaces them.
export async function loadRunning($: EngineInterface, quiet = false) {
  revision++;
  const n = ++scanNumber;
  const next = await detected($);
  if (n === scanNumber) await update($, peers, state => ({ ...state, ...(quiet && next.scanIssue ? { scanIssue: next.scanIssue } : next) }));
}

// Only Find terminal shows rule state; Sessions scans for its own rows.
async function loadRules($: EngineInterface) {
  if ((await location($)).page !== "peers") return;
  const rows = await listSettings($);
  await update($, peers, state => ({ ...state, rulesOff: rows?.filter(r => r.state === "off").map(r => r.cli) }));
}

let fetching = false;
let scope: boolean | undefined;
async function loadItems($: EngineInterface, quiet: boolean) {
  const { items, notice } = await discover($);
  await update($, peers, state => ({ ...state, notice, ...(!(quiet && notice && notice !== PARTIAL) && { items }) }));
}

// Refresh runs even while a background scan does; loadRunning drops the older answer.
export async function loadPeers($: EngineInterface, terminal = true, quiet = false) {
  if (fetching && quiet) return;
  fetching = true;
  scope = terminal;
  try {
    if (!quiet) await update($, peers, state => ({ ...state, loading: true }));
    await Promise.all([
      loadItems($, quiet),
      terminal && loadRunning($, quiet),
      terminal && !quiet && loadRules($),
    ]);
    if (!quiet) await update($, peers, state => ({ ...state, loading: false }));
  } finally { fetching = false; }
}

// A scan runs CLI adapters for seconds: only the open list, never two at once, and none after a failure until Refresh.
export async function rescan($: EngineInterface) {
  const [nav, list] = await Promise.all([location($), members($)]);
  if (scope === undefined || nav.page !== "peers" || nav.peer || nav.settings || nav.inspect || nav.live || nav.apps) return;
  if (list.loading || list.scanIssue || (list.notice && list.notice !== PARTIAL)) return;
  await loadPeers($, scope, true);
}

// Receipts rotate and titles change; neither resolves an in-flight send to the same ref.
const uncertainRefs = new Set<string>();
export const peerPending = (ref?: string) => ref ? uncertainRefs.has(ref.toLowerCase()) : !!uncertainRefs.size;

export async function sendPeer($: EngineInterface, target: string, text: string) {
  const body = text.replaceAll("\r\n", "\n");
  if (hiddenCharacters(body) || /(?![\n\t])\p{Cc}/u.test(body)) {
    return { state: "error" as const, message: "Not sent · remove hidden or control characters" };
  }
  const version = peerRevision();
  const fresh = await discover($);
  const found = fresh.items.find(peer => address(peer) === target);
  const [view, draft] = await Promise.all([location($), getDraft($, "peer:" + target)]);
  if (!found || draft !== text || view.page !== "peers" || view.peer !== target || version !== peerRevision()) return { state: "error" as const, message: "Recipient unavailable or changed. Refresh and select again." };
  const ref = found.ref.toLowerCase();
  if (peerPending(ref)) return { state: "unknown" as const, message: "Check · do not resend" };
  uncertainRefs.add(ref);
  const result = await $.session.send({ to: address(found), text: body });
  uncertainRefs.delete(ref);
  return result.isDelivered
    ? { state: "queued" as const, message: "Queued · receiver may hold or drop" }
    : { state: "error" as const, message: "Not delivered · refresh or check inbound policy" };
}
