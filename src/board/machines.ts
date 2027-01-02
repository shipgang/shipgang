import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { LiveFile, LiveMachines, LiveNearby } from "../live/format.ts";
import { writeAtomic } from "../live/writer.ts";
import { kindOf } from "../../sdk/src/relay.ts";
import type { Machine, MachineAct } from "./view.ts";

// A pasted invite with eight addresses, IPv6 ones included, is some 700 characters.
const TEXT_MAX = 1100;
// As the relay takes a machine's name.
const NAME_MAX = 80;
const HERE = { connected: "online", down: "offline", removed: "removed", asking: "joining" } as const;

/** Only one session asks the relay and Tailscale for a board: the newest that takes requests, as it is the likeliest to stay. */
export function reporter(live: LiveFile[]) {
  return live.filter(f => f.takes).sort((a, b) => b.started - a.started || a.instance.localeCompare(b.instance))[0];
}

/** Named outside live/, whose watcher would otherwise wake the board on its own write. */
export function writeOpen(home: string, session: string, until: number, sessions: { id: string; name: string }[]) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const path = join(home, "board.open");
  writeAtomic(path, JSON.stringify({ session, until, sessions }));
}

// Tailscale's MagicDNS names end in .ts.net; a loopback address is a tunnel, whose route is not known here.
export function routeOf(address: string): Machine["route"] {
  const host = address.replace(/^\[([^\]]+)\](?::\d+)?$/, "$1").replace(/^([^:]+):\d+$/, "$1").replace(/\.$/, "");
  if (/\.ts\.net$/i.test(host)) return "tailscale";
  const kind = kindOf(host);
  return kind === "tailscale" ? "tailscale" : kind === "LAN" ? "lan" : undefined;
}
const routed = (address: string) => { const route = routeOf(address); return route ? { route } : {}; };

// An outcome stays on the inviter's board this long after the invitation would have ended.
const OUTCOME_MS = 600_000;
// A refusal holds on the inviter's card this long, in case the refused machine's unblock never arrives.
const REFUSED_MS = 3_600_000;
export const NO_FINDER = "Open Claude Code on this computer: it finds the machines on this network while it runs.";
// Claude Code or the server it started is older than this board: no session here tells it anything.
export const NONE_TELLS = "Your machines show here once a session restarts: in its terminal, quit, then run claude --resume. It keeps the conversation. If this stays, run claude update.";

/** find: the switch, undefined before a board was opened here. near: what this machine hears, when it finds machines. */
export type Nearness = { find?: boolean; near?: LiveNearby; now: number };

// Removed, the relay answers this machine nothing more; its machine's name is known while its announcer is heard here.
const hostHeard = (relay: string, near: LiveNearby | undefined) =>
  near?.machines.find(x => x.host && (x.address.includes(":") ? "[" + x.address + "]" : x.address) + ":" + x.host.port === relay)?.name;

const SAID = { removed: " removed this machine.", refused: " said no.", ended: " ended the group." };
const noteOf = (m: LiveMachines, near: LiveNearby | undefined) => m.note && (m.note.host ?? hostHeard(m.note.relay, near) ?? m.note.relay) + SAID[m.note.what];

// A relay that runs here with nobody else in connects nothing.
const isAlone = (m: LiveMachines) => !m.here || (m.hosts === true && m.here.state === "connected" && !m.list.length);

