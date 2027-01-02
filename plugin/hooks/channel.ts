import type { EngineInterface, On } from "claude-code";
import { MAX_APPS, UUID } from "../shared/channel";
import { expired, NO_AT, questionPrompt, reply, replyChecks, SEARCH, toolIssue, TOOL, unconfirmed, validName, validReply, wakeIn, type Question } from "./channel-tools";
import { localHere, preference, rememberLocal, sessionChoice, stopAllLocal, stoppedHere, type Preference } from "./local-default";
import { answerLock, busyFor, endTurn, enter, leave, noteTyped, received, tickets, typedInto, typedWaiting } from "./answer-lock";
import { readWithDeadline } from "./deadline";
import { forget, pairedAs, pairingsOf, projectOf, remember, rememberedIn, storedIn } from "./remembered";
import { keepId, ownId, saveId } from "./own-name";
import { askHub, handOver, Leaving, startHub, Unreachable, type Wake } from "../contacts/hooks/hub";
import { heldNames, holdName } from "./name-locks";
import { reportApps, type App } from "./live-feed";

const CLOSE_MS = 500;
const HELPER_MS = 2500;
const OPEN_MS = 8000;
// The most Claude Code gives a request; the background process answers before.
const NEXT_MS = 600_000;
const SPREAD_MS = 500, BACKOFF_MS = 500, BACKOFF_MAX_MS = 30_000, TRIES = 8, CHANGING_MS = 100;
// One that listened this long ends the row of crashes before it.
const STEADY_MS = 60_000;
// The session that held the name comes back to it first.
const AFTER_HOLDER_MS = 2000;
export const CODE = /^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/;
const MAX_REQUESTS = 16;
const unavailable = "Sharing unconfirmed. Refresh Apps and check local messaging.";
// taken: a name chosen on purpose, whose id belongs to the project and name; otherwise the id is the session's.
// input: what the listener was asked for, to ask for it again. unsaved: a revoke that the store may not have yet.
// waits: another session holds the name. tries: starts of the listener since the background process last answered for it. since: when it last listened.
type Host = { local: boolean; taken: boolean; open: boolean; sessionId: string; key: string; socket: string; alias: string; project: string; receiver?: string;
  input: { names: string[]; receiver: string; deferred: boolean } & Record<string, unknown>; unsaved?: boolean; over?: boolean; waits?: boolean; tries: number; since?: number };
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
  const { key, sessionId, socket } = current;
  const result = await askHub($, socket, "/listen/control", { key, data: { ...body, sessionId } }, HELPER_MS);
  if (current !== host) throw new Error("Channel offline");
  return result;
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
  current.over = true;
  await leaveHub($, current);
  retire($, current);
  return true;
}

// Ends an unread question and frees the name before it answers.
async function leaveHub($: EngineInterface, { socket, key }: Host) {
  if (socket) await readWithDeadline($, askHub($, socket, "/listen/close", { key }, HELPER_MS), CLOSE_MS).catch(() => undefined);
}

