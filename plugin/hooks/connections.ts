import type { EngineInterface } from "claude-code";
import type { RunningPeer } from "../types";
import { UUID } from "../shared/channel";
import { canAsk } from "./live-chat";
import { conversationKey, detected, location, members, navigate, peerPending, peerRevision, runningKey } from "./peers";
import { reportPairs, type Answer, type Pair } from "./live-feed";
import { clearDraft } from "./outbox";
import { getDraft } from "./state";
import { readWithDeadline } from "./deadline";

const MAX_LINKS = 8;
const MAX_LINES = 12;
const MAX_FRAME = 32_768;
const CONTROL_MS = 5000;
const CLOSE_MS = 600;
let generation = 0;
const links = new Map<string, Link>();
type Child = ReturnType<EngineInterface["process"]["spawn"]>;
export type Link = {
  row: RunningPeer; child: Child; owner: string; session: string; key: string; field: string;
  ticket?: string; identity?: string; invitation?: string; status: string;
  refused?: boolean; copied?: boolean; taken?: boolean; transcript?: number;
  idle?: boolean; outgoing?: string; confirmed?: string; manual: boolean;
  composing?: boolean; failed?: boolean; connected?: boolean; busy?: boolean; pending?: string; closed?: boolean; unknown?: boolean;
  lines: { from: "You" | "Peer"; reply: boolean; text: string }[];
};
// A new scan (or pin) is not evidence that an earlier invitation was never delivered.
const unresolved = new Set<string>();
export const needsCheck = (row: RunningPeer) => unresolved.has(conversationKey(row));
const unjoined = (link: Link) => !link.connected && !link.refused && (!link.manual || link.copied);
export const pairingBlocked = () => peerPending();
export function connection(key: string) { return links.get(key); }
export function connectedRows() { return Array.from(links.values(), link => link.row); }
function helper($: EngineInterface) { return $.plugin.root + "/skills/live-chat/scripts/live.mjs"; }
const current = (link: Link) => links.get(link.key) === link;

