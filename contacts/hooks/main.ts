import type { EngineInterface, Register } from "claude-code";
import type { Contacts } from "../types/index";
import { beat, deliver, framed, look, recheck, shown, type Here } from "./deliver";
import { endTurn, guardTools, reset, startTurn, type ReadLock } from "./lock";
import { BEAT_MS, filesOf, moveThreads, projectOf, prune } from "./machine";
import { machinesHooks } from "./machines";
import { NOTES, SEARCH, TOOL } from "./names";
import { NOTES_CONTEXT, NOTES_SPEC, runNotes } from "./notes";
import { endRelay, joined, kick, relayHooks, startRelay, type Relay } from "./relay";
import { SEARCH_SPEC, searchProject, validQuery } from "./search";
import { mentions, runTool, SPEC } from "./tool";

const UNKNOWN = "Not known whether it was shown here. Offer it again after the reservation runs out.";

/** `previous`: the conversation that ended last, whose threads go on in the next one. */
type Life = { stopBeat?: () => void; previous: string };

// A /clear, a resume or a branch goes on in this process under a new session id with no session.start. Its hook
// names the new id: $.session.id() still answers the old one after a resume or a branch.
async function begin($: EngineInterface, here: Here, lock: ReadLock, life: Life, cwd: string, sid?: string) {
  const { typed, title } = here.alive;
  const [id, project, now] = await Promise.all([sid ?? $.session.id(), projectOf($, cwd), $.clock.now()]);
  // First, so a store too full to write still leaves the tools in place.
  const listed = await $.tool.list();
  if (!listed.some(t => t.name === TOOL)) await $.tool.register(SPEC);
  if (!listed.some(t => t.name === SEARCH)) await $.tool.register(SEARCH_SPEC);
  if (!listed.some(t => t.name === NOTES)) await $.tool.register(NOTES_SPEC);
  const previous = here.id || life.previous;
  if (here.id && here.id !== id) await leave($, here, lock, life);
  life.previous = "";
  Object.assign(here, { id, project: project.key, projectName: project.name });
  // The same person sits at this terminal, so it stays the one they typed in last.
  here.alive = { project: project.key, started: now, beat: now, typed, polled: 0, title };
  await look($, here).catch(() => undefined);
  life.stopBeat?.();
  life.stopBeat = $.clock.every(BEAT_MS, () => void look($, here).catch(() => undefined)).cancel;
  // Not awaited: on a big store it reads every record, and a /clear should not wait for that.
  if (previous && previous !== id) void moveThreads($, previous, id).catch(() => undefined);
}

async function leave($: EngineInterface, here: Here, lock: ReadLock, life: Life) {
  life.stopBeat?.();
  life.stopBeat = undefined;
  const gone = here.id;
  // Until the next conversation starts, this process is no terminal anyone may pick.
  here.id = "";
  if (gone) life.previous = gone;
  if (gone && here.since) await $.fs.remove(here.files.alive + "/" + gone + ".json").catch(() => undefined);
  here.pending.clear();
  here.entered.clear();
  await reset($, lock);
}

