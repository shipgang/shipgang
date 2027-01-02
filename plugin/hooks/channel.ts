import type { EngineInterface, On } from "claude-code";
import { MAX_APPS, UUID } from "../shared/channel";
import { childIdentity, expired, firstLine, NO_AT, questionPrompt, reply, replyChecks, SEARCH, toolIssue, TOOL, unconfirmed, validName, validReply, wakeIn, type Question } from "./channel-tools";
import { localHere, preference, rememberLocal, sessionChoice, stopAllLocal, stoppedHere, type Preference } from "./local-default";
import { answerLock, busyFor, endTurn, enter, leave, noteTyped, received, tickets, typedInto, typedWaiting } from "./answer-lock";
import { readWithDeadline } from "./deadline";
import { forget, pairedAs, pairingsOf, projectOf, remember, rememberedIn, storedIn } from "./remembered";
import { keepId, ownId, saveId } from "./own-name";
import { reportApps, type App } from "./live-feed";

const CLOSE_MS = 500;
const HELPER_MS = 2500;
const USAGE = "Usage: /shipgang share <name> --interactive --app <app> [matching code]";
const CODE = /^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/;
const MAX_REQUESTS = 16;
const unavailable = "Sharing unconfirmed. Refresh Apps and check local messaging.";
// taken: a name chosen on purpose, whose id belongs to the project and name; otherwise the id is the session's.
type Host = { local: boolean; taken: boolean; sessionId: string; key: string; alias: string; identity: string; project?: string; receiver?: string;
  child: ReturnType<EngineInterface["process"]["spawn"]> };
let host: Host | undefined;
let pending: Question | undefined;
// The pairing requests open now, for the row above the prompt.
let waiting: Request[] = [];
let reads = 0;
let revision = 0;
let changing = false;
// The name this process listened under, which a /clear keeps.
let listenedAs: string | undefined;
// Counts requests that came or went; unlike revision it leaves an open review valid.
let asked = 0;
export const askedCount = () => asked;
let kept: string | undefined;
// For the board: what the last state read said, and when each app last asked or first asked to pair.
const seen = { apps: [] as string[], listening: false, asked: new Map<string, number>(), since: new Map<string, number>() };

async function control($: EngineInterface, current: Host, body: object) {
  if (await $.session.id() !== current.sessionId || current !== host) throw new Error("Stale channel");
  const { key, sessionId, identity } = current;
  const root = $.plugin.root;
  const result = await $.process.run(["node", root + "/dist/channel.mjs", "control"], {
    cwd: root, stdin: JSON.stringify({ key, identity, data: { ...body, sessionId } }), timeoutMs: HELPER_MS,
  });
  if (current !== host || result.exitCode !== 0 || result.isStdoutTruncated) throw new Error("Channel offline");
  return JSON.parse(result.stdout);
}

function retire($: EngineInterface, current: Host) {
  if (host !== current) return;
  host = pending = undefined;
  waiting = [];
  revision++;
  Object.assign(seen, { apps: [], listening: false, asked: new Map(), since: new Map() });
  reportApps($, []);
}

function appsNow(): App[] {
  const current = host;
  if (!current) return [];
  const { alias, local } = current;
  const reach = seen.listening ? { connected: true as const } : {};
  const last = (name: string) => seen.asked.has(name) ? { asked: seen.asked.get(name)! } : {};
  // Under Local every app may ask, and one is known only by the name it gave when it did.
  if (local) return [...seen.asked.keys()].map((name): App => ({ name, alias, state: "open", ...reach, ...last(name) }));
  return [...seen.apps.map((name): App => ({ name, alias, state: "paired", ...reach, ...last(name) })),
    ...waiting.map((r): App => ({ name: r.app, alias, state: "asking", id: r.id, code: r.code, asked: seen.since.get(r.id)! }))];
}

export async function endChannel($: EngineInterface, reason?: string) {
  revision++;
  // The same process keeps its pairing across /clear.
  const current = host;
  if (reason === "clear") {
    kept = listenedAs;
    if (current?.local && !current.taken && current.receiver) keepId({ receiver: current.receiver, alias: current.alias });
  }
  if (!current) return false;
  // A stream return can queue behind an outstanding pull. Revoke before waiting for teardown.
  const stopped = current.identity && await readWithDeadline($, control($, current, { op: "stop" }), CLOSE_MS).catch(() => undefined);
  retire($, current);
  const closing = current.child.return({ code: null, signal: null });
  if (stopped?.ok === true) void closing.catch(() => undefined);
  else await readWithDeadline($, closing, CLOSE_MS);
  return true;
}

