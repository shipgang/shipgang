// The relay as one route: found from a join line or the join file, joined once, kept as a member key in a 0600 file.
import { readdir } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { INVITE_PREFIX } from "./invite.ts";
import { joinRelay, parseJoinFile, parseJoinLine, reachInvite, relayCall, routeOf, type JoinFile, type JoinLine, type RelayTarget } from "./relay.ts";
import { createSecret, folderOf, pinHash, readJoinFile, readSecret, relayPath, writeSecret } from "./local-files.ts";
import { withFields } from "./local-line.ts";
import { newKey, NoAnswer, ShipGangError, VERSION, isRecord } from "./protocol.ts";
import { waitFor, type Body, type CallOptions, type Route } from "./routes.ts";

// A join line or the path of a join file; undefined takes ~/.shipgang-machines/join if there is one, false none.
type JoinOption = string | false | undefined;
// routes: every address the relay told, host:port; host and port are the one that worked last.
interface Membership { host: string; port: number; pin: string; key: string; member?: string; routes?: string[] }
// A relay listens on a few addresses; a file that lists more was not written by one.
const ROUTES_MAX = 8;
const routesIn = (routes: unknown) => Array.isArray(routes) ? [...new Set(routes.filter((r): r is string => routeOf(r) !== undefined))].slice(0, ROUTES_MAX) : [];
const hostPort = (host: string, port: number) => (host.includes(":") ? "[" + host + "]" : host) + ":" + port;

async function joinFrom(option: JoinOption, home: string): Promise<JoinLine | JoinFile | undefined> {
  if (option === false) return undefined;
  const path = option === undefined ? join(home, ".shipgang-machines", "join") : option;
  if (option?.trim().replace(/^\/shipgang\s+join\s+/, "").startsWith(INVITE_PREFIX)) return reachInvite(option);
  // A line has spaces between its parts; a path to a file is one word.
  if (option !== undefined && /\s/.test(option.trim())) return parseJoinLine(option);
  // A mistyped line is one word too, so both readings are named.
  const unread = (why: string) => new ShipGangError("invalid", "join is neither a join line (host:port code pin) nor a join file that can be read: " + path + ": " + why);
  const text = await readJoinFile(path).catch((e: unknown) => {
    throw unread(e instanceof Error ? e.message : String(e));
  });
  if (text === undefined && option !== undefined) throw unread("no such file");
  return text === undefined ? undefined : parseJoinFile(text);
}

// What a leave keeps: the machine left this relay, and only a join given on purpose brings it back.
function hasLeft(text: string | undefined) {
  try {
    const m: unknown = text === undefined ? undefined : JSON.parse(text);
    return isRecord(m) && m.left === true;
  } catch {
    return false;
  }
}

function saved(path: string, text: string | undefined, pin?: string): Membership | undefined {
  let m: unknown;
  try {
    m = text === undefined ? undefined : JSON.parse(text);
  } catch {
    throw new ShipGangError("invalid", path + " is empty or cut short, so it holds no membership; delete it to join again");
  }
  if (!isRecord(m) || typeof m.pin !== "string" || (pin !== undefined && m.pin !== pin) || typeof m.key !== "string") return undefined;
  const kept = m.pin;
  const { host, port, key, member } = m;
  if (typeof host !== "string" || typeof port !== "number") return undefined;
  const routes = routesIn(m.routes);
  return { host, port, pin: kept, key, ...typeof member === "string" && { member }, ...routes.length && { routes } };
}

// Without a join file or line, the one relay this account joined before, so a one-use line need not be kept.
async function onlyMembership(dir: string): Promise<(Membership & { member: string }) | undefined> {
  const folder = join(dir, "relays");
  const names = (await readdir(folder).catch(() => [])).filter(file => /^[\da-f]{32}\.json$/.test(file));
  const read = await Promise.all(names.map(file => readSecret(join(folder, file)).then(text => ({ file, text }), (error: unknown) => ({ error }))));
  const files = read.filter(f => !("text" in f && hasLeft(f.text)));
  if (files.length > 1) {
    throw new ShipGangError("unavailable", files.length + " relays are kept in " + folder + " and no join file says which one to use: "
      + "put the join file of one in ~/.shipgang-machines/join, or pass it as join");
  }
  if (!files[0]) return undefined;
  if ("error" in files[0]) throw files[0].error;
  const m = saved(join(folder, files[0].file), files[0].text);
  return m?.member === undefined ? undefined : { ...m, member: m.member };
}