const since = new Map<Link, { state: Pair["state"]; at: number }>();
// A pair that ended stays in the live file long enough for a viewer to see how, then leaves it; the pane keeps it to check.
const FINAL = new Set<Pair["state"]>(["refused", "timed-out", "ended"]);
const FINAL_MS = 60_000;
function pairState(link: Link): Pair["state"] {
  if (link.refused) return "refused";
  if (link.connected) return link.closed ? "ended" : "joined";
  return link.closed ? "timed-out" : "waiting";
}
/** Every link, the pane's and the board's, as the live file shows it. */
export function pairsNow(now = Date.now()): Pair[] {
  for (const link of since.keys()) if (!current(link)) since.delete(link);
  return Array.from(links.values(), link => {
    const state = pairState(link);
    if (since.get(link)?.state !== state) since.set(link, { state, at: now });
    return { cli: link.row.cli, conversation: link.row.id, name: link.row.name, state, since: since.get(link)!.at };
  }).filter(p => !FINAL.has(p.state) || now - p.since < FINAL_MS);
}
let recheck = false;
function changed($: EngineInterface) {
  const pairs = pairsNow();
  reportPairs($, pairs);
  if (recheck || !pairs.some(p => FINAL.has(p.state))) return;
  recheck = true;
  void $.clock.after(FINAL_MS, () => { recheck = false; changed($); });
}
async function control($: EngineInterface, link: Link, data: object) {
  const { ticket, identity, owner } = link;
  if (!ticket || !identity) throw new Error();
  const result = await $.process.run(["node", helper($), "control"], { cwd: $.plugin.root, timeoutMs: CONTROL_MS,
    stdin: JSON.stringify({ ticket, identity, owner, ...data }) });
  if (result.exitCode !== 0 || result.isStdoutTruncated) throw new Error();
  return JSON.parse(result.stdout);
}
export async function disconnect($: EngineInterface, link: Link) {
  if (!current(link)) return;
  // An expired copied invitation can no longer join, so dismissing it leaves nothing to check.
  if (link.unknown || link.pending || link.busy || (unjoined(link) && !(link.closed && link.manual))) {
    unresolved.add(conversationKey(link.row));
  }
  links.delete(link.key);
  $.ui.invalidate("ui.render");
  changed($);
  if (!link.closed) {
    const close = control($, link, { op: "disconnect" }).catch(() => undefined);
    const stop = link.child.return({ code: null, signal: null }).catch(() => undefined);
    await readWithDeadline($, Promise.all([close, stop]), CLOSE_MS).catch(() => undefined);
  }
}
export async function endConnections($: EngineInterface) {
  generation++;
  await Promise.all(Array.from(links.values(), link => disconnect($, link)));
  unresolved.clear();
}
function event($: EngineInterface, link: Link, line: string) {
  const { state, identity, ticket, invitation, text, id, error } = JSON.parse(line);
  if (state === "open" && typeof ticket === "string" && UUID.test(ticket) && typeof identity === "string" && /^[0-9.]+$/.test(identity)) {
    link.ticket = ticket;
    link.identity = identity;
    if (link.manual && typeof invitation === "string") link.invitation = invitation;
    link.status = link.manual ? "Copy and paste once" : "Requesting connection…";
  } else if ((state === "requested" || state === "unknown") && !link.connected) {
    if (state === "unknown") link.failed = true;
    link.status = link.failed ? "Request unconfirmed · do not resend" : "Waiting for join · delivery not verified";
  } else if (state === "waiting" || state === "idle") {
    const first = !link.connected;
    link.connected = true;
    link.failed = false;
    link.idle = state === "idle";
    link.invitation = undefined;
    link.status = state === "waiting" ? "Connected · ready" : "Connected · reads on request";
    if (first) $.ui.toast(link.manual ? "Local peer joined · unverified" : link.row.name + " joined");
  } else if ((state === "queued" || state === "answered" || state === "note") && typeof text === "string" && canAsk(text) && typeof id === "string" && UUID.test(id)) {
    if (state !== "note") {
      if (state === "answered" ? link.pending !== id : id !== link.outgoing) throw new Error();
      link.confirmed = id;
      link.unknown = false;
    }
    if (state === "queued") void clearDraft($, link.field, text).catch(() => $.ui.toast("Sent · check draft before continuing"));
    if (state !== "note") {
      link.pending = state === "queued" ? id : undefined;
      link.taken = false;
    }
    link.status = link.pending ? "Queued · awaiting pickup" : "Message received";
    link.transcript = undefined;
    link.lines.push({ from: state === "queued" ? "You" : "Peer", reply: state === "answered", text });
    if (link.lines.length > MAX_LINES) link.lines.shift();
    if (state !== "queued") link.composing = false;
    if (state !== "queued") $.ui.toast(link.manual ? "Message from local peer" : "Message from " + link.row.name);
  } else if (state === "taken" && id && id === link.pending) {
    link.idle = false;
    link.taken = true;
  } else if (error && !link.connected && !link.failed) {
    link.failed = true;
    const rejected = error === "Orca rejected the request · use Pair by copy";
    link.refused = rejected || error === "Session changed or not ready. Refresh and select again." || error === "Use an absolute CLI path";
    link.status = rejected ? error : link.refused ? "Not sent · refresh and check target" : "Request unconfirmed · do not resend";
  }
}
async function monitor($: EngineInterface, link: Link) {
  let partial = "";
  try {
    for await (const chunk of link.child) {
      if (chunk.stream !== "stdout") continue;
      const lines = (partial + chunk.text).split("\n");
      partial = lines.pop()!;
      if (partial.length > MAX_FRAME) throw new Error();
      if (!current(link)) break;
      if (!lines.some(Boolean)) continue;
      for (const line of lines) if (line) event($, link, line);
      $.ui.invalidate("ui.render");
      changed($);
    }
  } catch { link.failed = true; link.status = "Connection interrupted · check peer"; }
  finally {
    link.closed = true;
    link.invitation = undefined;
    if (current(link)) {
      if (link.pending || link.unknown || link.busy) link.status = "Closed · check delivery, do not resend";
      else if (!link.connected && !link.manual && !link.refused) {
        link.failed = true;
        link.status = "Request unconfirmed · do not resend";
      } else if (!link.failed) link.status = "Connection closed or expired";
      $.ui.invalidate("ui.render");
      changed($);
    }
  }
}
let opening = false;
export async function pairByCopy($: EngineInterface) {
  if (opening || pairingBlocked()) return;
  opening = true;
  try {
    const row = { id: crypto.randomUUID(), cli: "CLI", name: "Local peer" };
    await navigate($, { inspect: runningKey(row) });
    await connectPeer($, row, true);
  } finally { opening = false; }
}
export async function connectPeer($: EngineInterface, row: RunningPeer, byCopy = false) {
  const version = generation;
  const revision = peerRevision();
  const key = runningKey(row);
  const [session, view, list] = await Promise.all([$.session.id(), location($), members($)]);
  const manual = byCopy || !row.route || !!row.noSender;
  const fresh = byCopy ? row : list.running?.find(item => runningKey(item) === key);
  if (version !== generation || revision !== peerRevision() || view.page !== "peers" || view.inspect !== key || links.has(key) || !fresh
    || fresh.pin !== row.pin || fresh.noSender !== row.noSender || fresh.name !== row.name || fresh.mapped !== row.mapped
    || fresh.blocked || needsCheck(row) || (manual && pairingBlocked())) return;
  const existing = Array.from(links.values()).find(link => conversationKey(link.row) === conversationKey(row));
  if (existing) { await navigate($, { inspect: existing.key }); return; }
  if (links.size >= MAX_LINKS) { $.ui.toast("Disconnect a chat first"); return; }
  open($, row, session, manual, byCopy);
}
function open($: EngineInterface, row: RunningPeer, session: string, manual: boolean, byCopy = false) {
  const key = runningKey(row);
  const owner = crypto.randomUUID();
  const { cli, id, pin, route } = row;
  const child = $.process.spawn({ argv: ["node", helper($), "host"], cwd: $.plugin.root,
    input: JSON.stringify({ owner, expected: !route && !byCopy ? { cli, id } : undefined, target: manual ? undefined : { cli, id, pin, route } }) });
  const link: Link = { session, manual, key, field: "conversation:" + crypto.randomUUID(), child, owner, row, status: "Connecting…", lines: [] };
  links.set(key, link);
  $.ui.invalidate("ui.render");
  changed($);
  void monitor($, link);
}