// The child says when it takes its name and when an app asks to pair; any other line means it is gone.
async function told($: EngineInterface, current: Host, line: string) {
  const event: unknown = JSON.parse(line);
  if (!event || typeof event !== "object") return false;
  if ("locked" in event && event.locked === true) {
    if (!await claim($, current).catch(() => false)) return false;
    $.ui.toast("Listening as @" + current.alias);
  } else if ("asks" in event && event.asks && typeof event.asks === "object") {
    const { app, code } = event.asks as Record<string, unknown>;
    // Seen even with the page closed, so the app does not wait unnoticed. One the page will not show still redraws it.
    if (validName(app) && typeof code === "string" && CODE.test(code)) $.ui.toast(app + " asks to pair with @" + current.alias);
  } else if (!("changed" in event) || event.changed !== true) return false;
  if ("locked" in event) revision++;
  else asked++;
  void readRequests($, current);
  $.ui.invalidate("ui.render");
  return true;
}

async function monitor($: EngineInterface, current: Host) {
  try {
    let partial = "";
    watching: for await (const piece of current.child) {
      if (piece.stream !== "stdout") continue;
      const lines = (partial + piece.text).split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines.filter(l => l.trim())) if (current !== host || !await told($, current, line)) break watching;
    }
  } catch {}
  finally {
    if (current === host) { retire($, current); $.ui.toast("Interactive sharing stopped"); $.ui.invalidate("ui.render"); }
  }
}

export type LocalChange = { kind: "local"; alias: string; remember?: boolean } | { kind: "off" } | { kind: "all-off" };
type Resume = { kind: "auto"; sessionId: string; names: string[]; receiver: string; pref: Preference };
export type Request = { id: string; app: string; code: string; expires: number };
// open: a name with no paired app, taken while Local is on, stays open to every app as the person allowed.
export type AppChange = { kind: "listen"; alias: string; open?: boolean } | { kind: "allow"; request: Request } | { kind: "revoke" | "forget"; app: string; alias: string };
type Change = Resume | LocalChange | AppChange;
type Outcome = { ok: boolean; message: string };
const failed = (message: string): Outcome => ({ ok: false, message });
const staleView = "Apps changed. Refresh before continuing.";
export const channelRevision = () => revision;
export const channelHost = () => host;
export const channelBusy = () => changing;
export function takeKept() {
  const name = kept;
  kept = undefined;
  return name;
}
export async function startChange($: EngineInterface, action: Resume | AppChange) {
  return change($, action);
}
export async function listening($: EngineInterface) {
  const current = host;
  return !!current && (await control($, current, { op: "state" }).catch(() => ({}))).listening === true;
}

export async function heldNames($: EngineInterface, project: string, names: string[]): Promise<string[]> {
  if (!names.length) return [];
  const root = $.plugin.root;
  const result = await $.process.run(["node", root + "/dist/channel.mjs", "held"], { cwd: root, stdin: JSON.stringify({ project, names }), timeoutMs: HELPER_MS });
  if (result.exitCode !== 0 || result.isStdoutTruncated) throw new Error("Holders unknown");
  const { held } = JSON.parse(result.stdout);
  if (!Array.isArray(held) || !held.every(n => names.includes(n))) throw new Error("Holders unknown");
  return held as string[];
}

async function readRequests($: EngineInterface, current: Host) {
  if (current !== host) return;
  const read = ++reads;
  const [state, now] = await Promise.all([control($, current, { op: "state" }).catch(() => undefined), $.clock.now()]);
  // A slower, older read would bring back a request that has ended since.
  if (current !== host || read !== reads) return;
  const found: unknown = state?.requests;
  waiting = Array.isArray(found) ? found.filter(isRequest).slice(0, MAX_REQUESTS) : [];
  const apps: unknown = state?.apps;
  seen.apps = Array.isArray(apps) ? apps.filter(validName).slice(0, MAX_APPS) : [];
  seen.listening = state?.listening === true;
  seen.since = new Map(waiting.map(r => [r.id, seen.since.get(r.id) ?? now]));
  reportApps($, appsNow());
  $.ui.invalidate("ui.render");
}

