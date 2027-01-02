import type { EngineInterface, On, SessionState } from "claude-code";
import { SERVER } from "./model";
import { liveInstance as instanceOf } from "../shared/live-instance";
import type { Here } from "../contacts/hooks/deliver";
import { ANY, PREFIX } from "../contacts/hooks/names";
import { isTerminal } from "../contacts/hooks/relay-messages";
import { outgoing, workAnswered, workAsked, workBegan, workCalled, workNow, workOver } from "./live-work";

// What this session sends, for viewers outside Claude Code. Hooks never wait on the server: a report rides behind the event.
const QUEUE_MAX = 200;
const CONTACTS_MAX = 20;
// As long as talk stays in the live file.
const CONTACT_MS = 3_600_000;
// The server connects after session.start; a few retries cover that without a timer when nothing is waiting.
const FIRST_RETRY_MS = 500;
const RETRIES = 6;
const RETRY_MS = Array.from({ length: RETRIES }, (_, i) => FIRST_RETRY_MS * 2 ** i);
// A busy session makes many calls, and each report becomes a write that every open board reads: what changed meanwhile goes together.
const WORK_MS = 1000;
type Talk = { id: string; at: number; by?: string; to?: string; from?: string; contact?: true; name?: string; text?: string; delivered?: boolean; unsent?: true };
type Who = { id: string; name?: string; cwd: string; address?: string; activity?: SessionState & { at: number } };
export type Answer = { id: string; state: "queued" | "done" | "refused"; say?: string; line?: string };
export type Pair = { cli: string; conversation: string; name: string; state: "waiting" | "joined" | "refused" | "timed-out" | "ended"; since: number };
export type App = { name: string; alias: string; state: "paired" | "open" | "asking"; connected?: true; asked?: number; id?: string; code?: string };
type Contact = { id: string; name: string; at: number; asks?: number };
type Person = { id: string; name: string };
type Met = Parameters<NonNullable<Here["onContact"]>>;
type Told = { who: string; takes?: boolean; pairs: string; apps: string; contacts: string; work: string };

const feed = {
  talk: [] as Talk[], answers: [] as Answer[], who: undefined as Who | undefined, takes: undefined as boolean | undefined, pairs: [] as Pair[],
  apps: [] as App[], contacts: new Map<string, Contact>(), asked: new Map<string, Person>(),
  told: { who: "", pairs: "[]", apps: "[]", contacts: "[]", work: "" } as Told, busy: false, paced: false, waiting: false, failures: 0, helpers: 0,
  machines: undefined as { at: number } | null | undefined, toldMachines: "",
};

/** This session's live file and request slot. The name comes from the messaging socket, so it is known before the server is up. */
export async function livePaths($: EngineInterface) {
  const [socket, v1] = await Promise.all([$.env.get("CLAUDE_CODE_MESSAGING_SOCKET"), shipgangV1($)]);
  if (!socket || !v1) return;
  const instance = instanceOf(socket);
  const folder = v1 + "/live";
  return { instance, folder, file: folder + "/" + instance + ".json", slot: folder + "/" + instance + ".req", ping: folder + "/" + instance + ".ping" };
}
/** The folder the board and the server use too: SHIPGANG_HOME when it is absolute, else ~/.shipgang. */
export async function shipgangV1($: EngineInterface) {
  const [set, home] = await Promise.all([$.env.get("SHIPGANG_HOME"), $.env.get("HOME")]);
  const root = set?.startsWith("/") ? set : home?.startsWith("/") ? home + "/.shipgang" : undefined;
  return root && root + "/v1";
}
export async function liveInstance($: EngineInterface) { return (await livePaths($))?.instance; }
/** The server went away with its file, as on /mcp Reconnect: the next one hears everything, retried until it is up. */
export function liveLost($: EngineInterface) { forget(); report($); }
export function reportAnswer($: EngineInterface, a: Answer) { feed.answers.push(a); report($); }
export function reportTakes($: EngineInterface, takes: boolean) { feed.takes = takes; report($); }
export function reportPairs($: EngineInterface, pairs: Pair[]) { feed.pairs = pairs; report($); }
export function reportApps($: EngineInterface, apps: App[]) { feed.apps = apps; report($); }
// The SendMessage call is the only place its summary exists; session.send, inside it, has the rest.
const summaries = new Map<string, string[]>();
const key = (agentId: string | undefined, to: string) => (agentId ?? "") + "\n" + to;

// A server that reconnected knows nothing of what the last one was told; it ignores what it already has.
function forget() { feed.told = { who: "", pairs: "", apps: "", contacts: "", work: "" }; feed.toldMachines = ""; }

// Only what the view shows is news. The same one goes again each minute: another session may have reported a later one since.
const MACHINES_MS = 60_000;
const shape = (m: { at: number } | null) => JSON.stringify(m && { ...m, at: Math.floor(m.at / MACHINES_MS) });

