// One app's view: its contacts here and through the relay, its questions, and what it receives.
import pTimeout from "p-timeout";
import { createHost, type Host } from "./host.ts";
import { isRecord, NoAnswer, ShipGangError, socketFields, VERSION, type Contact, type Mode } from "./protocol.ts";
import { serve, type LocalServer } from "./local-server.ts";
import { fault, MachineRoutes, type Body, type Listed, type PairInfo, type Route } from "./routes.ts";
import { checkSaved, newQuestion, Question, type Outcome } from "./question.ts";
import { Collector, type Call, type Handler, type NoticeHandler } from "./receive.ts";
import { Directory, type Target } from "./directory.ts";
import { rejoin, RelayLink } from "./relay-link.ts";

export interface ConnectOptions {
  /** What this app calls itself, one line without @. Receivers show it to their person; it proves nothing. */
  name: string;
  /** Told which receiver waits for its person to press Allow, with the code it may show; without it one line goes to stderr. */
  onPair?: (pairing: PairInfo) => void;
  /** A join line or the path of a join file; by default ~/.shipgang-machines/join when it is there. false: this machine only. */
  join?: string | false;
  /** For tests: the folder that stands for the user's home, so a test never touches the real ~/.shipgang. */
  home?: string;
}
export interface ReceiveOptions {
  /** Also listed under this name; a question to the group goes to one of its members. */
  group?: string;
  /** Takes notices, once each is marked shown; without it they are declined. */
  notice?: NoticeHandler;
  /** Also reachable from other machines through the relay, questions in mode "work" too when work is true. */
  machines?: boolean;
  /** Takes questions in mode "work", which may change things; without it they are refused. */
  work?: boolean;
}
export interface AskOptions {
  /** "answer" (default) only reads; "work" lets the receiver change things, within its own settings. */
  mode?: Mode;
  /** How long the question may live; 5 minutes by default. */
  waitMs?: number;
  /** Groups the questions of one conversation. */
  thread?: string;
  /** Aborting it cancels the question; you get what it came to. */
  signal?: AbortSignal;
}

export interface Gang {
  /** Who can be asked: this machine's receivers, and other machines' through the relay. */
  list(): Promise<Contact[]>;
  /** Asks and waits for the end; a receiver that asks its person first is paired on the way. */
  ask(to: Target, text: string, options?: AskOptions): Promise<Outcome>;
  /** ask in steps, for a question that must outlive a restart: save() it before wait() sends it. */
  question(to: Target, text: string, options?: Omit<AskOptions, "signal">): Promise<Question>;
  /** Takes what q.save() returned, also in another run of the program. */
  resume(saved: unknown): Question;
  /** Sends a notice, which needs no answer; its wait() ends delivered once it was shown. */
  notify(to: Target, text: string, options?: Omit<AskOptions, "mode" | "signal">): Promise<Question>;
  /** Answers questions with handler until close(). */
  receive(handler: Handler, options?: ReceiveOptions): Promise<void>;
  /** Stops receiving and lets go of the relay; call it on SIGTERM too. */
  close(): Promise<void>;
}

const printCode = ({ name, code }: PairInfo) =>
  console.error("ShipGang: allow this app in " + JSON.stringify(name) + " (code " + code + ", if it shows one).");
const plain = ({ address, name, scope, abilities, note, id, paired, folder }: Listed): Contact =>
  ({ address, name, scope, abilities, ...note !== undefined && { note }, ...id !== undefined && { id }, ...paired !== undefined && { paired },
    ...folder !== undefined && { folder } });

const FIRST_MS = 3_000;

// The relay's first answer is waited for a short while; one that comes later is only reported if it refuses.
async function firstOrLater(first: Promise<void>): Promise<void> {
  if ((await pTimeout(first, { milliseconds: FIRST_MS, fallback: () => "late" as const })) !== "late") return;
  first.catch((e: unknown) => console.error("ShipGang: the relay refused this receiver: " + (e instanceof Error ? e.message : String(e))));
}

// One line when the relay stops answering and one when it is back, not one per try, so a receiver knows
// when other machines cannot reach it.
function watched(call: Call, who: string, where: () => string): Call {
  let away = false;
  return async (body, signal) => {
    try {
      const result = await call(body, signal);
      if (isRecord(result.error) && result.error.reason === "denied") {
        if (!away) console.error("ShipGang: " + rejoin(fault(result)).message + " Until then other machines cannot reach " + JSON.stringify(who) + ".");
        away = true;
        return result;
      }
      if (away) console.error("ShipGang: the relay" + where() + " is back; other machines can reach " + JSON.stringify(who) + " again.");
      away = false;
      return result;
    } catch (e) {
      if (!away && !signal?.aborted) {
        away = true;
        console.error("ShipGang: the relay" + where() + " does not answer (" + (e instanceof Error ? e.message : String(e))
          + "); other machines cannot reach " + JSON.stringify(who) + " until it is back.");
      }
      throw e;
    }
  };
}