export const pairRequests = () => host && !host.local ? waiting.map(r => ({ ...r, alias: host!.alias })) : [];

export async function answerAppFromBoard($: EngineInterface, ask: unknown, allow: unknown): Promise<{ state: "done" | "refused"; say: string }> {
  const now = await $.clock.now();
  const request = waiting.find(r => r.id === ask);
  if (!request || request.expires <= now || typeof allow !== "boolean") return { state: "refused", say: "Request expired." };
  const { ok, message } = await answerRequest($, request.id, allow);
  // A program of this user can place the same answer, so an app let in is always said at the terminal too.
  if (ok && allow) $.ui.toast(message);
  return { state: ok ? "done" : "refused", say: message };
}

// The pane and the board answer the same request in the receiver.
export async function answerRequest($: EngineInterface, id: string, allowed: boolean): Promise<Outcome> {
  const current = host;
  if (!current || current.local) return failed(staleView);
  try {
    if (!allowed) {
      const result = await control($, current, { op: "decline", id }).catch(() => ({}));
      return result.ok === true ? { ok: true, message: "Declined. The app can ask again." } : failed("Request expired.");
    }
    const view = await grants($);
    const request = view.requests.find(r => r.id === id);
    if (!request) return failed("Request expired. Start pairing again in the app.");
    return await change($, { kind: "allow", request }, view);
  } finally { void readRequests($, current); }
}

const isRequest = (r: unknown): r is Request => !!r && typeof r === "object" && "id" in r && typeof r.id === "string" && UUID.test(r.id)
  && "app" in r && validName(r.app) && "code" in r && typeof r.code === "string" && CODE.test(r.code)
  && "expires" in r && Number.isSafeInteger(r.expires);

export async function grants($: EngineInterface) {
  const version = revision, current = host, seen = asked;
  const [sessionId, project] = await Promise.all([$.session.id(), projectOf($)]);
  const [pref, state, stored] = await Promise.all([preference($), (current ? control($, current, { op: "state" }) : {}) as Promise<Record<string, unknown>>, storedIn($, project)]);
  const saved = Object.fromEntries(Object.entries(stored).filter(([, p]) => p.keys.length));
  const kept = Object.keys(stored).filter(name => !stored[name]?.keys.length && name !== current?.alias);
  // A session waiting for its name shows that name's apps as held elsewhere.
  const others = Object.keys(saved).filter(name => name !== current?.alias || state.held === true);
  const held = await heldNames($, project, others);
  const apps: unknown = state.apps ?? [], requests: unknown = state.requests ?? [];
  if (changing || revision !== version || !UUID.test(sessionId) || !Array.isArray(apps) || apps.length > MAX_APPS || !apps.every(validName)
    || !Array.isArray(requests) || requests.length > MAX_REQUESTS || !requests.every(isRequest)) throw new Error(staleView);
  const remembered = others.map(name => ({ name, apps: saved[name]?.keys.map(k => k.name) ?? [], held: held.includes(name) }));
  return { version, seen, sessionId, pref, apps: apps as string[], requests: requests as Request[], remembered, kept, alias: current?.alias,
    local: !!current?.local, listening: state.listening === true, waiting: state.held === true };
}

export async function shareRelay(run: () => Promise<string>) {
  if (host || changing) return "Stop interactive sharing before starting a one-way relay.";
  revision++;
  changing = true;
  try { return await run(); } finally { changing = false; }
}

export async function stopHere($: EngineInterface) {
  listenedAs = undefined;
  const closing = endChannel($);
  const [stopped] = await Promise.all([closing, $.session.id().then(id => sessionChoice($, id, "", true))]);
  return stopped;
}

