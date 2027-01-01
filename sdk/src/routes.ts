// Where a contact is reached: a receiver on this machine, found again by its id when its socket changes, or a relay.
import { ShipGangError, NoAnswer, isContact, isFolder, isRecord, oneLine, type Contact } from "./protocol.ts";
import { findReceivers, LocalReceiver } from "./local-client.ts";
import { folderOf, pairedNames } from "./local-files.ts";

export type Body = Record<string, unknown>;
export interface CallOptions { signal?: AbortSignal | undefined; timeoutMs?: number }
export interface Route {
  readonly id: string;
  readonly name: string;
  // How long a receiver that cannot be found may stay away before an open question counts as unknown.
  readonly patienceMs: number;
  call(body: Body, options?: CallOptions): Promise<Body>;
}
/** The receiver that waits for its person to press Allow, and the code it may show beside the request. */
export interface PairInfo { receiver: string; name: string; code: string }
// folder is set on every contact, undefined when it must not be read from elsewhere, so a field a list answer carried is not kept.
export interface Listed extends Omit<Contact, "folder"> { route: Route; open: boolean; folder?: string | undefined }
// One round of hello: the sockets that stayed silent, with the name an earlier pairing gave each, if any.
export interface Heard { files: string[]; silent: (string | undefined)[] }

// A contact address names its route, so a saved question finds its receiver again: "m.<receiver>.<address>",
// or "r.<relay>.<address>" with the relay's pin in it, so it never goes to another relay.
export const addressOf = (route: Route, address: string, relay = false) => (relay ? "r." : "m.") + route.id + "." + address;

// An id stays with one receiver over restarts, where an address lasts one session of it.
export const idOf = (receiver: string, name: string) => "i." + receiver + "." + name;
export const isId = (to: string) => /^i\.[\da-f]{32}\./.test(to);

export function splitAddress(address: string): { relay: boolean; route: string; address: string } | undefined {
  const match = /^([mr])\.([\da-f]{32})\.(.*)$/s.exec(address);
  return match?.[2] === undefined ? undefined : { relay: match[1] === "r", route: match[2], address: match[3] ?? "" };
}

const errorOf = (body: Body) => (isRecord(body.error) ? body.error : undefined);
const reasonOf = (body: Body) => errorOf(body)?.reason;

