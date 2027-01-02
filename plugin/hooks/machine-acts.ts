import type { EngineInterface } from "claude-code";
import type { Terminal } from "../contacts/hooks/main";
import { at, findRelays, joined, joinFrom, joinInvite, joinLine, knockRelay, leaveRelay, machinesOf, renameMachine, type Found } from "../contacts/hooks/relay";
import type { Done } from "../contacts/hooks/relay-join";
import { answerAsk, askingHere, hosting, type Asking, type InviteInfo } from "../contacts/hooks/relay-host";
import { noteOf, openAsk, type Note } from "../contacts/hooks/membership";
import { askFirst, endInvite, invitedLine, inviteHere, removeHere } from "../contacts/hooks/relay-invite";
import { acceptNear, endNear, inviteNear, refuseNear, unblockNear, type Near } from "../contacts/hooks/relay-near";
import { givenName, machineName } from "../contacts/hooks/relay-where";
import { sessionsHere, setShared, setStartsShared, sharedOn, startsShared, type OpenSession } from "../contacts/hooks/share";
import { reportMachines, shipgangV1 } from "./live-feed";

// While a board is open, the relay is asked at most this often, Tailscale less often.
const LOOK_MS = 5000;
const FOUND_MS = 60_000;
const ONLINE_MS = 120_000;
// A machine refused or removed must still hear it from the relay, at its next ask.
const EMPTY_MS = 60_000;
// A pasted invite with eight addresses, IPv6 ones included, is some 700 characters.
const TEXT_MAX = 1100;
/** The door names the session it chose, until when a page is open, and the sessions it shows. */
const OPEN = "/board.open";
const LINE = /^\s*(?:\/shipgang\s+)?join\s+(\S+)\s+(\S+)\s+(\S+=)\s*$/;
const INVITE = /^\s*(?:(?:\/shipgang\s+)?join\s+)?(sg1\.\S+)\s*$/;
// live_report refuses a whole report past its limits, so one long name from another machine would silence the board.
const NAME_MAX = 80;
const ID_MAX = 200;
const LIST_MAX = 50;
// A person can have dozens of sessions open, and one left out would be shared with no switch.
const SESSIONS_MAX = 200;
const cut = (s: string, n = NAME_MAX) => s.length > n ? s.slice(0, n - 1) + "…" : s;
const few = <T>(a: readonly T[], n = LIST_MAX) => a.slice(0, n);

type View = {
  at: number;
  name: string;
  note?: Note;
  shares: { rows: { id: string; name: string; on: boolean; as?: string }[]; fresh: boolean; more?: { on: number; off: number } };
  here?: { name: string; relay: string; state: "connected" | "down" | "removed" | "asking"; code?: string };
  list: { name: string; online: boolean; sessions: string[]; more?: number; route?: "lan" | "tailscale" }[];
  found: Found[];
  asking: Asking[];
  hosts?: true;
  invite?: InviteInfo;
};
export type MachineAct = { act: string; found?: unknown; ask?: unknown; text?: unknown; kind?: unknown; machine?: unknown; key?: unknown;
  address?: unknown; port?: unknown; pin?: unknown; session?: unknown; share?: unknown };
export type Outcome = { state: "done" | "refused"; say?: string; line?: string };

// busyAt: when the relay this machine hosts last had another machine in, an invite open or a machine asking; 0: not since it started.
const seen = { at: -Infinity, foundAt: -Infinity, found: [] as Found[], mine: false, name: "", busyAt: 0, looks: 0, shown: 0, open: [] as OpenSession[] };

async function chosen($: EngineInterface, now: number) {
  const [v1, id] = await Promise.all([shipgangV1($), $.session.id()]);
  const open = v1 ? await $.fs.read(v1 + OPEN).then(t => JSON.parse(t) as { session?: unknown; until?: unknown; sessions?: unknown }, () => undefined) : undefined;
  const mine = !!id && open?.session === id && typeof open.until === "number" && now < open.until;
  seen.open = mine && Array.isArray(open.sessions) ? open.sessions.filter((s): s is OpenSession => typeof s?.id === "string" && typeof s.name === "string") : [];
  return mine;
}

