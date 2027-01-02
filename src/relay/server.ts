// The relay: POST /v1 on the SDK's host, with members, join, notes and the owner's own commands around it.
import { createServer, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHost, type Caller, type Clock, type Host } from "../../sdk/src/host.ts";
import { checkRequest, errorBody, FIELDS, isRecord, LINE_BYTES, ShipGangError, socketFields, VERSION, VERSIONS, type Receive } from "../../sdk/src/protocol.ts";
import { defaultMachineName, givenMachineName } from "../../sdk/src/machine-name.ts";
import { kindOf } from "../../sdk/src/relay.ts";
import { inviteRoutes } from "./invite-routes.ts";
import { showCode } from "./invites.ts";
import { Members } from "./members.ts";
import { same, UNKNOWN } from "./words.ts";
import { addresses, certificate, hostPort, holdFolder, type Tls } from "./net.ts";
import { Notes } from "./notes.ts";
import { present, Terminals } from "./present.ts";
import { fileStore } from "./store.ts";

// Works for a Claude Code user and an SDK user alike, from any folder.
export const CODE_COMMAND = "npm exec --package=@shipgang/sdk -- shipgang-relay code";
export type Options = { port: number; listen: string[]; state: string; hosted: boolean; cli: string; instance?: string; clock?: Clock };
type Own = (machine: string, id: string, d: Record<string, unknown>, now: number, from: string) => object | Promise<object>;

const ABILITIES = ["inbox"];
const OWN_FIELDS = new Set([...FIELDS, "code", "cluster", "knock", "machine", "words", "corrects", "who", "project"]);
const DAY = 86_400_000;
const PROJECT_MAX = 80;
const ARRIVE_MS = 10_000;
const SECOND = 1000;
const OK = 200;
const CLOCK_FROM = 11;
const CLOCK_TO = 19;
const BAD = 400;
const FORBIDDEN = 403;
const NOT_FOUND = 404;
const NOT_POST = 405;
const FAILED = 500;
// A contact's name is made of it: one line the protocol would take as a name, else none.
const projectOf = (p: unknown) => {
  if (typeof p !== "string") return undefined;
  try { return socketFields({ name: p.slice(0, PROJECT_MAX) }).name; } catch { return undefined; }
};

/** What every request of our own must pass, as checkRequest does for the host's. */
function own(d: Record<string, unknown>) {
  if (d.v !== VERSION) throw new ShipGangError("version", "this relay speaks version " + VERSIONS.join(", "), VERSIONS);
  const requires = d.requires ?? [];
  if (!Array.isArray(requires) || requires.some(r => !OWN_FIELDS.has(String(r)))) throw new ShipGangError("unsupported", "requires names a field this relay does not know");
}