// A caller that stops gets its own end, while the work it waited for goes on for the others.
export function waitFor<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) {
    // Nobody waits for work now, so its later refusal must not end the app as an unhandled rejection.
    work.catch(() => {});
    return Promise.reject(new NoAnswer("no", "stopped"));
  }
  return new Promise((resolve, reject) => {
    const stop = () => reject(new NoAnswer("no", "stopped"));
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

export function fault(body: Body): ShipGangError {
  const error = errorOf(body) ?? {};
  return new ShipGangError(typeof error.reason === "string" ? oneLine(error.reason, 64) : "invalid", typeof error.message === "string" ? oneLine(error.message) : "no message");
}

export class MachineRoutes {
  readonly #app: string;
  readonly #home: string;
  readonly #onPair: (info: PairInfo) => void;
  #receivers = new Map<string, LocalReceiver>();
  readonly #closed = new AbortController();
  readonly #pairings = new Map<string, { done: Promise<void>; stop: AbortController; waiting: number }>();

  constructor(app: string, home: string, onPair: (info: PairInfo) => void) {
    this.#app = app;
    this.#home = home;
    this.#onPair = onPair;
  }

  async refresh(): Promise<LocalReceiver[]> {
    return this.#keep((await this.#hear()).found);
  }

  // Each receiver's contacts, with what this round heard, so a second look starts from it and not from another caller's.
  async look(): Promise<{ listed: Listed[]; heard: Heard }> {
    const { found, ...heard } = await this.#hear();
    return { listed: await this.#listOf(this.#keep(found)), heard };
  }

  // The sockets silent in that round once more, with longer to answer. Only those that answer now are asked to list:
  // the others listed already, and one of them holding a second list would hold this miss.
  async again(first: { listed: Listed[]; heard: Heard }, signal?: AbortSignal): Promise<{ listed: Listed[]; heard: Heard }> {
    const { found, ...heard } = await this.#hear({ files: first.heard.files, signal });
    if (signal?.aborted) throw new NoAnswer("no", "stopped");
    // What is current, not the first round's objects: another caller may have paired one of them since. A late one
    // that a list beside this one found meanwhile on the same socket is that receiver again, not a duplicate.
    const added = found.filter(r => this.#receivers.get(r.receiver)?.path !== r.path);
    const kept = this.#keep([...this.#receivers.values(), ...added]);
    const earlier = first.listed.filter(c => kept.some(r => r.receiver === c.route.id));
    const listed = [...earlier, ...await this.#listOf(kept.filter(r => found.some(l => l.receiver === r.receiver)), signal)];
    if (signal?.aborted) throw new NoAnswer("no", "stopped");
    return { listed, heard };
  }

  async #hear(again?: Parameters<typeof findReceivers>[1]): Promise<Heard & { found: LocalReceiver[] }> {
    const { receivers, silent } = await findReceivers({ name: this.#app, home: this.#home }, again);
    const names = silent.length > 0 ? await pairedNames(folderOf(this.#home), this.#app) : new Map<string, string>();
    return { found: receivers, files: silent, silent: silent.map(file => names.get(file)) };
  }

  #keep(found: LocalReceiver[]): LocalReceiver[] {
    // Two sockets with one receiver id cannot be told apart, so neither is used.
    const ids = found.map(r => r.receiver);
    this.#receivers = new Map(found.filter(r => ids.indexOf(r.receiver) === ids.lastIndexOf(r.receiver)).map(r => [r.receiver, r]));
    return [...this.#receivers.values()];
  }

  route(id: string): Route {
    // Longer than a receiver takes to listen again after its socket was deleted; a restart forgets its questions anyway.
    return { id, name: this.#receivers.get(id)?.hello.name ?? id, patienceMs: 6_000, call: (body, options) => this.#call(id, body, options) };
  }

  async #receiver(id: string, fresh: boolean): Promise<LocalReceiver> {
    if (fresh || !this.#receivers.has(id)) await this.refresh();
    const receiver = this.#receivers.get(id);
    if (!receiver) throw new NoAnswer("no");
    return receiver;
  }

  async #call(id: string, body: Body, options: CallOptions = {}): Promise<Body> {
    let receiver = await this.#receiver(id, false);
    // Only a send asks the person to pair: a status or cancel ends in seconds, as wait() promises.
    const mayPair = body.op === "send";
    for (let attempt = 0; ; attempt++) {
      // oxlint-disable-next-line no-await-in-loop -- pairing comes before the request it allows
      if (!receiver.paired && mayPair) await this.pair(receiver, options.signal);
      try {
        // oxlint-disable-next-line no-await-in-loop -- each try depends on the one before
        const result = await receiver.request(body, options);
        if (reasonOf(result) !== "denied" || receiver.hello.access !== "pair" || attempt > 0) return result;
        // The receiver refused this app's key: nothing ran, so take a newer key or pair again, and repeat.
        // oxlint-disable-next-line no-await-in-loop -- this step needs the one before it
        await receiver.forget();
        if (!receiver.paired && !mayPair) return result;
      } catch (e) {
        // A socket that moved or a receiver that restarted under the same id: the line was not sent, so it is safe to try there.
        if (!(e instanceof NoAnswer) || e.sent !== "no" || attempt > 0) throw e;
        // oxlint-disable-next-line no-await-in-loop -- this step needs the one before it
        receiver = await this.#receiver(id, true);
      }
    }
  }

  // One pairing per receiver at a time, shared by every caller of this app, so the person is asked once.
  async pair(receiver: LocalReceiver, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new NoAnswer("no", "stopped");
    const id = receiver.receiver;
    let shared = this.#pairings.get(id);
    if (!shared) {
      const stop = new AbortController();
      const entry = { done: this.#pairOnce(receiver, stop.signal), stop, waiting: 0 };
      // Its callers may all have stopped: a refusal then must not end the app as an unhandled rejection.
      entry.done.catch(() => {}).finally(() => this.#drop(id, entry));
      shared = entry;
      this.#pairings.set(id, shared);
    }
    const mine = shared;
    mine.waiting++;
    try {
      await waitFor(mine.done, signal);
    } finally {
      // The last caller to stop ends the request, so the person is not asked for an app that went away; a caller
      // after that starts a pairing of its own instead of joining one that is ending.
      if (--mine.waiting === 0) {
        mine.stop.abort();
        this.#drop(id, mine);
      }
    }
  }

  #drop(id: string, entry: { done: Promise<void> }) {
    if (this.#pairings.get(id) === entry) this.#pairings.delete(id);
  }

  async #pairOnce(receiver: LocalReceiver, signal: AbortSignal): Promise<void> {
    const show = (code: string) => this.#onPair({ receiver: receiver.receiver, name: receiver.hello.name, code });
    try {
      if (this.#closed.signal.aborted) throw new NoAnswer("no", "stopped");
      await receiver.pair(show, signal);
    } catch (e) {
      if (this.#closed.signal.aborted) throw new ShipGangError("unavailable", "the app closed while the person was asked to pair; nothing was sent");
      throw e;
    }
  }

  // Ends a pairing that is waiting for the person, so close leaves no socket or timer behind.
  close() {
    this.#closed.abort();
    for (const pairing of this.#pairings.values()) pairing.stop.abort();
  }

  // Each receiver's contacts; one that asks for pairing first is shown by its own name until it is paired.
  async list(): Promise<Listed[]> {
    return (await this.look()).listed;
  }

  async #listOf(receivers: LocalReceiver[], signal?: AbortSignal): Promise<Listed[]> {
    const lists = await Promise.all(receivers.map(async receiver => {
      const route = this.route(receiver.receiver);
      // From the receiver's own hello only, checked as any text from another program is.
      const folder = isFolder(receiver.hello.folder) ? receiver.hello.folder : undefined;
      const unpaired = () => {
        const { name } = receiver.hello;
        return [{ address: addressOf(route, ""), id: idOf(receiver.receiver, name), name, scope: "one" as const, abilities: [], note: "asks to pair first", paired: false, route, open: false, folder }];
      };
      // A refused key is tried once more only when another process of this app saved a newer one.
      for (let attempt = 0; attempt < 2 && receiver.paired; attempt++) {
        // oxlint-disable-next-line no-await-in-loop -- the second try needs the key the first one found
        const result = await receiver.request({ op: "list" }, { signal }).catch((): Body => ({}));
        if (reasonOf(result) !== "denied" || receiver.hello.access !== "pair") {
          const contacts: unknown[] = Array.isArray(result.contacts) ? result.contacts : [];
          return contacts.filter(isContact).map(c => Object.assign(c, { address: addressOf(route, c.address), id: idOf(receiver.receiver, c.name), paired: true, route, open: true, folder }));
        }
        // oxlint-disable-next-line no-await-in-loop -- the second try needs the key this finds
        await receiver.forget();
      }
      return unpaired();
    }));
    return lists.flat();
  }
}

export { isContact };