/** Looking for others matters only while this machine is with none. */
async function found($: EngineInterface, now: number) {
  if (now - seen.foundAt >= FOUND_MS) {
    seen.foundAt = now;
    const list = await findRelays($).catch(() => "");
    seen.found = typeof list === "string" ? [] : list;
  }
  return seen.found;
}

// again: once more after this machine was removed or stopped hosting, which leaves it alone.
async function view($: EngineInterface, ctx: Terminal, now: number, again = true): Promise<View> {
  const { here, relay } = ctx;
  const [j, hosting, note, ask, rows, fresh] = await Promise.all([joined($).catch(() => undefined), askingHere($).catch(() => undefined), noteOf($),
    openAsk($).catch(() => undefined), sessionsHere($, here, seen.open).catch(() => []), startsShared($)]);
  const name = j?.machine || await givenName($) || (seen.name ||= await machineName($));
  // Remove and the card act on the relay this machine hosts, so they show only when that is the one the list is of.
  const hosted = hosting && (j ? j.pin === hosting.pin : !ask) ? hosting : undefined;
  // Only time it was seen empty counts.
  if (!hosted) seen.busyAt &&= now;
  const v: View = { at: now, name, ...(note && { note }), shares: { rows: rows.map(s => ({ id: s.id, name: s.name, on: s.shared, ...(s.as && { as: s.as }) })), fresh },
    list: [], found: [], asking: hosted?.asking ?? [], ...(hosted && { hosts: true as const }), ...(hosted?.invite && { invite: hosted.invite }) };
  // A paste or an Accept keeps its new key in the membership before the relay lets it in.
  if (!j || !j.machine && ask) {
    v.found = j ? seen.found : await found($, now);
    if (ask) v.here = { name, relay: ask.address, state: "asking", ...(ask.code && { code: ask.code }) };
    return v;
  }
  const got = await machinesOf($, j);
  // Forgotten by now, unless it joined by the file.
  if (got === "removed" && !j.file && again) return view($, ctx, now, false);
  v.here = { name, relay: at(j.base), state: Array.isArray(got) ? "connected" : got === "removed" ? "removed" : "down" };
  if (!Array.isArray(got)) return v;
  const others = got.filter(m => m.machine !== j.machine);
  if (hosted && await settle($, ctx, hosted, others.length, now) && again) return view($, ctx, now, false);
  if (hosted && !others.length) v.found = await found($, now);
  const shared = new Map((await sharedOn($, here, j, relay).catch(() => [])).map(m => [m.machine, m.sessions]));
  v.list = others.map(m => ({
    name: m.machine, online: m.terminals > 0 || (m.seen !== undefined && now - m.seen < ONLINE_MS), sessions: shared.get(m.machine) ?? [], ...m.route && { route: m.route },
  }));
  return v;
}

/** A minute with nobody else in, nothing open and nobody asking: a relay Claude runs here stops, and this machine leaves it, so it
 * and the others are equal again. Only once something was there, as Host here starts one before its invite opens. */
async function settle($: EngineInterface, { here, relay }: Terminal, h: { asking: Asking[]; invite?: InviteInfo; near: boolean }, others: number, now: number) {
  if (others > 0 || h.asking.length > 0 || h.invite?.state === "open" || h.near) seen.busyAt = now;
  if (!seen.busyAt || now - seen.busyAt < EMPTY_MS || (await hosting($, here, relay)).state !== "on") return false;
  seen.busyAt = 0;
  await leaveRelay($, here, relay);
  return true;
}