// The home is taken once, at connect, so tests can give each gang a home of its own.
export async function openGang(options: ConnectOptions, home: string): Promise<Gang> {
  const { name } = options;
  socketFields({ name });
  if (name.includes("@")) throw new ShipGangError("invalid", "name must not contain @: other machines see this app as name@machine");
  const machine = new MachineRoutes(name, home, options.onPair ?? printCode);
  const relay = new RelayLink(name, home, options.join);
  const directory = new Directory(machine, relay);
  const told = new Set<string>();
  // A join the app gives itself is checked now: a refused code or a wrong pin is a mistake to see at once.
  if (typeof options.join === "string") {
    await relay.route().catch((e: unknown) => {
      if (!(e instanceof NoAnswer) || e.why === "other") throw e;
    });
  }
  const collectors: Collector[] = [];
  let local: Promise<{ host: Host; server: LocalServer }> | undefined;
  // Counts the closes, so a receive that was still starting knows close came and stays closed.
  let closes = 0;
  const resolver = { route: (address: string) => directory.route(address) };

  async function question(to: Target, text: string, ask: Omit<AskOptions, "signal"> = {}, kind: "question" | "notice" = "question", signal?: AbortSignal) {
    return new Question(newQuestion(await directory.address(to, signal), kind, text, ask), resolver);
  }

  // A relay that is away is tried again like any host; one that refuses this app answers as a host would.
  async function throughRelay(body: Body, signal?: AbortSignal): Promise<Body> {
    let route: Route | undefined;
    try {
      route = await relay.route(signal);
    } catch (e) {
      if (e instanceof ShipGangError && e.reason !== "unavailable") return { error: { reason: e.reason, message: e.message } };
      throw e;
    }
    if (!route) return { error: { reason: "unavailable", message: "no relay" } };
    return route.call(body, signal ? { signal } : {});
  }

  function localHost() {
    if (local) return local;
    const starting = (async () => {
      const host = await createHost({ name, access: "open" });
      try {
        return { host, server: await serve({ host, home }) };
      } catch (e) {
        host.stop();
        throw e;
      }
    })().catch((e: unknown) => {
      // A close may have taken this start and a newer receive begun another: that one stays, for the next close.
      if (local === starting) local = undefined;
      throw e;
    });
    local = starting;
    return starting;
  }

  const drop = (c: Collector) => {
    if (collectors.includes(c)) collectors.splice(collectors.indexOf(c), 1);
  };

  return {
    async list() {
      const { contacts, problems } = await directory.list();
      // Said once each, so a relay that is away is seen without every call repeating it.
      for (const problem of problems.filter(p => !told.has(p))) {
        told.add(problem);
        console.error("ShipGang: " + problem + ".");
      }
      return contacts.map(plain);
    },
    question,
    async ask(to, text, ask = {}) {
      const { signal, ...rest } = ask;
      let q: Question;
      try {
        q = await question(to, text, rest, "question", signal);
      } catch (e) {
        // Stopped while the person was asked to pair: the question had no address yet, so it was never sent.
        if (signal?.aborted) return { state: "ended", reason: "cancelled", shown: "no" };
        throw e;
      }
      return q.wait(signal ? { signal } : {});
    },
    resume: saved => new Question(checkSaved(saved), resolver, true),
    async notify(to, text, notice = {}) {
      const q = await question(to, text, notice, "notice");
      await q.send();
      return q;
    },
    async receive(handler, receiveOptions = {}) {
      const { group, notice, machines, work } = receiveOptions;
      const at = closes;
      const closed = () => closes !== at;
      if (machines && !(await relay.configured())) {
        throw new ShipGangError("unavailable", "no relay to receive from: give connect a join line, or put the join file in ~/.shipgang-machines/join"
          + " (a machine that left its relay joins again only with one given to connect)");
      }
      if (closed()) return;
      const { host } = await localHost();
      if (closed()) return;
      const self = { from: "self", name };
      const here = new Collector(async (body, signal) => {
        const result = await host.handle(self, { v: VERSION, ...body }, signal);
        return isRecord(result) ? result : {};
      }, name, handler, { group, notice, work });
      // Listed before they start, so a close that comes while they start ends them too.
      collectors.push(here);
      // This machine first: a relay that is away must not keep this machine's apps from finding the receiver.
      try {
        await here.start();
      } catch (e) {
        drop(here);
        await here.close();
        throw e;
      }
      if (!machines || closed()) return;
      const where = () => (relay.where === undefined ? "" : " at " + relay.where);
      const far = new Collector(watched(throughRelay, name, where), name, handler, { group, notice, work });
      collectors.push(far);
      try {
        await firstOrLater(far.start());
      } catch (e) {
        drop(here);
        drop(far);
        await Promise.all([far.close(), here.close()]);
        if (!closed()) throw e;
      }
    },
    async close() {
      closes++;
      machine.close();
      // Taken first: a receive called while this runs opens a host of its own, not the one stopped here.
      const opened = local;
      local = undefined;
      await Promise.all(collectors.splice(0).map(c => c.close()));
      const open = await opened?.catch(() => undefined);
      open?.host.stop();
      await open?.server.close();
    },
  };
}
