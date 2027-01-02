import type { EngineInterface } from "claude-code";
import { activate, remark, type Here } from "./deliver";
import { parseInvite, reach } from "./invite";
import { claimAsk, forgetKey, forgetRemoved, hasLeft, joined, keyFor, keyNow, learnRoutes, openAsk, point, remember, renewKey, setAsk, setNote } from "./membership";
import { at, denied, failure, kick, reasonOf, said, v1, type Answer, type Asked, type Relay } from "./relay-net";
import { atRelay, startOver } from "./relay-messages";
import { baseOf, JOIN_HOW, machineName, PIN, tailnetPin } from "./relay-where";

/** code: the six digits both screens show while this machine waits for the person there to accept it. refused: its person said no.
 * ended: its machine ended the group. asked: the relay that keeps the ask while it waits. withdrawn: taken back while the relay answered. */
export type Done = { ok: boolean; say: string; pending?: true; code?: string; refused?: true; ended?: true; asked?: Omit<Asked, "key">; withdrawn?: true };
const JOINED_MS = 5000;
export const KNOCK_EVERY_MS = 5000;
// The terminal that asked goes on, so its person hears the answer there; another takes over once it is quiet, as when it closed.
const TAKE_MS = 10_000;
// As long as the relay keeps an ask open.
const KNOCK_MS = 600_000;
const OLDER = "That relay is older and joins only with its line: on the relay machine open /shipgang machines, choose Add a machine, and paste the line here.";
const SHORT = /^\d{3} \d{3}$/;
/** The relay's words for a key it dropped as its own machine left, which ends the group. */
export const GROUP_ENDED = /^This machine was removed from the relay: its machine ended the group\b/;
const LATE = "The relay machine did not answer in time. Ask again.";