/** Only the session a board chose asks anything, and only while that board is open; the others read one small file. */
export async function watchMachines($: EngineInterface, ctx: Terminal, force = false) {
  const now = await $.clock.now();
  if (!force && now - seen.at < LOOK_MS) return;
  seen.at = now;
  const look = ++seen.looks;
  if (!await chosen($, now)) {
    if (seen.mine) reportMachines($, null);
    seen.mine = false;
    seen.busyAt &&= now;
    return;
  }
  seen.mine = true;
  const v = clipped(await view($, ctx, now));
  // A look begun before an act may end after the act's own, with what was true before it.
  if (look < seen.shown) return;
  seen.shown = look;
  reportMachines($, v);
}

let watching: { cancel(): void } | undefined;
export function startMachineWatch($: EngineInterface, ctx: Terminal) {
  watching?.cancel();
  watching = $.clock.every(LOOK_MS, () => void watchMachines($, ctx).catch(() => undefined));
}

function clipped(v: View): View {
  const { here, invite, shares } = v;
  const past = shares.rows.slice(SESSIONS_MAX);
  const on = past.filter(s => s.on).length;
  return {
    ...v,
    name: cut(v.name),
    ...(v.note && { note: { ...v.note, relay: cut(v.note.relay, ID_MAX), ...(v.note.host && { host: cut(v.note.host) }) } }),
    shares: { ...shares, rows: few(shares.rows, SESSIONS_MAX).map(s => ({ ...s, id: cut(s.id, ID_MAX), name: cut(s.name, ID_MAX) })),
      ...(past.length && { more: { on, off: past.length - on } }) },
    ...(here && { here: { ...here, name: cut(here.name), relay: cut(here.relay, ID_MAX) } }),
    list: few(v.list).map(m => ({ ...m, name: cut(m.name), sessions: few(m.sessions, SESSIONS_MAX).map(s => cut(s)),
      ...(m.sessions.length > SESSIONS_MAX && { more: m.sessions.length - SESSIONS_MAX }) })),
    found: few(v.found).map(f => ({ ...f, name: cut(f.name), address: cut(f.address, ID_MAX), ...(f.owner && { owner: cut(f.owner, ID_MAX) }) })),
    asking: few(v.asking).map(a => ({ ...a, machine: cut(a.machine), from: cut(a.from, ID_MAX),
      ...(a.tailnet && { tailnet: { name: cut(a.tailnet.name, ID_MAX), ...(a.tailnet.owner && { owner: cut(a.tailnet.owner, ID_MAX) }) } }) })),
    ...(invite && { invite: { ...invite, joined: few(invite.joined).map(x => ({ ...x, machine: cut(x.machine) })), addresses: few(invite.addresses) } }),
  };
}

const refused = (say: string): Outcome => ({ state: "refused", say });

/** Only a machine the relay lists now, and only when the relay this machine joined is the one it hosts. */
async function removeListed($: EngineInterface, machine: unknown) {
  const [j, hosting] = await Promise.all([joined($).catch(() => undefined), askingHere($).catch(() => undefined)]);
  if (!j || j.pin !== hosting?.pin) return { ok: false, say: "Not removed: this machine does not host the relay it joined." };
  const got = await machinesOf($, j);
  if (typeof machine !== "string" || !Array.isArray(got) || !got.some(m => m.machine === machine && m.machine !== j?.machine)) return { ok: false, say: "Not removed: no machine called " + String(machine) + " has joined." };
  return removeHere($, machine);
}

async function joining($: EngineInterface, { here, relay }: Terminal, join: () => Promise<Done>): Promise<Outcome> {
  const d = await joinFrom($, here, relay, join);
  return d.ok || d.pending ? { state: "done", say: d.say } : refused(d.say);
}