export async function channelCommand($: EngineInterface, args: string) {
  if (args === "channels") {
    try {
      if (!host && !changing) return "Interactive sharing off here. Check Settings → App access for new sessions.";
      const { alias, apps, local } = await grants($);
      if (local) return "@" + alias + " · all apps on your OS account · Settings → App access to change";
      return "@" + alias + " · " + (apps.join(", ") || "no apps yet") + " · /shipgang unshare <app> to revoke";
    } catch { return "Cannot confirm grants. Check /shipgang channels."; }
  }
  const words = args.split(/\s+/);
  const [op, alias, mode, flag, app, code, extra] = words;
  if (op === "unshare" && alias && !mode) {
    const name = host && !host.local ? host.alias : undefined;
    if (!name) return "No app pairing here. Use Settings → App access.";
    return (await change($, { kind: "revoke", app: alias, alias: name })).message;
  }
  if (op !== "share" || mode !== "--interactive" || flag !== "--app" || !alias || !app || extra) return USAGE;
  // The code is the person's to compare if the app shows one; the request is the app's by name either way.
  const wanted = code?.toUpperCase();
  if (wanted !== undefined && !CODE.test(wanted)) return USAGE;
  try {
    const view = host && !host.local && host.alias === alias ? await grants($) : undefined;
    const request = view?.requests.find(r => r.app === app && (wanted === undefined || r.code === wanted));
    if (view && request) return (await change($, { kind: "allow", request }, view)).message;
  } catch { return "Cannot confirm grants. Check /shipgang channels."; }
  const listening = await change($, { kind: "listen", alias });
  if (!listening.ok) return listening.message;
  return "Listening as @" + alias + " for 5 minutes. Start pairing in " + app + " again, then run this command again.";
}

export function updateGrant($: EngineInterface, view: Awaited<ReturnType<typeof grants>>, choice: AppChange | LocalChange) {
  return change($, choice, view);
}

// A pairing of a session that is not running is changed in the store; one that runs elsewhere is changed there.
// Read only once the name is held, so a revoke saved before is never undone.
async function claim($: EngineInterface, current: Host) {
  if (current !== host || !current.project) return false;
  const stored = pairedAs(await storedIn($, current.project), current.alias);
  const pairings = stored && { receiver: stored.receiver, keys: stored.keys };
  if ((await control($, current, { op: "listen", pairings })).ok !== true) return false;
  if (pairings) await remember($, current.project, current.alias, pairings, current.sessionId);
  return true;
}

// A session starting under the name waits until this store edit is done.
async function holdName($: EngineInterface, project: string, name: string) {
  const root = $.plugin.root;
  const child = $.process.spawn({ argv: ["node", root + "/dist/channel.mjs", "hold"], cwd: root, input: JSON.stringify({ project, name }) });
  const release = () => { void child.return({ code: null, signal: null }).catch(() => undefined); };
  const { held } = await readWithDeadline($, firstLine(child), HELPER_MS).catch(() => ({ held: false }));
  if (held === true) return release;
  release();
}

async function revokeApp($: EngineInterface, current: Host | undefined, { app, alias }: { app: string; alias: string }): Promise<Outcome> {
  if (current && !current.local && current.alias === alias) {
    const result = await control($, current, { op: "revoke", app });
    if (result.ok !== true) return failed("App revocation not confirmed.");
    if (pending?.app === app) pending = undefined;
    const left = pairingsOf(result.pairings);
    // The receiver dropped the key either way; a store that kept it lets the app in again after a restart.
    const saved = !current.project || !!left && await remember($, current.project, alias, left);
    if (result.empty) await endChannel($);
    return saved ? { ok: true, message: "Revoked " + app + "." } : failed("Revoked here, but not saved. The app may work again after a restart. Stop here, then revoke it again.");
  }
  const project = await projectOf($);
  const release = await holdName($, project, alias);
  if (!release) return failed("@" + alias + " is listening in another session. Revoke it there.");
  try {
    const pairings = pairedAs(await rememberedIn($, project), alias);
    if (!pairings?.keys.some(k => k.name === app)) return failed("No matching app. Refresh App access.");
    const left = { receiver: pairings.receiver, keys: pairings.keys.filter(k => k.name !== app) };
    if (!await remember($, project, alias, left)) return failed("App revocation not confirmed.");
    return { ok: true, message: "Revoked " + app + "." };
  } finally { release(); }
}

