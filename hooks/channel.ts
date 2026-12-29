import type { EngineInterface, On } from "claude-code";
import { CODE, isOffer, LOCAL_APP, MAX_APPS, NAME, UUID, type PairOffer } from "../shared/channel";
import { childIdentity, closedRequest, draftChecks, expired, questionPrompt, reply, SEARCH, toolIssue, TOOL, unconfirmed, validReply, wakeIn, type Question } from "./channel-tools";
import { automaticLocal, preference, rememberLocal, saveAuto, savedAuto, sessionChoice, stopAllLocal, type Preference } from "./local-default";
import { answerLock, busyFor, endTurn, enter, leave, noteTyped, received, tickets, typedInto, typedWaiting } from "./answer-lock";
import { readWithDeadline } from "./deadline";

const CLOSE_MS = 500;
const HELPER_MS = 2500;
const USAGE = "Usage: /shipgang share <alias> --interactive --app <app> <pairing fingerprint>";
const unavailable = "Sharing unconfirmed. Refresh Apps and check local messaging.";
type Host = { local: boolean; auto?: boolean; sent: number; sessionId: string; key: string; alias: string; identity: string; child: ReturnType<EngineInterface["process"]["spawn"]> };
let host: Host | undefined;
let pending: Question | undefined;
let revision = 0;
let changing = false;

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

function retire(current: Host) {
  if (host !== current) return;
  host = pending = undefined;
  revision++;
}

export async function endChannel($: EngineInterface) {
  revision++;
  const current = host;
  if (!current) return false;
  // A stream return can queue behind an outstanding pull. Revoke before waiting for teardown.
  const stopped = current.identity && await readWithDeadline($, control($, current, { op: "stop" }), CLOSE_MS).catch(() => undefined);
  retire(current);
  const closing = current.child.return({ code: null, signal: null });
  if (stopped?.ok === true) void closing.catch(() => undefined);
  else await readWithDeadline($, closing, CLOSE_MS);
  return true;
}

async function monitor($: EngineInterface, current: Host) {
  try {
    for await (const piece of current.child) if (piece.stream === "stdout" && piece.text.trim()) break;
  } catch { /* Unload also ends the child. */ }
  finally {
    if (current === host) { retire(current); $.ui.toast("Interactive sharing stopped"); $.ui.invalidate("ui.render"); }
  }
}

export type LocalChange = { kind: "local"; alias: string; remember?: boolean } | { kind: "off" } | { kind: "all-off" } | { kind: "auto-reply"; on: boolean };
type Resume = { kind: "auto"; sessionId: string; alias: string; pref: Preference };
type Change = Resume | LocalChange | { kind: "revoke"; app: string } | { kind: "pair"; app: string; alias: string; code: string; offer?: PairOffer };
type Outcome = { ok: boolean; message: string };
const failed = (message: string): Outcome => ({ ok: false, message });
const staleView = "Apps changed. Refresh before continuing.";
export const channelRevision = () => revision;

export async function grants($: EngineInterface) {
  const version = revision, current = host;
  const sessionId = await $.session.id();
  const [pref, result] = await Promise.all([preference($), current ? control($, current, { op: "list" }) : { apps: [] }]);
  const apps: string[] = result.apps;
  if (changing || revision !== version || !UUID.test(sessionId) || !Array.isArray(apps)
    || apps.length > MAX_APPS || !apps.every(a => typeof a === "string" && NAME.test(a))) throw new Error(staleView);
  return { version, sessionId, pref, apps, alias: current?.alias, local: !!current?.local, auto: !!current?.auto, sent: current?.sent ?? 0 };
}

export async function shareRelay(run: () => Promise<string>) {
  if (host || changing) return "Stop interactive sharing before starting a one-way relay.";
  revision++;
  changing = true;
  try { return await run(); } finally { changing = false; }
}

export async function stopHere($: EngineInterface) {
  const closing = endChannel($);
  const [stopped] = await Promise.all([closing, $.session.id().then(id => Promise.all([sessionChoice($, id), saveAuto($, id)]))]);
  return stopped;
}

export function scheduleLocal($: EngineInterface, expected?: string) {
  const version = revision;
  // Defer host tool discovery until the interactive session has finished loading.
  const START_MS = 750;
  $.clock.after(START_MS, async () => {
    if (version !== revision || host || changing) return;
    try {
      const setup = await automaticLocal($, expected);
      if (!setup || version !== revision || host || changing) return;
      const result = await change($, { kind: "auto", ...setup });
      $.ui.toast(result.ok ? "Local on · apps can ask Claude for work · Settings → App access" : "Local not started · " + result.message);
      $.ui.invalidate("ui.render");
    } catch { $.ui.toast("Cannot check Local sharing · open Settings → App access"); }
  });
}