export function machineNodes(m: LiveMachines, n: Nearness = { now: Date.now() }): Machine[] {
  const h = m.here;
  const alone = isAlone(m);
  const note = noteOf(m, n.near);
  // Accepted nearby, the digits are the two announcers', as on the host's card.
  const code = h?.code ?? (h?.state === "asking" ? n.near?.invites.find(i => i.address + ":" + i.port === h.relay)?.code : undefined);
  const here: Machine = {
    key: "m:here", name: h?.name ?? m.name ?? "This machine", state: alone ? "alone" : HERE[h!.state], sessions: [], ...(!alone && routed(h!.relay)),
    // A removed machine gets back in with a new invite, pasted where it is.
    acts: [...alone ? ["machine-paste" as const] : ["machine-leave" as const, ...(h!.state === "removed" ? ["machine-paste" as const] : [])], ...h && m.hosts ? hostActs(m) : alone ? ["machine-invite" as const] : [],
      ...n.find === undefined ? [] : ["machine-find" as const], ...m.shares ? ["machine-share" as const] : [], ...!h || h.state === "connected" ? ["machine-rename" as const] : []],
    ...(note && { note }), ...(m.shares && { shares: m.shares }), ...(code && { code }), ...(h?.state === "removed" && { host: hostHeard(h.relay, n.near) ?? h.relay }), ...(m.invite && { card: m.invite }), ...findOf(n),
  };
  const nodes = [here];
  const keys = new Set([here.key]);
  const add = (n: Machine) => { if (!keys.has(n.key)) { keys.add(n.key); nodes.push(n); } };
  for (const o of m.list) add({ key: "m:" + o.name, name: o.name, state: o.online ? "online" : "offline", sessions: o.sessions, acts: m.hosts ? ["machine-remove"] : [],
    ...(o.more && { more: o.more }), ...(o.route && { route: o.route }) });
  for (const a of m.asking) add({
    key: "q:" + a.id, name: a.machine, state: "asking", sessions: [], since: a.at, acts: ["machine-accept", "machine-refuse"], ...routed(a.from),
    // Invited nearby: the digits are the two announcers', as the asker's card shows them.
    ...(a.near ? { near: true as const, ...cardOf(n.near?.invited.find(i => i.key === a.near)) } : a.code && { code: a.code }), ...(a.invite && { invite: true as const }),
    from: { address: a.from, ...(a.tailnet && { tailnet: a.tailnet.name, ...(a.tailnet.owner && { owner: a.tailnet.owner }) }) },
  });
  // The same relay only when the pin is the same: a name is free to copy.
  const found = new Set(!alone ? [] : m.found.flatMap(f => f.pin ? [f.pin] : []));
  for (const x of n.find ? nearNodes(m, n.near, n.now, found) : []) add(x);
  // One relay per machine: a found one is offered only while this machine has none.
  // Another owner's relay could be anyone's on a shared tailnet: it is shown with its owner and joined by its line.
  if (alone) for (const f of m.found) add({ key: "f:" + f.name, name: f.name, state: "found", sessions: [], acts: f.mine ? ["machine-join"] : [], ...routed(f.address),
    from: { address: f.address, ...(f.owner && { owner: f.owner }) } });
  return nodes;
}

const cardOf = (c: { code?: string; check?: "checking" | "failed" } | undefined): { code: string } | { check: "checking" | "failed" } =>
  c?.code ? { code: c.code } : { check: c?.check ?? "failed" };

const findOf = (n: Nearness) => n.find === undefined ? {} : { find: { on: n.find, ...(n.find && n.near?.note ? { note: n.near.note } : {}) } };

/** Only the board's own machine before any session reported: the switch, and who would find machines. open: a Claude session
 * runs here; tells: one reported, so it looks after machines in a moment. */
export function aloneNode(n: Nearness, open: boolean, tells: boolean): Machine[] | undefined {
  if (n.find === undefined) return undefined;
  const f = findOf(n).find!;
  return [{ key: "m:here", name: "This machine", state: "alone", sessions: [], acts: ["machine-find"], ...(open && !tells && { note: NONE_TELLS }),
    find: { ...f, ...(f.on && !open && !f.note ? { note: NO_FINDER } : {}) } }];
}

function nearNodes(m: LiveMachines, near: LiveNearby | undefined, now: number, found: Set<string>): Machine[] {
  if (!near) return [];
  const member = near.member;
  // The announcer already knows this machine is out and the last look at the relay does not: its machines would stand here twice.
  if (m.here?.state === "connected" && !m.hosts && !member) return [];
  const nodes: Machine[] = [];
  const records = new Map((m.hosts ? near.invited : []).filter(i => i.state !== "refused" || now < i.until + REFUSED_MS).map(i => [i.key, i]));
  const blocked = new Map((near.blocked ?? []).map(b => [b.key, b]));
  for (const x of near.machines) {
    // Its own relay's host is in the list already; a relay found on the tailnet keeps its owner there.
    if (x.host && (member && x.host.pin === member.pin || found.has(x.host.pin))) continue;
    const rec = records.get(x.key);
    records.delete(x.key);
    const no = blocked.delete(x.key);
    // Hosting with nobody else in, it can still join this one, unless this one asks to join it or another.
    const group = x.host && (!x.host.alone || m.here?.state === "asking");
    // A host only heard is joined by its invitation: Join needs a proven identity, a found relay on this person's login.
    const acts: MachineAct[] = no ? ["machine-unblock"] : group || member ? []
      // No digits to compare: Invite again gives new ones.
      : rec?.state === "open" ? [...rec.check === "failed" ? ["machine-invite" as const] : [], "machine-invite-end"] : rec?.state === "refused" || rec?.state === "joined" ? [] : ["machine-invite"];
    nodes.push({ key: "n:" + x.id, name: x.name, state: no ? "blocked" : "nearby", sessions: [], acts, ...routed(x.address), from: { address: x.address },
      ...(group && { hosts: true as const }), ...(!group && member?.host && { inviter: member.host }), ...(rec && { invited: invitedOf(rec) }) });
  }
  // Gone quiet, as one that joined does: its invitation still says how it ended.
  for (const rec of records.values()) if (now < rec.until + OUTCOME_MS) nodes.push({ key: "n:" + rec.id, name: rec.machine, state: "nearby", sessions: [],
    acts: rec.state === "open" ? ["machine-invite-end"] : [], invited: invitedOf(rec) });
  for (const b of blocked.values()) nodes.push({ key: "n:" + b.id, name: b.machine, state: "blocked", sessions: [], acts: ["machine-unblock"] });
  // One relay per machine: an invitation counts only while this one has none.
  if (isAlone(m) || m.here?.state === "removed") for (const i of near.invites) nodes.push({ key: "v:" + i.id, name: i.name, state: "invites", sessions: [], since: i.at, ...cardOf(i), acts: ["machine-accept", "machine-refuse"], ...routed(i.address),
    from: { address: i.address } });
  return nodes;
}

