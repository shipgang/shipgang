import type { EngineInterface, On } from "claude-code";
import type { Contacts } from "../../types/index";
import { beat, deliver, framed, look, meet, recheck, shown, type Here } from "./deliver";
import { endTurn, guardTools, reset, startTurn, type ReadLock } from "./lock";
import { BEAT_MS, filesOf, moveThreads, projectOf, prune } from "./machine";
import { ANY, NOTES, SEARCH, TOOL } from "./names";
import { ASK_CONTEXT, NOTES_CONTEXT, NOTES_SPEC, runNotes } from "./notes";
import { endRelay, joined, kick, relayHooks, startRelay, type Relay } from "./relay";
import { tend } from "./relay-host";
import { SEARCH_SPEC, searchProject, validQuery } from "./search";
import { carry, follow, NOT_SHARED } from "./share";
import { LIST_MS, mentions, runTool, SPEC } from "./tool";

const LIST_WAIT_MS = 1500;
const UNKNOWN = "Not known whether it was shown here. Offer it again after the reservation runs out.";

/** `previous`: the conversation that ended last, whose threads go on in the next one. */
type Life = { stopBeat?: () => void; previous: string; asked: number };

// A /clear, a resume or a branch goes on in this process under a new session id with no session.start. Its hook
// names the new id: $.session.id() still answers the old one after a resume or a branch.
async function begin($: EngineInterface, here: Here, lock: ReadLock, life: Life, relay: Relay, cwd: string, sid?: string) {
  const { typed, title } = here.alive;
  const [id, project, now] = await Promise.all([sid ?? $.session.id(), projectOf($, cwd), $.clock.now()]);
  const previous = here.id || life.previous;
  const shared = await carry($, here, id, previous).catch(() => here.shared);
  if (here.id && here.id !== id) await leave($, here, lock, life, true);
  life.previous = "";
  Object.assign(here, { id, project: project.key, projectName: project.name });
  // The same person sits at this terminal, so it stays the one they typed in last.
  here.alive = { project: project.key, started: now, beat: now, typed, polled: 0, title, name: project.name };
  // A first conversation has nothing to undo; a later one may be an id the person had set to not shared.
  if (previous) await follow($, here, relay).catch(() => undefined);
  else here.shared = shared;
  await look($, here).catch(() => undefined);
  life.stopBeat?.();
  // Asleep, a terminal is on no page, so nobody changes its choice.
  life.stopBeat = $.clock.every(BEAT_MS, () => void look($, here).then(() => here.since ? follow($, here, relay) : undefined).catch(() => undefined)).cancel;
  // Not awaited: on a big store it reads every record, and a /clear should not wait for that. The old id stays
  // present until its threads are this one's: an answer to them that comes meanwhile waits, and no other terminal takes it.
  if (previous && previous !== id) {
    void moveThreads($, previous, id).catch(() => undefined)
      .then(() => $.fs.remove(here.files.alive + "/" + previous + ".json")).catch(() => undefined);
  }
}

/** What Claude is told about contacts; nothing for a session that has no tools of it. The notes' text ends with the other. */
async function contextOf($: EngineInterface, here: Here) {
  if (here.since && here.shared && await joined($).catch(() => undefined)) return NOTES_CONTEXT;
  return here.connector && here.tools ? ASK_CONTEXT : undefined;
}

/** `goesOn`: a /clear, a resume or a branch, after which this terminal has another id. */
async function leave($: EngineInterface, here: Here, lock: ReadLock, life: Life, goesOn = false) {
  life.stopBeat?.();
  life.stopBeat = undefined;
  const gone = here.id;
  // Until the next conversation starts, this process is no terminal anyone may pick.
  here.id = "";
  if (gone) life.previous = gone;
  if (gone && here.since && !goesOn) await $.fs.remove(here.files.alive + "/" + gone + ".json").catch(() => undefined);
  here.pending.clear();
  here.entered.clear();
  await reset($, lock);
}