// It says when it takes its name, when an app asks to pair and when a question waits; anything else means it is not ours.
async function told($: EngineInterface, current: Host, event: unknown) {
  if (!event || typeof event !== "object") return false;
  if ("wake" in event) {
    void handOver($, current, event.wake as Wake);
    return true;
  }
  if ("locked" in event && event.locked === true) {
    if (!await claim($, current).catch(() => false)) return false;
    current.waits = false;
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

// The open request is this session's presence there, so the next one goes before this one's events are handled.
async function monitor($: EngineInterface, current: Host) {
  let at = 0;
  const next = () => askHub($, current.socket, "/listen/next", { key: current.key, after: at }, NEXT_MS).catch(() => undefined);
  const here = () => current === host && !current.over;
  watching: for (let asking = next();;) {
    // A request alone can break, as after a sleep; the listener waits a moment for the next one.
    const result = await asking ?? (here() ? await next() : undefined);
    if (!here()) return;
    if (result?.ended === true) break;
    if (!result || !Array.isArray(result.events)) {
      if (!await listenAgain($, current)) break;
      at = 0;
      asking = next();
      continue;
    }
    current.tries = 0;
    at = Number(result.at);
    asking = next();
    for (const event of result.events) {
      const ours = await told($, current, event).catch(() => false);
      if (!here()) return;
      if (!ours) break watching;
    }
  }
  if (!here()) return;
  await endChannel($);
  $.ui.toast("Interactive sharing stopped");
  $.ui.invalidate("ui.render");
}

// The background process crashed or gave way to a newer one. A question open there ended unknown for its app.
async function listenAgain($: EngineInterface, current: Host) {
  pending = undefined;
  waiting = [];
  Object.assign(seen, { listening: false, since: new Map() });
  reportApps($, appsNow());
  if (current.since !== undefined && await $.clock.now() - current.since > STEADY_MS) current.tries = 0;
  for (let i; (i = current.tries++) < TRIES;) {
    // Every session comes at once; the first to start it serves the rest.
    await $.clock.sleep((i ? Math.min(BACKOFF_MS * 2 ** (i - 1), BACKOFF_MAX_MS) : Math.random() * SPREAD_MS) + (current.waits ? AFTER_HOLDER_MS : 0));
    while (changing) await $.clock.sleep(CHANGING_MS);
    // Listening again reads the stored pairings, which may still let in an app that was revoked.
    if (current !== host || current.over || current.unsaved) return false;
    changing = true;
    revision++;
    try {
      await listen($, current);
      void readRequests($, current);
      return true;
    } catch {}
    finally { changing = false; }
  }
  return false;
}

// Has the background process listen for this session, and resolves whether it holds the name.
async function listen($: EngineInterface, current: Host) {
  const { project, sessionId, input } = current;
  const open = async () => {
    current.socket = await startHub($);
    current.key = crypto.randomUUID();
    return askHub($, current.socket, "/listen/open", { ...input, key: current.key, project, sessionId }, OPEN_MS);
  };
  try {
    const { name, locked, receiver } = await open().catch(error => { if (error instanceof Leaving) return open(); throw error; });
    if (!validName(name)) throw new Error("Channel not ready");
    current.alias = name;
    current.receiver = typeof receiver === "string" ? receiver : undefined;
    if (locked === true && !await claim($, current)) throw new Error(unavailable);
    // Read once the name is held, so a revoke saved meanwhile is kept.
    const keys = current.open && pairedAs(await storedIn($, project), name)?.keys;
    if (current.open && (receiver !== input.receiver || !await remember($, project, name, { receiver: input.receiver, keys: keys || [] }, sessionId, true))) throw new Error(unavailable);
    if (!current.taken && receiver === input.receiver) await saveId($, sessionId, { receiver: input.receiver, alias: name });
    if (current !== host || current.over) throw new Error(unavailable);
    current.waits = !current.local && locked !== true;
    current.since = await $.clock.now();
    return locked === true;
  } catch (error) {
    await leaveHub($, current);
    throw error;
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

export function updateGrant($: EngineInterface, view: Awaited<ReturnType<typeof grants>>, choice: AppChange | LocalChange) {
  return change($, choice, view);
}

// A pairing of a session that is not running is changed in the store; one that runs elsewhere is changed there.
// Read only once the name is held, so a revoke saved before is never undone.
async function claim($: EngineInterface, current: Host) {
  if (current !== host) return false;
  const stored = pairedAs(await storedIn($, current.project), current.alias);
  const pairings = stored && { receiver: stored.receiver, keys: stored.keys };
  if ((await control($, current, { op: "listen", pairings })).ok !== true) return false;
  if (pairings) await remember($, current.project, current.alias, pairings, current.sessionId);
  return true;
}

async function revokeApp($: EngineInterface, current: Host | undefined, { app, alias }: { app: string; alias: string }): Promise<Outcome> {
  if (current && !current.local && current.alias === alias) {
    const { unsaved } = current;
    current.unsaved = true;
    const result = await control($, current, { op: "revoke", app });
    // Revoked there before, when its answer was lost: the store may still have the app.
    const gone = result.error === "unavailable" && (await control($, current, { op: "state" })).listening === true;
    const stored = gone ? pairedAs(await storedIn($, current.project), alias) : undefined;
    if (gone ? !unsaved && !stored?.keys.some(k => k.name === app) : result.ok !== true) {
      current.unsaved = unsaved;
      return failed(gone ? "No matching app. Refresh App access." : "App revocation not confirmed.");
    }
    if (pending?.app === app) pending = undefined;
    const left = gone ? stored && { receiver: stored.receiver, keys: stored.keys.filter(k => k.name !== app) } : pairingsOf(result.pairings);
    // The receiver dropped the key either way; a store that kept it lets the app in again after a restart.
    const saved = gone && !stored || !!left && await remember($, current.project, alias, left);
    current.unsaved = !saved;
    if (left && !left.keys.length) await endChannel($);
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
      const saved = !!pairings && await remember($, current.project, current.alias, pairings, current.sessionId);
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
    const local = action.kind !== "listen" || !!open;
    const taken = action.kind === "listen";
    const project = await projectOf($);
    const stored = open ? pairedAs(await storedIn($, project), alias) : undefined;
    const receiver = open ? stored?.receiver ?? crypto.randomUUID().replaceAll("-", "")
      : action.kind === "auto" ? action.receiver : (await ownId($, sessionId)).receiver;
    const names = action.kind === "auto" ? action.names : [alias];
    const next: Host = host = { local, taken, open: !!open, key: "", socket: "", alias, sessionId, project, tries: 0,
      input: { access: local ? "local" : "pair", name: alias, names, receiver, deferred: action.kind === "local", epoch: pref?.epoch, socketPath } };
    let locked = false;
    try { locked = await listen($, next); }
    catch (error) {
      if (host === next) await endChannel($);
      return failed(error instanceof Unreachable ? error.message : unavailable);
    }
    // To come back under the name apps know it by, if that is still free then.
    next.input.names = [...new Set([next.alias, ...names])];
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
        next.input.deferred = false;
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