export async function channelCommand($: EngineInterface, args: string) {
  if (args === "channels") {
    try {
      if (!host && !changing) return "Interactive sharing off here. Check Settings → App access for new sessions.";
      const { alias, apps, local, auto } = await grants($);
      if (local) return "@" + alias + " · all apps on your OS account · auto reply " + (auto ? "on" : "off") + " · Settings → App access to change";
      return "@" + alias + " · " + apps.join(", ") + " · /shipgang unshare <app> to revoke";
    } catch { return "Cannot confirm grants. Check /shipgang channels."; }
  }
  const [op, alias, mode, flag, app, code, extra] = args.split(/\s+/);
  if (op === "unshare" && alias && !mode) return (await change($, { kind: "revoke", app: alias })).message;
  if (op !== "share" || mode !== "--interactive" || flag !== "--app" || !alias || !app || !code || extra) return USAGE;
  return (await change($, { kind: "pair", alias, app, code })).message;
}

export function updateGrant($: EngineInterface, view: Awaited<ReturnType<typeof grants>>, choice: PairOffer | string | LocalChange) {
  if (typeof choice === "object" && "kind" in choice) return change($, choice, view);
  return change($, typeof choice === "string" ? { kind: "revoke", app: choice }
    : { kind: "pair", app: choice.app, alias: choice.alias, code: choice.code, offer: choice }, view);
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
      return { ok: true, message: "Local off here." };
    }
    if (action.kind === "auto-reply") {
      const { on } = action;
      if (!current?.local || !view?.local) return failed(staleView);
      const set = async (value: boolean) => {
        if ((await control($, current, { op: "auto", on: value })).ok !== true) throw new Error(unavailable);
        current.auto = value;
      };
      // Stop first when turning off. Never keep an unsaved grant when turning on.
      if (!on) await set(false);
      await saveAuto($, sessionId, on ? view.pref.epoch : undefined);
      if (on) await set(true);
      return { ok: true, message: on ? "Auto reply on here" : "You review every reply" };
    }
    if (action.kind === "auto" && (current || sessionId !== action.sessionId)) return failed(staleView);
    if (current?.local) {
      if (action.kind !== "local" || !action.remember || !view?.local || current.alias !== action.alias) return failed("Stop local sharing before pairing apps.");
      if (!await rememberLocal($, view.pref)) return failed(staleView);
      return { ok: true, message: "Local on for future sessions" };
    }
    if (action.kind === "local" && (!view || current)) return failed("Revoke paired apps first.");
    if (action.kind === "revoke") {
      const { app } = action;
      if (!NAME.test(app)) return failed(USAGE);
      if (!current) return failed("No matching app. Check /shipgang channels.");
      const result = await control($, current, { op: "revoke", app });
      if (result.ok !== true) return failed("App revocation not confirmed.");
      if (pending?.app === app) pending = undefined;
      if (result.empty) await endChannel($);
      return { ok: true, message: "Revoked " + app + "." };
    }
    const { alias } = action;
    if (!NAME.test(alias)) return failed("Invalid session alias.");
    if (action.kind === "pair") {
      if (!NAME.test(action.app) || !CODE.test(action.code)) return failed(USAGE);
      if (view && (!isOffer(action.offer) || action.offer.expires <= await $.clock.now())) return failed("Request expired. Start a new request in the app.");
    }
    if (!current && (await $.state.get({ plugin: "shipgang", key: "share" })).value?.value) {
      return failed("Stop the one-way relay with /shipgang unshare first.");
    }
    if (current && current.alias !== alias) return failed("Use the current alias or /shipgang unshare first.");
    const socketPath = (await $.env.get("CLAUDE_CODE_MESSAGING_SOCKET"))?.replace(/^uds:/, "");
    if (!socketPath || !UUID.test(sessionId)) return failed("Local inbox unavailable. Check Claude messaging.");
    const issue = await toolIssue($);
    if (issue) return failed(issue);
    const pref = action.kind === "auto" ? action.pref : action.kind === "local" ? view?.pref : undefined;
    if (pref) {
      const latest = await preference($);
      if (latest.epoch !== pref.epoch || latest.version !== pref.version || latest.automatic !== pref.automatic) return failed(staleView);
    }
    if (await $.session.id() !== sessionId || revision !== version) return failed(staleView);
    if (!current && action.kind !== "auto") await Promise.all([sessionChoice($, sessionId), saveAuto($, sessionId)]);
    if (revision !== version) return failed(staleView);
    if (current) {
      if (action.kind !== "pair") return failed(staleView);
      const { app, code, offer } = action;
      const result = await control($, current, { op: "grant", app, code, offer });
      if (result.ok !== true) return failed(result.error === "expired" ? closedRequest : unavailable);
    } else {
      const key = crypto.randomUUID();
      const root = $.plugin.root;
      const local = action.kind !== "pair";
      const access = local ? { access: "local", epoch: pref?.epoch, deferred: action.kind === "local" }
        : { app: action.app, code: action.code, offer: action.offer };
      const child = $.process.spawn({ argv: ["node", root + "/dist/channel.mjs", "serve"], cwd: root,
        input: JSON.stringify({ key, alias, ...access, sessionId, socketPath }) });
      const next: Host = host = { child, local, key, alias, sessionId, identity: "", sent: 0 };
      try { next.identity = await readWithDeadline($, childIdentity(child), HELPER_MS); }
      catch (error) {
        if (host === next) await endChannel($);
        return failed(error instanceof Error && error.message === closedRequest ? closedRequest : unavailable);
      }
      if (host !== next || revision !== version) return failed(unavailable);
      void monitor($, next).catch(() => undefined);
      if (action.kind === "auto" && await savedAuto($, sessionId, action.pref.epoch)) {
        next.auto = (await control($, next, { op: "auto", on: true })).ok === true;
      }
      if (action.kind === "local" && view) {
        try {
          await sessionChoice($, sessionId, alias);
          if (host !== next || revision !== version) return failed(unavailable);
          if (action.remember && !await rememberLocal($, view.pref)) throw new Error(staleView);
          if (host !== next || revision !== version) return failed(unavailable);
          if (!(await control($, next, { op: "enable" })).ok) throw new Error(unavailable);
        } catch {
          if (host === next) await endChannel($);
          return failed("Local change unconfirmed. Check Here and New before retrying.");
        }
      }
    }
    if (action.kind !== "pair") return { ok: true, message: "Sharing @" + alias };
    const { app } = action;
    return { ok: true, message: "Paired " + app + " with @" + alias + ". Questions may cost money. Review replies before release. /shipgang unshare " + app + " to revoke." };
  } catch { return failed("Channel change unconfirmed. Check /shipgang channels before retrying."); }
  finally { changing = false; }
}