export const register: Register = (on) => {
  const here: Here = {
    id: "", project: "", projectName: "", alive: { project: "", started: 0, beat: 0, typed: 0, polled: 0 }, pending: new Map(), entered: new Set(),
    files: { alive: "", active: "", pruned: "" }, since: 0, queue: Promise.resolve(), named: new Map(),
  };
  const life: Life = { previous: "" };
  const lock: ReadLock = { locked: false };
  guardTools(on, lock);
  const relay: Relay = { terminal: crypto.randomUUID().replaceAll("-", "").slice(0, 6), removed: false };
  // Before relayHooks, so /contacts with no words opens the pane before the text answer below it.
  machinesHooks(on, here, lock, relay);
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
  on("contacts.deliver", async ($, e) => ({ value: await deliver($, here, lock, e) }))
    .catch(() => ({ deny: UNKNOWN }));

  on("session.start", async ($, e, next) => {
    const started = await next(e);
    if (!here.files.alive) here.files = await filesOf($);
    await startRelay($, here, lock, relay);
    await begin($, here, lock, life, e.cwd).catch(() => undefined);
    if (here.since) void prune($, here.files).catch(() => undefined);
    return started;
  });
  // The context is built once per conversation, so it costs no turn after the first; a machine that joins later is told with the next prompt.
  const hint = { built: false, told: false };
  on("classic.SessionStart", async ($, e, next) => {
    const result = await next(e);
    // After a /clear the next context is built anew and says it itself.
    if (e.source === "clear") hint.built = false;
    const id = here.id, title = here.alive.title;
    if (e.source === "clear" || e.source === "resume" || e.source === "fork") await begin($, here, lock, life, await $.session.cwd(), e.session_id);
    here.alive.title = e.session_title || undefined;
    // The relay addresses messages by both: the ask it holds would carry the old ones for up to 25 s.
    if (here.id !== id || here.alive.title !== title) kick(relay);
    return result;
  });
  // A /rename reaches the hooks with the next prompt.
  on("classic.UserPromptSubmit", (_, e, next) => {
    if (e.session_title && e.session_title !== here.alive.title) {
      here.alive.title = e.session_title;
      kick(relay);
    }
    return next(e);
  });
  mentions(on, here);
  on("session.end", async ($, e, next) => {
    await leave($, here, lock, life);
    await endRelay($, relay, e.reason);
    return next(e);
  });

  on("prompt.context", async ($, e, next) => {
    const r = await next(e);
    hint.built = true;
    hint.told = !!await joined($).catch(() => undefined);
    return hint.told ? { ...r, blocks: [...r.blocks, { name: "sharedNotes", text: NOTES_CONTEXT }] } : r;
  });
  on("prompt.submit", async ($, e, next) => {
    const person = e.origin.kind === "composer" || e.origin.kind === "bridge";
    if (person && hint.built && !hint.told && await joined($).catch(() => undefined)) {
      hint.told = true;
      e = { ...e, context: [...e.context ?? [], NOTES_CONTEXT] };
    }
    if (person) {
      here.alive.typed = await $.clock.now();
      void beat($, here).catch(() => undefined);
      // The person comes first: their words get a turn without the lock.
      if (lock.locked && !e.wait && e.turnId && e.turnId === lock.turn) await $.turn.abort({ turnId: e.turnId }).catch(() => undefined);
    }
    return next(e);
  });
  on("turn.start", async ($, e, next) => {
    if (e.agentId === undefined) {
      const ids = framed(e.text).filter(id => here.pending.has(id));
      await startTurn($, lock, e.turnId, ids.length > 0);
      for (const id of ids) void shown($, here, id).catch(() => undefined);
    }
    return next(e);
  });
  on("turn.complete", async ($, e, next) => {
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
    if (!lock.locked || e.agentId !== undefined || !validQuery(e.query)) return { deny: "Only while a contacts message is shown." };
    return { result: await searchProject($, e.query) };
  }).catch(() => ({ deny: "Search didn't finish. Try other words, or use Read." }));

  // Offered as message_contact is: the engine keeps an answer for the conversation, so a join or a shown message must not hide it for good; the run refuses those.
  on("tool.offer", { tool: NOTES }, (_, e, next) => e.agentId !== undefined || e.subagentType ? { isOffered: false } : next(e))
    .catch(() => ({ isOffered: false }));
  on("tool.run", { tool: NOTES }, async ($, e) => {
    if (lock.locked || e.agentId !== undefined) return { deny: "Not while a contacts message is shown." };
    const { save, corrects, find } = e;
    return runNotes($, here, { save, corrects, find });
  }).catch(() => ({ deny: "The note did not go through. Find it before saving it again." }));
};