// A name is shown in lines and pages; one that could reorder or break them is not this machine's.
export const usable = (name: unknown) => typeof name === "string" && name.length > 0 && name.length <= 80 && !/[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(name) ? name : undefined;

/** Asks a relay found on this tailnet to let this machine in, then asks again until its person answers. */
// pin: the invite's, when it came with one; else only a peer of this tailnet can give it.
// near: the signed Accept of an invitation nearby; asking again needs none, as the relay keeps the ask, only that ask's key.
// host: the name its invite or invitation gave the relay's machine.
export async function knockRelay($: EngineInterface, here: Here, relay: Relay, address: string, pin?: string, near?: unknown, host?: string, key?: string): Promise<Done> {
  const was = await openAsk($);
  const done = await joinRelay($, here, relay, address, "", pin, undefined, host, near, key);
  await waiting($, relay, done, address, was?.address === address ? was.since : undefined, host);
  relay.knockSaid = done.ok || done.withdrawn ? undefined : done.say;
  if (done.refused) {
    // The relay keeps that key out as a removed one; kept here, it would read as a machine still joining.
    const j = await joined($).catch(() => undefined);
    if (j && !j.machine) await forgetRemoved($, j);
    await setNote($, { what: done.ended ? "ended" : "refused", relay: address, ...host && { host } });
  }
  return done;
}

async function waiting($: EngineInterface, relay: Relay, done: Done, address: string, since: number | undefined, host?: string) {
  const now = await $.clock.now();
  const { base, pin } = done.asked ?? {};
  // Taken back meanwhile: what is kept now, if anything, is a newer ask. One that failed elsewhere leaves the open ask alone.
  if (!done.withdrawn && (base || done.ok || (await openAsk($))?.address === address)) await setAsk($, base && pin ? { base, pin, address, since: since ?? now, asked: now, by: relay.terminal, ...done.code && { code: done.code }, ...host && { host } } : undefined);
  relay.knocking = await openAsk($);
}

export async function knockAgain($: EngineInterface, here: Here, relay: Relay) {
  const k = relay.knocking = await openAsk($);
  if (!k) return;
  const now = await $.clock.now();
  if (now - k.asked < (k.by === relay.terminal ? KNOCK_EVERY_MS : TAKE_MS) || !await claimAsk($, k, now, relay.terminal)) return;
  // The paste only said to wait, and nothing else tells an idle session how the wait ended.
  if (now - k.since > KNOCK_MS) {
    await setAsk($);
    return void (relay.knocking = undefined, relay.knockSaid = LATE, $.ui.toast(LATE + " · /shipgang"));
  }
  const done = await knockRelay($, here, relay, k.address, k.pin, undefined, k.host, k.key);
  if (!done.pending && !done.withdrawn) $.ui.toast((done.ok ? "Accepted: this machine is in" : done.say) + " · /shipgang");
}

/** One relay per machine: an Accept of an ask left elsewhere would add a machine that never comes, or move this one there. */
async function endOther($: EngineInterface, pin: string) {
  const was = await openAsk($);
  if (!was || was.pin === pin) return;
  await forgetKey($, was);
  await setAsk($);
  await v1($, was, was.key, { op: "leave", name: "session" }).catch(() => undefined);
}

// Only a peer on this tailnet can supply a missing pin. An empty code asks the relay machine's person instead.
// host: the name an invite gives the relay machine, for the words this machine's person reads.
export async function joinRelay($: EngineInterface, here: Here, relay: Relay, address: string, code: string, given?: string, name?: string, host?: string, near?: unknown, again?: string): Promise<Done> {
  const no = (say: string) => ({ ok: false, say });
  const base = await baseOf($, address);
  if (!base) return no("Not an address on this LAN or tailnet: " + address + ". A relay is only reached at a private address (10.x, 172.16-31.x, 192.168.x, 100.64-127.x, fd..) or a Tailscale machine's name.");
  if (given !== undefined && !PIN.test(given)) return no("That is not the relay's pin. Copy the whole line the relay shows: " + JOIN_HOW + ".");
  const pin = given ?? await tailnetPin($, base);
  if (!pin) return no("Copy the whole line the relay shows: " + JOIN_HOW + ". Without the pin at its end this machine cannot tell the relay from another machine at that address.");
  let r: Answer;
  // The key is this machine's own; the same key again is the same member, so a join whose answer was lost can be repeated.
  let key: { key: string; kept: boolean };
  const j = await joined($);
  // Left or removed, also when a paste since then got no answer: only a join that gets in ends that, or the join file would bring it back.
  const out = await hasLeft($, pin) || (j?.pin === pin && !j.machine && !j.file && (await openAsk($))?.pin !== pin);
  // Asked again with the ask's own key: one made now would bring back an ask taken back a moment ago.
  try { key = again ? { key: again, kept: true } : await keyFor($, base, pin, true); } catch (error) { return no((error as Error).message); }
  let used = key.key;
  const how = code ? { code } : { knock: true, ...near ? { near } : {} };
  const join = async (k: string) => v1($, { base, pin }, "", { op: "join", ...how, key: k, machine: name || await machineName($) });
  try {
    r = await join(used);
    // A removed key stays refused; the relay checks it before the code, so the code still works with a new one.
    // Without a code, removed means its person refused this machine: a new key must not ask again.
    if (code && reasonOf(r) === "denied" && key.kept && /removed/i.test(said(r) ?? "")) r = await join(used = await renewKey($, base, pin));
  } catch (error) {
    const why = failure(error);
    return no(why !== "down" ? denied(why, base) : "No relay answers at " + at(base) + ". Is it running, and is this machine on that network?");
  }
  // The ask was on its way when the person took it back, so the relay may have heard of that first.
  if ((typeof r.pending === "string" || !code && !r.error) && await keyNow($, pin) !== used) {
    await v1($, { base, pin }, used, { op: "leave", name: "session" }).catch(() => undefined);
    return { ...no("Taken back: this machine no longer asks the relay at " + at(base) + "."), withdrawn: true };
  }
  if (typeof r.pending === "string") {
    await endOther($, pin);
    await setNote($);
    const shown = typeof r.code === "string" && SHORT.test(r.code) ? r.code : undefined;
    return { ok: false, pending: true, asked: { base, pin }, ...shown && { code: shown }, say: (code ? "Waiting for the person at " + (host ?? at(base)) + " to accept this machine." : "Asked the relay at " + at(base) + ". It joins once the person there agrees.")
      + (shown ? " Both screens show " + shown + "." : "") };
  }
  const renewed = used !== key.key;
  if (r.member === undefined && (out || renewed) && await keyNow($, pin) === used) {
    await forgetKey($, { base, pin });
    if (renewed) await setNote($, { what: "removed", relay: at(base), ...host && { host } });
  }
  if (!code && reasonOf(r) === "invalid") return no(OLDER);
  if (!code && reasonOf(r) === "denied") {
    const why = said(r);
    if (GROUP_ENDED.test(why ?? "")) return { ...no((host ?? address) + " ended the group."), refused: true, ended: true };
    // The relay keeps a refused key out as a removed one and says only that; the board's note has these words.
    return { ...no(!why || /removed/i.test(why) ? (host ?? address) + " said no." : "Not let in at " + at(base) + ": " + why), refused: true };
  }
  const machine = usable(r.member);
  if (typeof r.member === "string" && !machine) return no("Not joined: the relay answered with a name this machine cannot use.");
  if (!machine) return no("Not joined: " + (said(r) ?? "the relay refused it."));
  await endOther($, pin);
  await remember($, { base, pin, machine });
  await learnRoutes($, pin, r.routes);
  await point($, pin, false, undefined, host);
  await setNote($);
  await remark($, here);
  await activate($, here);
  relay.removed = false;
  // "Can now message" holds once the first receive under this membership answered.
  await startOver($, relay);
  kick(relay);
  if (here.shared) await atRelay($, relay, JOINED_MS);
  return { ok: true, say: "Joined the relay at " + at(base) + " as \"" + machine + "\". Its key is saved on this machine.\n"
    + "Every Claude Code terminal here can now message the terminals of the other joined machines, and they can message these. "
    + "A message to a terminal is only read: the turn that shows it can search and read that project, and answer once." };
}


/** "/shipgang join <invite>": the relay at whichever of its addresses answers here, then as a line with its code. */
export async function joinInvite($: EngineInterface, here: Here, relay: Relay, word: string, name?: string): Promise<Done> {
  const invite = parseInvite(word);
  if (typeof invite === "string") return { ok: false, say: invite };
  const found = await reach($, invite);
  if ("say" in found) return { ok: false, say: "Not joined: " + found.say };
  return joinLine($, here, relay, found.address, invite.code, invite.pin, name, invite.host);
}

/** With a code: let in at once, or asked again as a found relay is, until the person there answers; the relay keeps the code for this key
 * meanwhile. */
export async function joinLine($: EngineInterface, here: Here, relay: Relay, address: string, code: string, pin?: string, name?: string, host?: string): Promise<Done> {
  const done = await joinRelay($, here, relay, address, code, pin, name, host);
  if (done.asked) {
    await waiting($, relay, done, address, undefined, host);
    relay.knockSaid = undefined;
    // A removed machine's loop may be in its minute of backing off.
    kick(relay);
  }
  return done;
}