/** Names its question: another one can have opened during an await. */
async function closeOpen($: EngineInterface, q: Question | undefined, body: { op: "busy" } | { op: "answer"; text: null }) {
  const current = host;
  if (pending === q) pending = undefined;
  if (!current || !q) return;
  const close = () => control($, current, { ...body, ticket: q.ticket });
  // Closing twice is harmless. Not closing leaves the app waiting.
  await close().catch(close).catch(() => undefined);
}

export function channelHooks(on: On) {
  draftChecks(on, () => host && !changing ? pending : undefined);
  answerLock(on);
  on("turn.complete", async ($, e, next) => {
    // The app would otherwise wait out its limit, and a later reply would come from a turn without the lock.
    const q = pending;
    if (endTurn($, e) && q?.entered) await closeOpen($, q, { op: "answer", text: null });
    return next(e);
  });
  on("session.receive", async ($, e, next) => {
    const current = host;
    const delivery = e.origin.kind === "peer" && e.agentId === undefined && wakeIn(e.text);
    if (!delivery) return next(e);
    const { wake, frame } = delivery;
    const stale = { consumed: "Unavailable ShipGang question" };
    if (!current) return stale;
    let found: Question & { text: string };
    try { found = await control($, current, { op: "identify", wake, busy: busyFor() }); }
    catch {
      // It may have been identified all the same. Don't leave the app waiting for a turn that won't come.
      return control($, current, { op: "busy", ticket: wake }).then(() => stale, () => stale);
    }
    if (!found.ticket || !UUID.test(found.ticket) || !(found.deadline > await $.clock.now()) || current !== host
      || typeof found.text !== "string" || (current.local ? found.app !== LOCAL_APP : !NAME.test(found.app)) || !NAME.test(found.threadId)) return stale;
    const { text: asked, ...rest } = found;
    const q: Question = pending = { ...rest, app: current.local ? "local app (unverified)" : found.app };
    received(q);
    const text = questionPrompt(q, asked, await $.clock.now());
    const result = await next({ ...e, text: frame(text) });
    if (result.consumed !== undefined) await closeOpen($, q, { op: "busy" });
    return result;
  });
  // A turn can start between receipt and delivery.
  on("prompt.submit", async ($, e, next) => {
    // The person comes first: end the answer turn, so their words get a turn without the lock.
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
      if (!q?.entered) await closeOpen($, q, { op: "busy" });
      return { drop: "The app's question was already closed." };
    }
    if (e.turnId ? !q.work || busyFor() === "all" : !q.work && (waiting || typedWaiting())) {
      await closeOpen($, q, { op: "busy" });
      return { drop: "Claude is busy. The app was told to try again." };
    }
    q.entered = true;
    if (!e.turnId) enter(e.text);
    const entered = await next(e);
    if ("drop" in entered && entered.drop !== undefined) {
      if (!e.turnId) leave();
      await closeOpen($, q, { op: "busy" });
    }
    return entered;
  });
  for (const tool of [TOOL, SEARCH]) on("tool.offer", { tool }, (_, e, next) =>
    e.agentId !== undefined || e.subagentType || (e.for === "call" && !pending)
      ? { isOffered: false } : next(e)).catch(() => ({ isOffered: false }));
  on("tool.run", { tool: TOOL }, async ($, e) => {
    const current = host, q = pending, answer = e.answer;
    if (!current || !q || e.agentId !== undefined || q.replying || e.ticket !== q.ticket || !validReply(answer)) return expired;
    // Stays pending, so the question can still be closed if the person types, the turn ends or this reply can't be confirmed.
    q.replying = true;
    const done = await reply($, q, answer, { send: body => control($, current, body), live: () => current === host, sent: () => { current.sent++; } }).catch(() => unconfirmed);
    if (done !== unconfirmed && pending === q) pending = undefined;
    return done;
  }).catch(() => unconfirmed);
}