function report($: EngineInterface) {
  const who = feed.who && JSON.stringify(feed.who) !== feed.told.who ? feed.who : undefined;
  const takes = feed.takes !== feed.told.takes ? feed.takes : undefined;
  const pairs = JSON.stringify(feed.pairs) !== feed.told.pairs ? feed.pairs : undefined;
  const apps = JSON.stringify(feed.apps) !== feed.told.apps ? feed.apps : undefined;
  const known = [...feed.contacts.values()];
  const contacts = JSON.stringify(known) !== feed.told.contacts ? known : undefined;
  const machines = feed.machines !== undefined && shape(feed.machines) !== feed.toldMachines ? feed.machines : undefined;
  const now = feed.paced ? undefined : workNow();
  const work = now && JSON.stringify(now) !== feed.told.work ? now : undefined;
  // Without who the server cannot name the file yet, so nothing else goes first.
  if (feed.busy || feed.waiting || !feed.who || (!who && !feed.talk.length && !feed.answers.length && takes === undefined && !pairs && !apps && !contacts && !work && machines === undefined)) return;
  const talk = feed.talk.splice(0);
  const answers = feed.answers.splice(0);
  feed.busy = true;
  // A server loaded before the hooks were updated accepts only the original fields inside session.
  const { activity, ...session } = who ?? {};
  const { waitingFor, ...state } = activity ?? {};
  const body = { ...(who && { session }), ...(activity && { activity: state }), ...(waitingFor && { waitingFor }), ...(talk.length && { talk }), ...(answers.length && { answers }), ...(takes !== undefined && { takes }), ...(pairs && { pairs }), ...(apps && { apps }), ...(contacts && { contacts }), ...(work && { work }), ...(machines !== undefined && { machines }) };
  if (work) {
    feed.paced = true;
    void $.clock.after(WORK_MS, () => { feed.paced = false; report($); });
  }
  void $.mcp.call(SERVER, "live_report", body).then(() => {
    feed.told = { who: who ? JSON.stringify(who) : feed.told.who, takes: takes ?? feed.told.takes, pairs: pairs ? JSON.stringify(pairs) : feed.told.pairs,
      apps: apps ? JSON.stringify(apps) : feed.told.apps, contacts: contacts ? JSON.stringify(contacts) : feed.told.contacts, work: work ? JSON.stringify(work) : feed.told.work };
    if (machines !== undefined) feed.toldMachines = shape(machines);
    feed.busy = false;
    feed.failures = 0;
    report($);
  }, () => {
    feed.talk.unshift(...talk.slice(-(QUEUE_MAX - feed.talk.length)));
    feed.answers.unshift(...answers);
    feed.busy = false;
    forget();
    retry($);
  });
}

// After the last retry the next event starts again.
function retry($: EngineInterface) {
  const wait = RETRY_MS[feed.failures++];
  if (wait === undefined) { feed.failures = 0; return; }
  feed.waiting = true;
  void $.clock.after(wait, () => { feed.waiting = false; report($); });
}

function record($: EngineInterface, t: Talk) {
  feed.talk.push(t);
  if (feed.talk.length > QUEUE_MAX) feed.talk.splice(0, feed.talk.length - QUEUE_MAX);
  report($);
}

const TITLE_MAX = 200;
// Until the board has Claude's list the folder stands in for an unknown title.
const folderName = (cwd: string) => cwd.split("/").filter(Boolean).pop() ?? cwd;

function identify($: EngineInterface, change: Partial<Who>) {
  const merged = { ...feed.who, ...Object.fromEntries(Object.entries(change).filter(([, v]) => typeof v === "string" && v)) } as Who;
  if (!merged.id || !merged.cwd) return;
  if (merged.id !== feed.who?.id) { delete merged.activity; workOver(); }
  // The server takes no longer one, and a session without its name is on no board.
  feed.who = { ...merged, ...(merged.name && { name: merged.name.slice(0, TITLE_MAX) }) };
  report($);
}

/** What this session knows of the relay's machines, for a board; null once no board asks this session. */
export function reportMachines($: EngineInterface, machines: { at: number } | null) {
  feed.machines = machines;
  report($);
}

export async function liveStart($: EngineInterface, cwd: string) {
  const [id, address] = await Promise.all([$.session.id(), $.env.get("CLAUDE_CODE_MESSAGING_SOCKET")]);
  identify($, { id, cwd, ...(address && { address }) });
}

// Asked at its address, a session elsewhere answers under its name there, and --resume changes only the address: the name keeps it one contact.
const personOf = (who: Person): Person => !isTerminal(who.id) ? who
  : who.name === who.id ? { id: who.id, name: "a session on another machine" } : { id: PREFIX + who.name, name: who.name };