/** A board's request, checked against this machine's own lists of now, never against what the page sent. */
export async function handleMachineAct($: EngineInterface, ctx: Terminal, req: MachineAct): Promise<Outcome> {
  const { here, relay } = ctx;
  const out = await (async (): Promise<Outcome> => {
    switch (req.act) {
      case "machine-join": {
        const f = seen.found.find(x => cut(x.name) === req.found);
        if (!f) return refused("That relay is not found on this tailnet now.");
        if (!f.mine) return refused("That relay is " + (f.owner ?? "another owner") + "'s: paste the line its machine shows.");
        return joining($, ctx, () => knockRelay($, here, relay, f.address));
      }
      case "machine-accept":
      case "machine-refuse": {
        const asking = (await askingHere($))?.asking;
        if (!asking?.some(a => a.id === req.ask)) return refused("That machine no longer asks to join.");
        const d = await answerAsk($, req.ask as string, req.act === "machine-accept");
        return d.ok ? { state: "done", say: d.say } : refused(d.say);
      }
      case "machine-leave": return { state: "done", say: await leaveRelay($, here, relay) };
      case "machine-line": {
        const d = await invitedLine($);
        return d.ok ? { state: "done", line: d.line } : refused(d.say);
      }
      case "machine-invite": {
        if (req.kind !== "one" && req.kind !== "several") return refused("An invite is for one machine or for several.");
        const d = await inviteHere($, here, relay, req.kind);
        return d.ok ? { state: "done", line: d.line } : refused(d.say);
      }
      case "machine-invite-end":
      case "machine-ask":
      case "machine-remove": {
        const d = req.act === "machine-invite-end" ? await endInvite($) : req.act === "machine-ask"
          ? typeof req.ask === "boolean" ? await askFirst($, req.ask) : { ok: false, say: "Ask is on or off." }
          : await removeListed($, req.machine);
        return d.ok ? { state: "done", say: d.say } : refused(d.say);
      }
      // The door checked these against this machine's own announcer and the node it listed.
      case "machine-near-accept": {
        const v1 = await shipgangV1($);
        return joining($, ctx, () => acceptNear($, here, relay, req as Near & { machine?: string }, v1));
      }
      case "machine-near-refuse":
      case "machine-near-unblock":
      case "machine-near-invite":
      case "machine-near-end": {
        const d = req.act === "machine-near-refuse" ? await refuseNear($, req as Near & { key: string; machine: string }, await shipgangV1($))
          : req.act === "machine-near-unblock" ? await unblockNear($, req.key as string, await shipgangV1($)) : req.act === "machine-near-invite"
          ? await inviteNear($, here, relay, req.key as string, req.machine as string, await shipgangV1($)) : await endNear($, req.key as string);
        return d.ok ? { state: "done", say: d.say } : refused(d.say);
      }
      case "machine-share": {
        if (typeof req.share !== "boolean") return refused("Sharing is on or off.");
        if (req.session === "new") { await setStartsShared($, req.share); return { state: "done" }; }
        const row = (await sessionsHere($, here, seen.open)).find(s => s.id === req.session);
        if (!row) return refused("That session is not open on this machine now.");
        await setShared($, here, relay, row.id, req.share);
        return { state: "done" };
      }
      case "machine-rename": {
        const d = typeof req.text === "string" ? await renameMachine($, req.text.trim()) : { ok: false, say: "Give the new name." };
        return d.ok ? { state: "done", say: d.say } : refused(d.say);
      }
      case "machine-paste": {
        const invite = typeof req.text === "string" && req.text.length <= TEXT_MAX ? INVITE.exec(req.text) : null;
        if (invite) return joining($, ctx, () => joinInvite($, here, relay, invite[1]!));
        const m = typeof req.text === "string" && req.text.length <= TEXT_MAX ? LINE.exec(req.text) : null;
        if (!m) return refused("That is not an invite. On the other machine press Add a machine with an invite, copy the line it shows, and paste all of it here.");
        return joining($, ctx, () => joinLine($, here, relay, m[1]!, m[2]!, m[3]!));
      }
    }
    return refused("Not a machine action.");
  })();
  await watchMachines($, ctx, true).catch(() => undefined);
  return out;
}