// The relay's own words for a removed key, with the step that joins again.
export function rejoin(e: ShipGangError): ShipGangError {
  if (e.reason !== "denied" || !/removed/i.test(e.message)) return e;
  return new ShipGangError("denied", "This machine was removed from the relay. To join again, make a code there (npm exec --package=@shipgang/sdk -- shipgang-relay code) and pass it as join.");
}

// One line while the person at the relay machine decides, as a pairing prints its code.
const waiting = (where: JoinLine | JoinFile) => (code: string) => console.error("ShipGang: waiting for the person at "
  + ("name" in where && where.name ? where.name : where.host + ":" + where.port) + " to accept this machine" + (code ? "; both screens show " + code : "") + ".");

// The relay shows a member by the name it asked for, so a person reads name@machine.
const machineName = () => hostname().split(".")[0]?.toLowerCase() || "machine";

export class RelayLink {
  readonly #app: string;
  readonly #home: string;
  readonly #option: JoinOption;
  #ready: Promise<Route | undefined> | undefined;
  // The relay's name for this machine, once joined: its own contacts are found here, not through the relay.
  machine: string | undefined;
  // host:port, to name the relay in an error.
  where: string | undefined;


  constructor(app: string, home: string, option: JoinOption) {
    this.#app = app;
    this.#home = home;
    this.#option = option;
  }

  async configured(): Promise<boolean> {
    const where = await joinFrom(this.#option, this.#home);
    if (where) return typeof this.#option === "string" || !hasLeft(await readSecret(relayPath(folderOf(this.#home), await pinHash(where.pin))).catch(() => undefined));
    return this.#option !== false && (await onlyMembership(folderOf(this.#home))) !== undefined;
  }

  // Joins at the first call that needs the relay; a failed join is tried again at the next. A caller that stops
  // stops waiting, and the join goes on for the others.
  route(signal?: AbortSignal): Promise<Route | undefined> {
    this.#ready ??= this.#open().catch((e: unknown) => {
      this.#ready = undefined;
      throw e;
    });
    return waitFor(this.#ready, signal);
  }