export type Terminal = { here: Here; lock: ReadLock; relay: Relay };
/** Made by the caller, which needs it for the Machines page and the /shipgang words: Claude Code lets a call that takes `on` hand nothing back. */
export function terminal(): Terminal {
  const here: Here = {
    id: "", project: "", projectName: "", alive: { project: "", started: 0, beat: 0, typed: 0, polled: 0 }, pending: new Map(), entered: new Set(),
    files: { alive: "", active: "", pruned: "", unshared: "" }, since: 0, shared: true, queue: Promise.resolve(), named: new Map(), specs: [SPEC, SEARCH_SPEC, NOTES_SPEC],
  };
  return { here, lock: { locked: false }, relay: { terminal: crypto.randomUUID().replaceAll("-", "").slice(0, 6), removed: false } };
}

/** The hooks for agents and apps run beneath these in the same plugin, and Claude Code skips a failing hook per plugin:
 * `after` runs although they threw, and their error is the one thrown. */
async function though<T>(beneath: Promise<T>, after: () => Promise<void>): Promise<T> {
  let result: T;
  try { result = await beneath; } catch (error) {
    await after().catch(() => undefined);
    throw error;
  }
  await after();
  return result;
}

export function register(on: On, { here, lock, relay }: Terminal) {
  const life: Life = { previous: "", asked: -LIST_MS };
  guardTools(on, lock);
  relayHooks(on, here, lock, relay);

  on("engine.create", async (_, e, next) => {
    const beneath = await next(e);
    // What answers when no connector does. deliver is this plugin's own hook; failing it here never says "elsewhere".
    const contacts: Contacts = {
      list: async () => [],
      send: async () => ({ status: "offline", say: "No connector here knows this person." }),
      deliver: async () => { throw new Error(UNKNOWN); },
      status: async () => ({ state: "unknown", say: "No connector here knows this message." }),
    };
    return { ...beneath, contacts };
  });
  on("contacts.deliver", async ($, e) => {
    // Only a connector delivers. In the queue, so two first messages keep their order.
    here.queue = here.queue.then(() => meet($, here));
    return { value: await deliver($, here, lock, e) };
  })
    .catch(() => ({ deny: UNKNOWN }));

  on("session.start", { cwd: ANY }, ($, e, next) => though(next(e), async () => {
    if (!here.files.alive) here.files = await filesOf($);
    // The session's id and its choice first: a session that is not shared never asks the relay.
    await begin($, here, lock, life, relay, e.cwd).catch(() => undefined);
    // claude -p never hosts: its relay would end with the one answer.
    await startRelay($, here, lock, relay, e.isInteractive ? () => tend($, relay) : undefined);
    if (here.since) void prune($, here.files).catch(() => undefined);
  }));
  // The context is built once per conversation, so it costs no turn after the first; a machine that joins later, or
  // tools that come later, are told with the next prompt.
  const hint: { built: boolean; told?: string } = { built: false };
  on("classic.SessionStart", { hook_event_name: "SessionStart" }, ($, e, next) => though(next(e), async () => {
    // After a /clear the next context is built anew and says it itself.
    if (e.source === "clear") hint.built = false;
    const id = here.id, title = here.alive.title;
    if (e.source === "clear" || e.source === "resume" || e.source === "fork") await begin($, here, lock, life, relay, await $.session.cwd(), e.session_id);
    here.alive.title = e.session_title || undefined;
    // The relay addresses messages by both: the ask it holds would carry the old ones for up to 25 s.
    if (here.id !== id || here.alive.title !== title) kick(relay);
  }));
  // A /rename reaches the hooks with the next prompt.
  on("classic.UserPromptSubmit", (_, e, next) => {
    if (e.session_title && e.session_title !== here.alive.title) {
      here.alive.title = e.session_title;
      kick(relay);
    }
    return next(e);
  });
  mentions(on, here);
  on("session.end", { reason: ANY }, async ($, e, next) => {
    // Beside the hooks beneath, not before them: Claude Code gives a close one span for all of it, and a relay that
    // does not answer would leave them none.
    const [ended] = await Promise.all([next(e), leave($, here, lock, life, e.reason === "clear" || e.reason === "resume").then(() => endRelay($, relay, e.reason))]);
    return ended;
  });

  on("prompt.context", async ($, e, next) => {
    const r = await next(e);
    hint.built = true;
    hint.told = await contextOf($, here);
    return hint.told ? { ...r, blocks: [...r.blocks, { name: hint.told === NOTES_CONTEXT ? "sharedNotes" : "contacts", text: hint.told }] } : r;
  });
  on("prompt.submit", { text: ANY }, async ($, e, next) => {
    const now = await $.clock.now();
    // The engine tells nobody what a loaded plugin hooks, and a connector has people only once its own start is over and
    // someone signed in. So a session without the tools asks with a prompt, in time for that turn to have them.
    if (!here.tools && now - life.asked >= LIST_MS) {
      life.asked = now;
      const met = $.contacts.list({}).then(people => meet($, here, people), () => undefined);
      // A prompt does not hang on a connector's slow server: a list that comes later gives the next prompt the tools.
      await Promise.race([met, $.clock.sleep(LIST_WAIT_MS)]);
    }
    const person = e.origin.kind === "composer" || e.origin.kind === "bridge";
    const say = (person || e.origin.kind === "sdk") && hint.built ? await contextOf($, here) : undefined;
    if (say && !hint.told?.includes(say)) {
      hint.told = say;
      e = { ...e, context: [...e.context ?? [], say] };
    }
    if (person) {
      here.alive.typed = now;
      void beat($, here).catch(() => undefined);
      // The person comes first: their words get a turn without the lock.
      if (lock.locked && !e.wait && e.turnId && e.turnId === lock.turn) await $.turn.abort({ turnId: e.turnId }).catch(() => undefined);
    }
    return next(e);
  });
  on("turn.start", { turnId: ANY }, async ($, e, next) => {
    if (e.agentId === undefined) {
      const ids = framed(e.text).filter(id => here.pending.has(id));
      await startTurn($, lock, e.turnId, ids.length > 0);
      for (const id of ids) void shown($, here, id).catch(() => undefined);
    }
    return next(e);
  });
  on("turn.complete", { turnId: ANY }, async ($, e, next) => {
    if (e.agentId === undefined && await endTurn($, lock, e.turnId)) void recheck($, here).catch(() => undefined);
    return next(e);
  });

  on("tool.offer", { tool: TOOL }, (_, e, next) => e.agentId !== undefined || e.subagentType ? { isOffered: false } : next(e))
    .catch(() => ({ isOffered: false }));
  on("tool.run", { tool: TOOL }, async ($, e) => {
    if (e.agentId !== undefined) return { deny: "Only the main conversation messages contacts." };
    const { to, text, thread, replyTo, status } = e;
    return runTool($, here, lock, relay, { to, text, thread, replyTo, status });
  }).catch(() => ({ deny: "Not confirmed. Ask the message's status before sending it again." }));
  on("tool.offer", { tool: SEARCH }, (_, e, next) => e.agentId !== undefined || e.subagentType || (e.for === "call" && !lock.locked)
    ? { isOffered: false } : next(e)).catch(() => ({ isOffered: false }));
  on("tool.run", { tool: SEARCH }, async ($, e) => {
    if (!lock.locked || e.agentId !== undefined || !validQuery(e.query)) return { deny: "Only while a contact's message is shown." };
    return { result: await searchProject($, e.query) };
  }).catch(() => ({ deny: "Search didn't finish. Try other words, or use Read." }));

  // Offered as message_contact is: the engine keeps an answer for the conversation, so a join or a shown message must not hide it for good; the run refuses those.
  on("tool.offer", { tool: NOTES }, (_, e, next) => e.agentId !== undefined || e.subagentType ? { isOffered: false } : next(e))
    .catch(() => ({ isOffered: false }));
  on("tool.run", { tool: NOTES }, async ($, e) => {
    if (lock.locked || e.agentId !== undefined) return { deny: "Not while a contact's message is shown." };
    if (!here.shared) return { deny: NOT_SHARED };
    const { save, corrects, find } = e;
    return runNotes($, here, { save, corrects, find });
  }).catch(() => ({ deny: "The note did not go through. Find it before saving it again." }));
}