const refused = (say: string): Omit<Answer, "id"> => ({ state: "refused", say });
/** The board's drop onto a terminal: the pane's Send invitation, after the same checks against a fresh scan. */
export async function pairFromBoard($: EngineInterface, cli: string, conversation: string): Promise<Omit<Answer, "id">> {
  const { running, scanIssue } = await detected($);
  const rows = (running ?? []).filter(r => r.cli === cli && r.id === conversation);
  if (rows.length !== 1) return refused(scanIssue && !rows.length ? "terminal list unavailable" : "no such terminal open now");
  const row = rows[0]!;
  if (row.blocked) return refused("the terminal is busy; try again when it is done");
  if (!row.route || row.noSender) return refused("this terminal needs Pair by copy in the pane");
  if (needsCheck(row)) return refused("an earlier invitation to it is unresolved; check it in the pane");
  if (Array.from(links.values()).some(link => conversationKey(link.row) === conversationKey(row))) return refused("already paired");
  if (links.size >= MAX_LINKS) return refused("disconnect a chat first");
  open($, row, await $.session.id(), false);
  return { state: "done", say: "invitation sent; it has 3 minutes to join" };
}
export async function unpairFromBoard($: EngineInterface, cli: string, conversation: string): Promise<Omit<Answer, "id">> {
  const link = Array.from(links.values()).find(l => l.row.cli === cli && l.row.id === conversation);
  if (!link) return refused("not paired");
  await disconnect($, link);
  return { state: "done", say: "disconnected" };
}
export async function post($: EngineInterface, link: Link, text: string) {
  if (!current(link) || !link.connected || link.pending || link.unknown || link.closed || link.busy || !canAsk(text)) return;
  link.busy = true;
  let sent: string | undefined;
  try {
    const revision = peerRevision();
    if (await getDraft($, link.field) !== text || await $.session.id() !== link.session || (await location($)).inspect !== link.key
      || revision !== peerRevision() || !current(link) || link.closed || link.pending || link.unknown) return;
    const id = crypto.randomUUID();
    sent = id;
    link.outgoing = id;
    const result = await control($, link, { op: "send", text, id });
    if (result.state === "rejected") { $.ui.toast("Not sent · check message and connection"); return; }
    if (result.state !== "queued" || result.id !== id) throw new Error();
    if (link.confirmed !== id) {
      link.pending = id;
      link.taken = false;
      await clearDraft($, link.field, text).catch(() => $.ui.toast("Queued · check your draft"));
    }
  } catch { if (sent && link.confirmed !== sent) link.unknown = true; }
  finally { link.busy = false; $.ui.invalidate("ui.render"); }
}