  async #open(): Promise<Route | undefined> {
    if (this.#option === false) return undefined;
    const where = await joinFrom(this.#option, this.#home);
    const dir = folderOf(this.#home);
    if (where) this.where = where.host + ":" + where.port;
    const m = where ? await this.#join(dir, where) : await onlyMembership(dir);
    if (!m) return undefined;
    this.where = m.host + ":" + m.port;
    this.machine = m.member;
    const id = await pinHash(m.pin);
    return { id, name: "relay", patienceMs: Number.POSITIVE_INFINITY, call: (body, options) => this.#call(m, body, options) };
  }

  // Joins at every start with the kept key: the same key is the same member, and the answer is the member's name now.
  async #join(dir: string, where: JoinLine | JoinFile): Promise<Membership | undefined> {
    const path = relayPath(dir, await pinHash(where.pin));
    const fresh = { host: where.host, port: where.port, pin: where.pin, key: newKey() };
    let text = await createSecret(path, JSON.stringify(fresh));
    if (hasLeft(text)) {
      if (typeof this.#option !== "string") return undefined;
      text = JSON.stringify(fresh);
      await writeSecret(path, text);
    }
    const kept = saved(path, text, where.pin);
    if (!kept) throw new ShipGangError("invalid", path + " does not hold a membership of this relay; delete it to join again");
    const { key, member, routes: told } = await this.#joinWith(where, kept.key, text !== JSON.stringify(fresh));
    const routes = told === undefined ? kept.routes : routesIn(told);
    const m = { ...kept, host: where.host, port: where.port, key, member, ...routes?.length && { routes } };
    // Fields this version does not know stay: the plugin keeps its own in the same file.
    const all: unknown = JSON.parse(text);
    if (m.member !== kept.member || m.host !== kept.host || m.port !== kept.port || m.key !== kept.key || String(m.routes) !== String(kept.routes)) {
      await writeSecret(path, JSON.stringify({ ...isRecord(all) && all, ...m }));
    }
    return m;
  }

  // Removed stays removed for the joins an app makes by itself, else remove would mean nothing; a join the person
  // gives on purpose gets a new key. The relay refuses a removed key before it reads the code, so the code still works.
  async #joinWith(where: JoinLine | JoinFile, key: string, kept: boolean): Promise<{ key: string; member: string; routes?: unknown }> {
    try {
      return await joinRelay(where, machineName(), key, waiting(where));
    } catch (e) {
      if (!kept || !(e instanceof ShipGangError) || e.reason !== "denied") throw e;
      if (typeof this.#option !== "string") throw rejoin(e);
      return joinRelay(where, machineName(), undefined, waiting(where));
    }
  }

  // A removed machine that the person joined again from another app has a new key in the shared file: it is taken
  // from there, and nothing here joins by itself. The relay checks the key first, so a refused call never ran.
  async #call(m: Membership, body: Body, options: CallOptions = {}): Promise<Body> {
    const result = await this.#send(m, body, options);
    if (!isRecord(result.error) || result.error.reason !== "denied") return result;
    const path = relayPath(folderOf(this.#home), await pinHash(m.pin));
    let now: Membership | undefined;
    try {
      now = saved(path, await readSecret(path).catch(() => undefined), m.pin);
    } catch {
      return result;
    }
    if (!now || now.key === m.key) return result;
    m.key = now.key;
    if (now.member !== undefined) this.machine = m.member = now.member;
    return this.#send(m, body, options);
  }

  #send(m: Membership, body: Body, options: CallOptions): Promise<Body> {
    const first = hostPort(m.host, m.port);
    const others = (m.routes ?? []).filter(r => r !== first).map(r => routeOf(r)!);
    return this.#from(m, [{ host: m.host, port: m.port }, ...others], body, options, false);
  }

  // Nothing reached the relay at the address that worked last: its other ones, in order, each with the pin checked before
  // anything is written. One that TLS reached comes first from then on. The same request again is safe at the same relay.
  async #from(m: Membership, [at, ...rest]: { host: string; port: number }[], body: Body, options: CallOptions, moving: boolean): Promise<Body> {
    try {
      const out = await this.#sendAt(m, at!, body, options);
      if (moving) await this.#moved(m, at!);
      return out;
    } catch (e) {
      const unsent = e instanceof NoAnswer && e.sent === "no" && !options.signal?.aborted;
      if (unsent && rest.length) return this.#from(m, rest, body, options, true);
      if (moving && !unsent && e instanceof NoAnswer) await this.#moved(m, at!);
      throw e;
    }
  }

  #sendAt(m: Membership, at: { host: string; port: number }, body: Body, options: CallOptions): Promise<Body> {
    const target: RelayTarget = { host: at.host, port: at.port, pin: m.pin, key: m.key };
    const { signal, timeoutMs } = options;
    const op = typeof body.op === "string" ? body.op : "";
    return relayCall(target, withFields(body, { op, v: VERSION, name: this.#app }), { ...signal && { signal }, ...timeoutMs !== undefined && { timeoutMs } });
  }

  // Kept for the next start and for the plugin, which reads the same file; a file that changed meanwhile stays as it is.
  async #moved(m: Membership, at: { host: string; port: number }) {
    m.host = at.host;
    m.port = at.port;
    this.where = hostPort(at.host, at.port);
    const path = relayPath(folderOf(this.#home), await pinHash(m.pin));
    const text = await readSecret(path).catch(() => undefined);
    let now: Membership | undefined;
    try { now = saved(path, text, m.pin); } catch { return; }
    if (!now || now.key !== m.key || (now.host === at.host && now.port === at.port)) return;
    const all: unknown = JSON.parse(text!);
    await writeSecret(path, JSON.stringify({ ...isRecord(all) && all, host: at.host, port: at.port })).catch(() => undefined);
  }
}