// The board shows a contact only once this session talked with it, never the connector's whole list.
async function metContact($: EngineInterface, met: Person, said: Met[1], what: Met[2]) {
  // Two sessions of one name are told apart only in the list, so a reply is theirs whom its question went to.
  const who = (what.replyTo && feed.asked.get(what.replyTo)) || personOf(met);
  const at = await $.clock.now();
  const status = what.sent?.status;
  const unsent = status !== undefined && status !== "sent" && status !== "unknown";
  if (!unsent) {
    const was = feed.contacts.get(who.id);
    const asks = said === "asks" ? was?.asks ?? at : said === "answered" && status === "sent" ? undefined : was?.asks;
    feed.contacts.delete(who.id);
    feed.contacts.set(who.id, { ...who, at, ...(asks && { asks }) });
    for (const [id, c] of feed.contacts) if (feed.contacts.size > CONTACTS_MAX || at - c.at >= CONTACT_MS) feed.contacts.delete(id);
  }
  if (what.id && !unsent) {
    feed.asked.set(what.id, who);
    if (feed.asked.size > QUEUE_MAX) feed.asked.delete(feed.asked.keys().next().value!);
  }
  const text = outgoing(what.text);
  record($, { id: crypto.randomUUID(), at, [status ? "to" : "from"]: who.id, contact: true, name: who.name, ...(text && { text }),
    ...(status === "sent" && { delivered: true }), ...(unsent && { delivered: false, unsent: true }) });
}

export function liveFeed(on: On, here: Here) {
  // Matchers: an event may have one unmatched hook per module.
  on("classic.SessionStart", { hook_event_name: "SessionStart", source: ["startup", "resume", "clear", "compact", "fork"] }, ($, e, next) => {
    here.onContact = (who, said, what) => void metContact($, who, said, what).catch(() => {});
    identify($, { id: e.session_id, name: e.session_title || folderName(e.cwd), cwd: e.cwd });
    return next(e);
  });
  on("classic.UserPromptSubmit", { hook_event_name: "UserPromptSubmit" }, ($, e, next) => {
    forget();
    identify($, { id: e.session_id, name: e.session_title || folderName(e.cwd), cwd: e.cwd });
    return next(e);
  });

  on("prompt.submit", { text: /\S/ }, async ($, e, next) => {
    const from = e.origin.kind;
    if (from === "composer" || from === "bridge" || from === "sdk") {
      workAsked(e.text, await $.clock.now());
      report($);
    }
    return next(e);
  });
  on("turn.start", { text: ANY }, ($, e, next) => {
    if (e.agentId === undefined) { workBegan(); report($); }
    return next(e);
  });
  on("tool.call", { tool: /\w/ }, async ($, e, next) => {
    // ShipGang's own reports come here too. A subagent's call is not what this session does now.
    if (next.origin.plugin !== "engine") return next(e);
    if (e.agentId !== undefined) {
      feed.helpers++;
      try { return await next(e); } finally { feed.helpers--; }
    }
    const over = workCalled(e, feed.who?.cwd ?? "");
    report($);
    try { return await next(e); }
    finally { over(); report($); }
  }).catch((_, e, next) => next(e));
  on("turn.complete", { reason: ANY }, async ($, e, next) => {
    if (e.agentId === undefined) { workAnswered(e.answer, await $.clock.now()); report($); }
    return next(e);
  });

  // A turn can end without a message or any other change that would wake the board.
  on("session.state", async ($, e, next) => {
    const at = await $.clock.now();
    if (feed.who) {
      const { status } = e;
      // A subagent that asks shows as this session's own prompt: its words would then name the wrong call.
      const waitingFor = e.waitingFor === "permission prompt" && feed.helpers ? "worker request" : e.waitingFor;
      // What it asks about goes with the asking, not a second later.
      if (status === "waiting") feed.paced = false;
      const was = feed.who.activity;
      // Said again, it is still since when it began, though what it waits for may be another thing now.
      if (was?.status !== status || was.waitingFor !== waitingFor) feed.who = { ...feed.who, activity: { status, at: was?.status === status ? was.at : at, ...(waitingFor && { waitingFor }) } };
      report($);
    }
    return next(e);
  });

  on("tool.call", { tool: "SendMessage" }, async ($, e, next) => {
    const k = key(e.agentId, String(e.to));
    const words = typeof e.summary === "string" ? outgoing(e.summary) : "";
    summaries.set(k, [...summaries.get(k) ?? [], words]);
    try { return await next(e); }
    finally {
      const left = summaries.get(k)?.slice(1) ?? [];
      if (left.length) summaries.set(k, left); else summaries.delete(k);
    }
  }).catch((_, e, next) => next(e));

  on("session.send", async ($, e, next) => {
    const result = await next(e);
    const words = summaries.get(key(e.agentId, e.to))?.[0];
    void $.clock.now().then(at => record($, {
      id: crypto.randomUUID(), at, to: e.to, delivered: result.isDelivered,
      ...(e.agentId && { by: e.agentId }), ...(words && { text: words }),
    })).catch(() => {});
    return result;
  }).catch((_, e, next) => next(e));
}