export async function serve(o: Options) {
  const dir = dirname(o.state);
  // Before anything is read: a second relay of one folder would offer each message twice.
  const hold = await holdFolder(dir);
  const members = new Members(o.state, join(dir, "join"), o.hosted ? "Ask for a new one on the machine that made it." : "On the relay machine run: " + CODE_COMMAND);
  const notes = new Notes(o.state.replace(/(\.json)?$/, "-notes.json"));
  const terminals = new Terminals();
  // Memory only, and only the kind: members need not learn each other's addresses.
  const cameBy = new Map<string, "lan" | "tailscale">();
  const holding = new Map<string, Set<AbortController>>();
  const store = fileStore(join(dir, "messages.json"));
  const host: Host = await createHost({ name: "ShipGang relay", access: "member", abilities: ABILITIES, store, closeSilentMs: DAY, clock: o.clock,
    present: (caller, listed) => present(listed, terminals, id => members.nameOf(id), Date.now(), caller.from) });
  let tls: Tls | undefined;
  const say = (text: string) => console.log(new Date().toISOString().slice(CLOCK_FROM, CLOCK_TO) + "  " + text);

  function machines(now: number) {
    return Object.entries(members.state.machines).map(([machine, m]) =>
      ({ machine, terminals: terminals.openCount(m.id, now), seen: m.seen, joined: m.joined, ...cameBy.has(m.id) && { route: cameBy.get(m.id) } }));
  }

  async function withdraw(id: string) {
    terminals.dropMember(id);
    cameBy.delete(id);
    for (const held of holding.get(id) ?? []) held.abort();
    await host.withdraw(id);
  }

  /** The key is refused at once; done only when both the file and the end of its messages took it. Else says what holds. */
  async function dropMachine(machine: string, removed: boolean): Promise<string | undefined> {
    const dropped = members.drop(machine, removed);
    if (!dropped) return "No machine called " + machine + " has joined.";
    const ended = await withdraw(dropped.member.id).then(() => true, () => false);
    if (dropped.saved && ended) { members.settle(machine); return undefined; }
    return "The key of " + machine + " is refused now" + (dropped.saved ? "" : ", but may work again after the relay restarts: the change could not be written")
      + (ended ? "." : (dropped.saved ? "; " : ", and ") + "its open questions could not be ended yet.") + " Try again.";
  }

  // A relay stopped between a member's leave and the end of its questions left them open.
  const ids = new Set(Object.values(members.state.machines).map(m => m.id));
  for (const owner of store.owners()) if (!ids.has(owner)) await host.withdraw(owner);

  // The relay's own ops; those beginning with x- are named in hello.
  const ownOps = new Map<string, Own>([
    ["leave", async machine => {
      const holds = await dropMachine(machine, false);
      if (holds) { say(holds); throw new Error(holds); }
      say(machine + " left.");
      return {};
    }],
    ["x-note", (machine, _, d, now) => notes.save(machine, d, now)],
    ["x-notes", (_machine, _, d) => notes.find(d)],
    ["x-rename", (machine, _, d) => {
      const r = members.rename(machine, d.machine);
      if (r.machine !== machine) say(machine + " is now " + r.machine + ".");
      return r;
    }],
    ["x-machines", (machine, _, _d, now) => ({ me: machine, machines: machines(now).map(m => ({ machine: m.machine, terminals: m.terminals, seen: m.seen, ...m.route && { route: m.route } })) })],
    ["x-routes", (_machine, _id, _d, _now, from) => ({ routes: routesFor(from) })],
  ]);
  const advertised = [...ownOps.keys()].filter(op => op.startsWith("x-"));

  async function asMember(bearer: string, d: Record<string, unknown>, signal: AbortSignal, from: string): Promise<object> {
    const found = members.byKey(bearer);
    if (!found) throw new ShipGangError("denied", members.keyRemoved(bearer) ?? UNKNOWN);
    const [machine, m] = found;
    const now = Date.now();
    members.touch(m, now);
    const kind = kindOf(from);
    if (kind === "LAN" || kind === "tailscale") cameBy.set(m.id, kind === "LAN" ? "lan" : "tailscale");
    else cameBy.delete(m.id);
    const ours = typeof d.op === "string" ? ownOps.get(d.op) : undefined;
    if (ours) { own(d); return ours(machine, m.id, d, now, from); }
    const caller: Caller = { from: m.id, name: socketFields(d).name + "@" + machine };
    if (d.op === "receive") return received(caller, m.id, d, signal, bearer);
    const out = await host.handle(caller, d, signal);
    if (d.op === "close" && typeof d.instance === "string") terminals.close(m.id, d.instance);
    return out;
  }

  /** The receivers a list shows, and the machines page, come from who is waiting or asked lately. */
  async function received(caller: Caller, member: string, d: Record<string, unknown>, signal: AbortSignal, bearer: string) {
    // Only a receive the host takes counts as a terminal that is open.
    const { instance } = checkRequest(d, host.limits, new Set(ABILITIES)) as Receive;
    const known = terminals.get(member, instance) !== undefined;
    let refused = false;
    const s = terminals.enter(member, instance, caller,
      { typed: typeof d["x-typed"] === "number" ? d["x-typed"] : undefined, project: projectOf(d["x-project"]) }, Date.now());
    const held = new AbortController();
    const mine = holding.get(member) ?? new Set();
    holding.set(member, mine.add(held));
    try {
      // Both sources live as long as this call (the response and holding keep them), so Node 22's collection of any() sources does not apply.
      const out = await host.handle(caller, d, AbortSignal.any([signal, held.signal]));
      refused = "error" in out;
      if (!members.nameOf(member)) throw new ShipGangError("denied", members.keyRemoved(bearer) ?? UNKNOWN);
      return out;
    } finally {
      mine.delete(held);
      if (!mine.size) holding.delete(member);
      terminals.leave(s, Date.now(), signal.aborted);
      // A receive the host refused, as busy, opened no terminal; kept, each new instance would stay for a day.
      if (refused && !known && !s.waiting) terminals.close(member, instance);
    }
  }

  async function v1(bearer: string, d: unknown, signal: AbortSignal, from: string): Promise<object> {
    try {
      if (!isRecord(d)) throw new ShipGangError("invalid", "a request is one JSON object");
      if (d.op === "hello") {
        const hello = await host.handle({ from: "", name: "" }, d, signal) as Record<string, unknown>;
        return "error" in hello ? hello : { ...hello, abilities: [...(hello.abilities as string[]), ...advertised], pin: tls!.pin };
      }
      if (d.op === "join") {
        own(d);
        // Every start of an app on a joined machine asks again.
        const r = members.join(d, Date.now(), from);
        if ("pending" in r) {
          if (r.fresh) say(r.fresh.machine + " at " + from + " asks to join" + (r.code ? ", showing " + r.code : "") + ". Accept or refuse it on the Machines page.");
          return { pending: r.pending, ...r.code && { code: r.code } };
        }
        const { known, ...joined } = r;
        if (!known) say(joined.member + " joined.");
        return { ...joined, routes: routesFor(from) };
      }
      // Before it joined, so signed by the key the invitation names.
      if (d.op === "refuse") {
        own(d);
        const machine = members.nearRefuse(d.near, Date.now());
        if (!machine) throw new ShipGangError("denied", "No invitation for this machine is open here.");
        say(machine + " said no to the invitation.");
        return {};
      }
      if (d.op === "unrefuse") {
        own(d);
        const machine = members.near.unrefuse(d.near);
        if (!machine) throw new ShipGangError("denied", "No refused invitation for this machine is here.");
        say(machine + " took its no back.");
        return {};
      }
      const asker = d.op === "leave" ? members.unask(bearer) : undefined;
      if (asker !== undefined) {
        say(asker + " no longer asks to join.");
        return {};
      }
      return await asMember(bearer, d, signal, from);
    } catch (error) {
      if (error instanceof ShipGangError) return errorBody(error);
      throw error;
    }
  }

  const invites = inviteRoutes(members, () => ({ hosts, port, pin: tls!.pin }), say, givenMachineName(dir) ?? await defaultMachineName());
  const adminRoutes: Record<string, (d: Record<string, unknown>) => object | Promise<object>> = {
    ...invites,
    "/admin/key": d => {
      if (d.op === "off") {
        members.file.off();
        say("Joining with the join file is off.");
        return { say: "Joining with the join file is off: " + members.file.path + " is deleted. Machines that joined keep their own keys." };
      }
      if (d.op !== undefined && d.op !== "new") return { status: BAD, say: "Usage: " + o.cli + " key [new | off]" };
      const left = members.file.ensure(keyLine, d.op === "new");
      if (left) return { say: left };
      if (d.op === "new") say("A new cluster key is in the join file; the old one no longer joins.");
      // Not the key itself: the answer lands in scrollback or a transcript.
      return { say: "The join file for " + hostPort(reach, port) + " is " + members.file.path + ".\nCopy it to ~/.shipgang-machines/join on every other machine. "
        + "Claude Code there joins by itself the next time it starts." };
    },
    "/admin/code": () => { const text = members.newCode(); say(text); return { say: text, join: inviteLine() }; },
    "/admin/hosting": () => ({ hosted: o.hosted, pin: tls!.pin }),
    // For this machine's own sessions, which join at once whatever the person chose for others.
    "/admin/here": () => ({ code: members.hereCode() }),
    "/admin/list": () => ({ machines: machines(Date.now()) }),
    "/admin/answer": d => {
      const machine = typeof d.id === "string" ? members.answer(d.id, d.yes === true, Date.now()) : undefined;
      if (!machine) return { status: NOT_FOUND, say: "No machine asks to join with that id now." };
      say(machine + (d.yes === true ? " joined." : " was refused."));
      return { machine, joined: d.yes === true };
    },
    // This machine leaves the relay it hosts: the others are on their own too, and hear it while the relay waits to end.
    "/admin/end": async d => {
      const others = members.endFor(String(d.me), Date.now());
      const held = (await Promise.all(others.map(n => dropMachine(n, true)))).filter(h => h !== undefined);
      say("This machine leaves; " + others.length + " other machines are out.");
      return held.length ? { status: FAILED, say: held.join(" ") } : { machines: others };
    },
    "/admin/remove": async d => {
      const name = String(d.machine);
      if (!members.has(name)) return { status: NOT_FOUND, say: "No machine called " + name + " has joined." };
      const holds = await dropMachine(name, true);
      if (holds) return { status: FAILED, say: holds };
      say(name + " removed.");
      // Else the removed machine pastes the same line and is back.
      const ended = members.endSeveral();
      return { say: name + " is removed: its key no longer works."
        + " It stays out until someone joins it again there." + (ended ? " The invite for several machines ended too, so it cannot come back with it." : "")
        + (members.file.cluster() ? " Whoever has the join file still can: " + o.cli + " key new makes a new one." : "") };
    },
  };

  function handle(req: IncomingMessage, res: ServerResponse) {
    let body = "";
    let size = 0;
    let over = false;
    // Else a letter split between two packets arrives as two broken ones.
    req.setEncoding("utf8");
    const reply = (status: number, out: unknown, close = false) => {
      res.writeHead(status, { "content-type": "application/json", ...close && { connection: "close" } });
      res.end(JSON.stringify(out ?? null));
    };
    req.on("data", (chunk: string) => {
      size += Buffer.byteLength(chunk);
      // Anyone on the network may call before joining: one request must not fill the relay's memory.
      if (size > LINE_BYTES) { over = true; req.pause(); reply(OK, errorBody(new ShipGangError("invalid", "a request is at most " + LINE_BYTES + " bytes")), true); return; }
      body += chunk;
    });
    req.on("end", () => {
      if (over) return;
      const bearer = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      if (req.method !== "POST") return reply(NOT_POST, { say: "POST only." });
      let d: unknown;
      try { d = JSON.parse(body || "{}"); } catch { return reply(OK, errorBody(new ShipGangError("invalid", "not JSON")), true); }
      if (req.url === "/v1") {
        const stop = new AbortController();
        res.on("close", () => stop.abort());
        // The socket's peer, never an address the request names.
        const from = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
        return void v1(bearer, d, stop.signal, from).then(out => reply(OK, out), () => reply(FAILED, { say: "The relay failed." }));
      }
      const admin = adminRoutes[req.url ?? ""];
      if (!admin) return reply(NOT_FOUND, { say: "No such call." });
      if (!same(bearer, members.state.admin)) return reply(FORBIDDEN, { say: "Only the relay machine's own commands." });
      void Promise.resolve().then(() => admin(isRecord(d) ? d : {})).then(out => reply((out as { status?: number }).status ?? OK, out),
        () => reply(FAILED, { say: "The relay failed." }));
    });
  }

  const hosts = addresses(o.listen);
  const servers: Server[] = [];
  let port = o.port;
  const reach = hosts.find(h => kindOf(h) === "tailscale") ?? hosts.find(h => kindOf(h) === "LAN") ?? hosts[0]!;
  /** Every address a member may try when the one it uses stops answering; a loopback one only to a member on this machine. */
  const routesFor = (from: string) => hosts.filter(h => kindOf(h) !== "this machine" || kindOf(from) === "this machine").map(h => hostPort(h, port));
  const joinLine = () => {
    const code = members.invites.openOne(Date.now()) ?? members.newOne();
    return "/shipgang join " + hostPort(reach, port) + " " + showCode(code.letters) + " " + tls!.pin;
  };
  /** The line of the invite the card shows, with every address. */
  const inviteLine = () => (invites["/admin/invite-line"]!({}) as { join: string }).join;
  const keyLine = (cluster: string) => hostPort(reach, port) + " " + cluster + " " + tls!.pin;
  if (o.hosted && !o.listen.length && kindOf(reach) === "this machine") {
    console.error("This machine has neither a Tailscale nor a LAN address now, so no other machine could reach a relay here.");
    process.exit(3);
  }
  for (const address of hosts) {
    // They limit how long a request may take to arrive, not a held answer.
    const server = createServer({ ...tls, handshakeTimeout: ARRIVE_MS, connectionsCheckingInterval: SECOND }, handle);
    server.headersTimeout = ARRIVE_MS;
    server.requestTimeout = ARRIVE_MS;
    await new Promise<void>((resolve, reject) => { server.once("error", reject).listen(port, address, resolve); });
    port = (server.address() as { port: number }).port;
    // Made by the one process that holds the port: two that start at once would write the key over each other.
    if (!tls) { tls = certificate(dir); server.setSecureContext(tls); }
    members.pin = tls.pin;
    servers.push(server);
  }
  // With the address of this start, so a relay that moved needs no "key" run.
  const left = members.state.keyOff ? undefined : members.file.start(keyLine, kindOf(reach) === "this machine");
  if (left) say(left);
  const forgetIdleTerminals = (now: number) => terminals.prune(now, DAY);
  return { members, host, terminals, servers, port, hosts, reach, tls: tls!, say, joinLine, inviteLine, dropMachine, forgetIdleTerminals, ready: hold.ready,
    hosting: () => { try { return readFileSync(join(dir, "host"), "utf8").trim() === "on"; } catch { return false; } } };
}
