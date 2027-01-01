// The one state machine of a message, shared by the receiver on its own socket, the in-memory host and the relay.
// Bindings authenticate and pass the caller in; this file never reads a socket, a file or a key.
import { ANSWER_BYTES, checkRequest, DEFAULT_LIMITS, errorBody, isFolder, MIN_KEEP_MS, randomHex, ShipGangError, VERSIONS, type Contact, type Request } from "./protocol.ts";
import type { Caller, Clock, Host, HostOptions } from "./host-types.ts";
import { Machine } from "./host-machine.ts";

export type * from "./host-types.ts";

// A reader accepts no more, so a longer list is cut after the last contact that fits.
function fitting(contacts: Contact[]): Contact[] {
  let bytes = Buffer.byteLength(JSON.stringify({ contacts: [] }));
  const kept: Contact[] = [];
  for (const contact of contacts) {
    bytes += Buffer.byteLength(JSON.stringify(contact)) + (kept.length ? 1 : 0);
    if (bytes > ANSWER_BYTES) break;
    kept.push(contact);
  }
  return kept;
}

const systemClock: Clock = {
  now: () => Date.now(),
  timer(ms, fire) {
    const handle = setTimeout(fire, ms);
    return () => clearTimeout(handle);
  },
};

export async function createHost(options: HostOptions): Promise<Host> {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  if (limits.keepMs < MIN_KEEP_MS) throw new RangeError("keepMs must be at least an hour");
  const { folder } = options;
  if (folder !== undefined && !isFolder(folder)) throw new RangeError("folder must be an absolute path on one line, with no control or invisible characters");
  const abilities = new Set(options.abilities ?? []);
  const saved = await options.store?.load();
  const epoch = saved?.epoch ?? randomHex(16);
  if (options.store && !saved) await options.store.save({ epoch, put: [], drop: [] });
  const machine = new Machine({
    limits, abilities, clock: options.clock ?? systemClock, store: options.store, epoch,
    records: saved?.records ?? [], closeSilentMs: options.closeSilentMs, present: options.present,
  });
  const hello = () => ({ versions: [...VERSIONS], name: options.name, abilities: [...abilities], access: options.access, limits, ...folder !== undefined && { folder } });

  function run(caller: Caller, request: Request, signal?: AbortSignal): Promise<object> | object {
    switch (request.op) {
      case "hello": return hello();
      case "list": return { contacts: fitting(machine.contacts(caller)) };
      case "send": return machine.send(caller, request);
      case "status": return machine.status(request, signal);
      case "cancel": return machine.cancel(caller, request);
      case "receive": return machine.receive(caller, request, signal);
      case "claim": return machine.claim(caller, request);
      case "shown": return machine.shown(caller, request);
      case "release": return machine.release(caller, request);
      case "finish": return machine.finish(caller, request);
      case "close": return machine.close(caller, request).then(() => ({}));
      case "pair": default: throw new ShipGangError("unsupported", request.op + " is answered by the binding, not the host");
    }
  }

  return {
    limits,
    hello,
    withdraw: from => machine.withdraw(from),
    async handle(caller, request, signal) {
      try {
        return await run(caller, checkRequest(request, limits, abilities), signal);
      } catch (e) {
        if (e instanceof ShipGangError) return errorBody(e);
        throw e;
      }
    },
    stop: () => machine.stop(),
  };
}