const invitedOf = (r: LiveNearby["invited"][number]) => ({ state: r.state, until: r.until, ...r.state === "open" && cardOf(r) });

// The switch and End now are the card's, so they come with it.
const hostActs = (m: LiveMachines): MachineAct[] =>
  ["machine-line", "machine-invite", ...(m.invite ? ["machine-ask" as const] : []), ...(m.invite?.state === "open" ? ["machine-invite-end" as const] : [])];

/** A page's machine act, held to the nodes the board last listed; the fields name only what the reporting session gave. */
export function machineRequest(machines: Machine[] | undefined, input: { act: unknown; on: unknown; text?: unknown; kind?: unknown; ask?: unknown; session?: unknown; share?: unknown },
  near?: LiveNearby) {
  const node = machines?.find(n => n.key === input.on);
  if (!node || !node.acts.includes(input.act as MachineAct)) return;
  if (node.key.startsWith("n:") || node.key.startsWith("v:")) return nearRequest(node, input.act as MachineAct, near);
  switch (input.act as MachineAct) {
    case "machine-join": return { found: node.key.slice(2) };
    case "machine-accept":
    case "machine-refuse": return { ask: node.key.slice(2) };
    case "machine-paste": return typeof input.text === "string" && input.text.length <= TEXT_MAX ? { text: input.text } : undefined;
    case "machine-invite": return input.kind === "one" || input.kind === "several" ? { kind: input.kind } : undefined;
    case "machine-ask": return typeof input.ask === "boolean" ? { ask: input.ask } : undefined;
    case "machine-remove": return { machine: node.name };
    case "machine-share": return typeof input.share === "boolean" && (input.session === "new" || node.shares?.rows.some(r => r.id === input.session))
      ? { session: input.session as string, share: input.share } : undefined;
    case "machine-rename": return typeof input.text === "string" && input.text.trim() && input.text.length <= NAME_MAX ? { text: input.text.trim() } : undefined;
    default: return {};
  }
}

/** What the request names comes from this machine's announcer, held to the node the board last listed. */
function nearRequest(node: Machine, act: MachineAct, near: LiveNearby | undefined) {
  const id = node.key.slice(2);
  if (node.key.startsWith("v:")) {
    const i = near?.invites.find(x => x.id === id);
    return i && (act === "machine-accept" || act === "machine-refuse")
      ? act === "machine-accept" ? { act: "machine-near-accept" as const, near: id, address: i.address, port: i.port, pin: i.pin, machine: i.name }
        : { act: "machine-near-refuse" as const, near: id, address: i.address, port: i.port, pin: i.pin, key: i.key, machine: i.name } : undefined;
  }
  if (act === "machine-unblock") { const b = near?.blocked?.find(y => y.id === id); return b && { act: "machine-near-unblock" as const, near: id, key: b.key }; }
  const x = near?.machines.find(y => y.id === id);
  const key = x?.key ?? near?.invited.find(y => y.id === id)?.key;
  if (act === "machine-invite") return x && key ? { act: "machine-near-invite" as const, near: id, key, machine: node.name } : undefined;
  if (act === "machine-invite-end") return key ? { act: "machine-near-end" as const, near: id, key } : undefined;
}