// Kept names have no app to revoke, so they are forgotten whole; never one a live session holds.
async function forgetName($: EngineInterface, current: Host | undefined, alias: string): Promise<Outcome> {
  const project = await projectOf($);
  const release = current?.alias === alias ? undefined : await holdName($, project, alias);
  if (!release) return failed("@" + alias + " is listening. Stop it first.");
  const result = await forget($, project, alias).finally(() => release());
  return result === "forgot" ? { ok: true, message: "Forgot @" + alias }
    : failed(result === "paired" ? "@" + alias + " has a paired app now, so it is kept." : "Not forgotten. Refresh App access.");
}

async function change($: EngineInterface, action: Change, view?: Awaited<ReturnType<typeof grants>>): Promise<Outcome> {
  if (changing || (view && view.version !== revision)) return failed(staleView);
  changing = true;
  const version = ++revision;
  try {
    const current = host;
    const sessionId = await $.session.id();
    if (revision !== version || view && view.sessionId !== sessionId) return failed(staleView);
    if (action.kind === "all-off") {
      if (!view) return failed(staleView);
      await stopAllLocal($, view.pref);
      if (current?.local && host === current) await endChannel($).catch(() => false);
      return { ok: true, message: "Local off · paired apps unchanged" };
    }
    if (action.kind === "off") {
      if (!current?.local || !view?.local) return failed(staleView);
      await stopHere($);
      return { ok: true, message: "Local off here · turn it on again in App access" };
    }
    if (action.kind === "auto" && (current || sessionId !== action.sessionId)) return failed(staleView);
    if (action.kind === "revoke") return await revokeApp($, current, action);
    if (action.kind === "forget") return await forgetName($, current, action.alias);
    if (current?.local) {
      if (action.kind !== "local" || !action.remember || !view?.local || current.alias !== action.alias) return failed("Stop local sharing before pairing apps.");
      if (!await rememberLocal($, view.pref)) return failed(staleView);
      return { ok: true, message: "Local on for future sessions" };
    }
    if (action.kind === "allow") {
      const { request } = action;
      if (!current || !view || view.alias !== current.alias) return failed(staleView);
      if (request.expires <= await $.clock.now()) return failed("Request expired. Start pairing again in the app.");
      const result = await control($, current, { op: "allow", id: request.id, code: request.code });
      if (result.ok !== true) return failed(result.error === "expired" ? "Request expired. Start pairing again in the app." : unavailable);
      const pairings = pairingsOf(result.pairings);
      const saved = !!pairings && !!current.project && await remember($, current.project, current.alias, pairings, current.sessionId);
      return { ok: true, message: "Paired " + request.app + " with @" + current.alias + (saved ? "" : " for this session only")
        + ". Questions may cost money. Replies go straight to the app." };
    }
    if (action.kind === "local" && (!view || current)) return failed("Stop app pairing here first.");
    const alias = action.kind === "auto" ? action.names[0] : action.alias;
    if (!validName(alias)) return failed("Invalid session name.");
    if (alias.includes("@")) return failed(NO_AT + ".");
    if (current) {
      if (action.kind !== "listen" || current.alias !== alias) return failed("Stop sharing here first.");
      const result = await control($, current, { op: "window" });
      return result.ok === true ? { ok: true, message: "Listening as @" + alias } : failed(unavailable);
    }
    if ((await $.state.get({ plugin: "shipgang", key: "share" })).value?.value) {
      return failed("Stop the one-way relay with /shipgang unshare first.");
    }
    const socketPath = (await $.env.get("CLAUDE_CODE_MESSAGING_SOCKET"))?.replace(/^uds:/, "");
    if (!socketPath || !UUID.test(sessionId)) return failed("Local inbox unavailable. Check Claude messaging.");
    const issue = await toolIssue($);
    if (issue) return failed(issue);
    // A name taken while Local is on stays open to every app, as the person allowed.
    const open = action.kind === "listen" && action.open ? await localHere($) : undefined;
    // Local went off after the caller looked: an open name must not become a pairing window instead.
    if (action.kind === "listen" && action.open && !open) return failed("Local is off now, so @" + alias + " is not open to every app.");
    const pref = action.kind === "auto" ? action.pref : action.kind === "local" ? view?.pref : open;
    if (pref) {
      const latest = await preference($);
      if (latest.epoch !== pref.epoch || latest.version !== pref.version || latest.automatic !== pref.automatic) return failed(staleView);
    }
    if (await $.session.id() !== sessionId || revision !== version) return failed(staleView);
    const key = crypto.randomUUID();
    const root = $.plugin.root;
    const local = action.kind !== "listen" || !!open;
    const taken = action.kind === "listen";
    const project = await projectOf($);
    const stored = open ? pairedAs(await storedIn($, project), alias) : undefined;
    const receiver = open ? stored?.receiver ?? crypto.randomUUID().replaceAll("-", "")
      : action.kind === "auto" ? action.receiver : (await ownId($, sessionId)).receiver;
    const access = local ? { access: "local", epoch: pref?.epoch, deferred: action.kind === "local", names: action.kind === "auto" ? action.names : [alias], receiver }
      : { access: "pair" };
    const child = $.process.spawn({ argv: ["node", root + "/dist/channel.mjs", "serve"], cwd: root,
      input: JSON.stringify({ key, name: alias, ...access, project, sessionId, socketPath }) });
    const next: Host = host = { child, local, taken, key, alias, sessionId, identity: "", project };
    let locked = false;
    try {
      let named: string;
      ({ identity: next.identity, locked, name: named, receiver: next.receiver } = await readWithDeadline($, childIdentity(child), HELPER_MS));
      next.alias = named;
      if (locked && !await claim($, next)) throw new Error(unavailable);
      // Read once the name is held, so a revoke saved meanwhile is kept.
      const keys = open && pairedAs(await storedIn($, project), named)?.keys;
      if (open && (next.receiver !== receiver || !await remember($, project, named, { receiver, keys: keys || [] }, sessionId, true))) throw new Error(unavailable);
      if (!taken && next.receiver === receiver) await saveId($, sessionId, { receiver, alias: named });
    } catch {
      if (host === next) await endChannel($);
      return failed(unavailable);
    }
    if (host !== next || revision !== version) return failed(unavailable);
    void monitor($, next).catch(() => undefined);
    if (taken) listenedAs = alias;
    if (taken && !local && !locked) return { ok: true, message: "Waiting for @" + alias + ": another session listens under it; this one takes over when it ends" };
    // Only once this session listens: a start that failed leaves it to its automatic listener.
    if (action.kind !== "auto" && (!open || await stoppedHere($, sessionId))) await sessionChoice($, sessionId);
    if (host !== next || revision !== version) return failed(unavailable);
    if (action.kind === "local" && view) {
      try {
        await sessionChoice($, sessionId, alias);
        if (host !== next || revision !== version) return failed(unavailable);
        if (action.remember && !await rememberLocal($, view.pref)) throw new Error(staleView);
        if (host !== next || revision !== version) return failed(unavailable);
        if (!(await control($, next, { op: "enable" })).ok) throw new Error(unavailable);
      } catch {
        if (host === next) await endChannel($);
        return failed("Local change unconfirmed. Check Sharing in App access before retrying.");
      }
    }
    return { ok: true, message: (local ? "Sharing @" : "Listening as @") + next.alias };
  } catch { return failed("Channel change unconfirmed. Check /shipgang channels before retrying."); }
  finally {
    changing = false;
    // A revoke tells no event; the board must still lose the wire.
    if (host) void readRequests($, host);
  }
}

