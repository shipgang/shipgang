// The local receivers of every session, in one process. A session asks for its events and waits; that open request is its presence.
import { randomUUID } from "node:crypto";
import type { Dispatch } from "../channel/bridge.ts";
import { serve } from "../channel/receiver.ts";
import { UUID } from "../../plugin/shared/channel.ts";

// Under the ten minutes Claude Code gives a request.
const WAIT_MS = 540_000;
// From one request's answer to the next request.
const GAP_MS = 10_000;
// From a request that broke off: a session that lives asks again at once, one that ended leaves its name free.
const BROKEN_MS = 1000;
const CHECK_MS = 10_000;
// relay() ends its own within 20 s.
const WAKE_MS = 25_000;
const DISPATCHED = ["queued", "refused", "busy", "unknown"];

type Body = Record<string, unknown>;
type Answer = { events: object[]; at: number } | { ended: true } | { gone: true };
type Listener = {
  receiver?: Awaited<ReturnType<typeof serve>>;
  /** What the session has not confirmed yet; at counts all there were. */
  events: object[]; at: number;
  waiting?: (answer?: Answer) => void;
  wakes: Map<string, (state: Dispatch) => void>;
  over?: { ended: true } | { gone: true };
  gap?: NodeJS.Timeout;
};

export function listeners(dir: string, hold: () => () => void) {
  const all = new Map<string, Listener>();
  let acts = 0;
  // An unused pairing window ends, and so does local access that was turned off unnoticed.
  const checks = setInterval(() => { for (const l of all.values()) void l.receiver?.check(); }, CHECK_MS);

  function of(key: unknown) {
    const found = typeof key === "string" ? all.get(key) : undefined;
    if (!found) throw new Error("No such listener");
    return found;
  }
  const flush = (l: Listener) => l.waiting?.(l.over ?? { events: l.events, at: l.at });

  // Nobody asks: the session ended, however that happened.
  function gap(l: Listener, ms = GAP_MS) {
    clearTimeout(l.gap);
    // Gone, not ended: a session that comes late starts again.
    l.gap = setTimeout(() => { l.over ??= { gone: true }; void l.receiver?.close(); }, ms);
  }

  async function open({ key, ...input }: Body, signal: AbortSignal) {
    if (typeof key !== "string" || !UUID.test(key) || all.has(key)) throw new Error("Invalid key");
    const l: Listener = { events: [], at: 0, wakes: new Map() };
    const tell = (event: object) => { l.events.push(event); l.at++; flush(l); };
    const wake = (address: string, text: string) => new Promise<Dispatch>(resolve => {
      const id = randomUUID();
      const done = (state: Dispatch) => { clearTimeout(timer); l.wakes.delete(id); resolve(state); };
      const timer = setTimeout(done, WAKE_MS, "unknown");
      l.wakes.set(id, done);
      // The session hands it over itself: only it has its own login and PATH.
      tell({ wake: { id, address, text } });
    });
    const release = hold();
    all.set(key, l);
    let ready = false;
    try {
      // The answer to this request says what was true by then.
      const r = l.receiver = await serve(dir, wake, { ...input, key }, event => { if (ready) tell(event); });
      void r.ended.then(() => {
        l.over ??= { ended: true };
        for (const done of l.wakes.values()) done("unknown");
        flush(l);
        clearTimeout(l.gap);
        // Long enough for the session to hear it.
        setTimeout(() => all.delete(key), GAP_MS).unref();
        release();
      });
      ready = true;
      if (signal.aborted) { await r.close(); throw new Error("Nobody waits for it"); }
      gap(l);
      return { name: r.name, locked: r.locked, receiver: r.receiver };
    } catch (error) {
      if (!l.receiver) { all.delete(key); release(); }
      throw error;
    }
  }

  function next({ key, after }: Body, signal: AbortSignal): Promise<Answer> | Answer {
    const l = typeof key === "string" ? all.get(key) : undefined;
    // Its name is free before it hears that it may start again.
    if (!l || l.over) return l?.receiver?.ended.then(() => l.over!) ?? { gone: true };
    // A newer request takes an older one's place, and the older one's end then says nothing about the session.
    l.waiting?.({ events: [], at: l.at - l.events.length });
    clearTimeout(l.gap);
    const first = l.at - l.events.length;
    if (typeof after === "number" && after > first) l.events.splice(0, after - first);
    return new Promise(resolve => {
      const timer = setTimeout(() => end({ events: [], at: l.at }), WAIT_MS);
      const gone = () => { if (l.waiting === end) { l.waiting = undefined; clearTimeout(timer); gap(l, BROKEN_MS); } };
      function end(answer: Answer = { gone: true }) {
        clearTimeout(timer);
        signal.removeEventListener("abort", gone);
        l!.waiting = undefined;
        if (!l!.over) gap(l!);
        resolve(answer);
      }
      l.waiting = end;
      signal.addEventListener("abort", gone);
      if (l.events.length) flush(l);
    });
  }

  return {
    routes: {
      "/listen/open": open,
      "/listen/next": next,
      async "/listen/control"({ key, data }: Body) {
        acts++;
        try { return await of(key).receiver!.control(data); } finally { acts--; }
      },
      "/listen/woke": ({ key, id, state }: Body) => {
        if (typeof id === "string" && DISPATCHED.includes(state as string)) of(key).wakes.get(id)?.(state as Dispatch);
      },
      "/listen/close": async ({ key }: Body) => {
        await of(key).receiver!.close();
        return { ok: true };
      },
    },
    /** No question is open and no reply is on its way. */
    quiet: () => !acts && ![...all.values()].some(l => l.receiver?.busy()),
    async close() {
      clearInterval(checks);
      // Their names are free before any session hears that it may start again.
      await Promise.all([...all.values()].map(l => { if (l.receiver) l.over ??= { gone: true }; return l.receiver?.close().catch(() => {}); }));
    },
  };
}