/** The board's cut of an app's wire: what /shipgang unshare <app> does. */
export async function unshareFromBoard($: EngineInterface, app: string): Promise<{ state: "done" | "refused"; say: string }> {
  const current = host;
  if (!current || current.local) return { state: "refused", say: "no app is paired here" };
  const { ok, message } = await change($, { kind: "revoke", app, alias: current.alias });
  return { state: ok ? "done" : "refused", say: message };
}

// The pending question can change across an await.
async function closeOpen($: EngineInterface, q: Question | undefined, body: { op: "busy"; entered?: false } | { op: "unanswered" }) {
  const current = host;
  if (pending === q) pending = undefined;
  if (!current || !q) return;
  const close = () => control($, current, { ...body, ticket: q.ticket });
  // A retry is safe because close is idempotent for this ticket.
  await close().catch(close).catch(() => undefined);
}

export function channelHooks(on: On) {
  replyChecks(on, () => host && !changing ? pending : undefined);
  answerLock(on);
  on("turn.complete", async ($, e, next) => {
    const q = pending;
    if (endTurn($, e) && q?.entered) await closeOpen($, q, { op: "unanswered" });
    return next(e);
  });
  on("session.receive", async ($, e, next) => {
    const current = host;
    const delivery = e.origin.kind === "peer" && e.agentId === undefined && wakeIn(e.text);
    if (!delivery) return next(e);
    const { wake, frame } = delivery;
    const stale = { consumed: "Unavailable ShipGang question" };
    if (!current) return stale;
    let found: Question & { text: string; kind?: string };
    try { found = await control($, current, { op: "identify", wake, busy: busyFor() }); }
    catch {
      // It may have been identified all the same. Don't leave the app waiting for a turn that won't come.
      return control($, current, { op: "busy", ticket: wake }).then(() => stale, () => stale);
    }
    if (!found.ticket || !UUID.test(found.ticket) || !(found.deadline > await $.clock.now()) || current !== host
      || typeof found.text !== "string" || !validName(found.app) || !validName(found.threadId)) return stale;
    const { text: asked, kind, ...rest } = found;
    // Without pairing an app names itself; a paired app's name is the one the person allowed.
    const q: Question = pending = { ...rest, app: current.local ? found.app + " (unverified)" : found.app, notice: kind === "notice" };
    received(q);
    seen.asked.set(found.app, await $.clock.now());
    reportApps($, appsNow());
    const text = questionPrompt(q, asked, await $.clock.now());
    const result = await next({ ...e, text: frame(text) });
    if (result.consumed !== undefined) await closeOpen($, q, { op: "busy" });
    return result;
  });
  // A turn can start between receipt and delivery.
  on("prompt.submit", async ($, e, next) => {
    const turnId = typedInto(e), q = pending;
    noteTyped(e);
    const waiting = typedWaiting();
    if (turnId) {
      // Not together: the abort would stop this call too.
      await closeOpen($, q, { op: "busy" });
      await $.turn.abort({ turnId }).catch(() => { if (typedInto(e)) $.ui.toast("Claude is still answering an app · press Esc, then send again"); });
    }
    const asked = e.origin.kind === "peer" ? tickets(e.text) : [];
    if (!asked.length) return next(e);
    const open = q && asked.includes(q.ticket) && host && await control($, host, { op: "enter", ticket: q.ticket }).catch(() => undefined);
    if (!q || !open?.ok || pending !== q) {
      // Claude Code submits held messages together, and a drop costs the others their turn too.
      if (!q?.entered) await closeOpen($, q, { op: "busy", entered: false });
      return { drop: "The app's question was already closed." };
    }
    if (e.turnId ? !q.work || busyFor() === "all" : !q.work && (waiting || typedWaiting())) {
      await closeOpen($, q, { op: "busy", entered: false });
      return { drop: "Claude is busy. The app was told to try again." };
    }
    q.entered = true;
    if (!e.turnId) enter(e.text);
    const entered = await next(e);
    if ("drop" in entered && entered.drop !== undefined) {
      if (!e.turnId) leave();
      await closeOpen($, q, { op: "busy", entered: false });
      return entered;
    }
    const current = host;
    const shown = current && await control($, current, { op: "shown", ticket: q.ticket }).catch(() => undefined);
    // A notice ends once shown; nothing more is sent for it.
    if (shown?.done === true && pending === q) pending = undefined;
    return entered;
  });
  for (const tool of [TOOL, SEARCH]) on("tool.offer", { tool }, (_, e, next) =>
    e.agentId !== undefined || e.subagentType || (e.for === "call" && (!pending || pending.notice))
      ? { isOffered: false } : next(e)).catch(() => ({ isOffered: false }));
  on("tool.run", { tool: TOOL }, async ($, e) => {
    const current = host, q = pending, answer = e.answer;
    if (!current || !q || e.agentId !== undefined || q.replying || e.ticket !== q.ticket || !validReply(answer)) return expired;
    // Keep the ticket closable while the reply receipt is outstanding.
    q.replying = true;
    const done = await reply($, q, answer, body => control($, current, body)).catch(() => unconfirmed);
    if (done !== unconfirmed && pending === q) pending = undefined;
    return done;
  }).catch(() => unconfirmed);
}
