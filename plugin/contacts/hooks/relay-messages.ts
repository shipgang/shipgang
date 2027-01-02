import type { EngineInterface } from "claude-code";
import type { ContactOut, ContactPerson, ContactSent, ContactState } from "../../types/index";
import { deliver, rest, type Delivery, type Here } from "./deliver";
import type { ReadLock } from "./lock";
import { read } from "./machine";
import { MARK, nameOf, PREFIX } from "./names";
import { ask, at, denied, failure, HOLD_MS, joined, kick, reasonOf, said, unsent, v1, type Answer, type Joined, type Relay } from "./relay-net";
import { JOIN_HOW } from "./relay-where";
import { learnRoutes, trouble } from "./membership";

export const POLL_MS = 4000;
const RETRY_MS = 4000;
const FIRST_MS = 3000;
const CLAIM_TRIES = 3;
const CLAIM_PAUSE_MS = 1000;
// The plugin's own: a question waits for its answer as long as the relay keeps it.
const WAIT_MS = 7 * 86_400_000;
const RECEIPT_BYTES = 24;
// A relay's addresses change when its machine moves: asked at the start and then this often.
const ROUTES_MS = 3_600_000;
const GROUP_BYTES = 8;
const ADDRESS = /^relay:(one|group):(\S{1,300})$/;
export const askKey = (id: string) => "relay-ask/" + id;
export const claimKey = (id: string) => "relay-claim/" + id;
type Asked = { receipt: string; at: number };
type Claimed = { claim: string; at: number };
type Offer = { offer?: unknown; id?: unknown; to?: unknown; from?: unknown; name?: unknown; kind?: unknown; text?: unknown; thread?: unknown; replyTo?: unknown;
  state?: unknown; reason?: unknown; shown?: unknown };
/** denied: why is the relay's words. */
export type Joins = { byFile: () => Promise<void>; denied: (j: Joined, why?: string) => Promise<number> };

export const isTerminal = (id: string) => id.startsWith(PREFIX + "one:");
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
// The folder of a project stays on this machine; the relay sees only that two terminals share one.
async function groupOf(project: string) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(project))).slice(0, GROUP_BYTES));
}
const unreached = (why: ReturnType<typeof failure>, j: Joined) => why === "down" ? "the relay at " + at(j.base) + " does not answer."
  : denied(why, j.base).replace(/^./, c => c.toLowerCase());
/** Answers come back to the address this terminal's first receive brings: waited for, a few seconds at most. */
export async function atRelay($: EngineInterface, relay: Relay, ms: number) {
  if (relay.address !== undefined) return true;
  if (!relay.atRelay) {
    let resolve = () => {};
    relay.atRelay = { done: new Promise<void>(r => { resolve = r; }), resolve: () => resolve() };
  }
  const { done } = relay.atRelay;
  relay.wake?.();
  await Promise.race([done, $.clock.sleep(ms)]);
  return relay.address !== undefined;
}

/** What the relay gave this terminal belongs to one membership: after a join, or under another relay or key, it goes. */
export async function startOver($: EngineInterface, relay: Relay) {
  relay.address = relay.group = relay.busy = relay.under = relay.routesAt = undefined;
  relay.waits = false;
  for (const id of relay.held.keys()) await $.store.delete(claimKey(id)).catch(() => undefined);
  relay.held.clear();
  relay.listed.clear();
}
// Not the address: the same relay at another one keeps what it gave.
const underOf = (j: Joined) => j.pin + " " + j.key;
/** Another session joined: this one asks there now, not once its pause ends, a minute long after a removal. */
export async function catchUp($: EngineInterface, relay: Relay) {
  const j = await joined($);
  if (j && relay.under !== underOf(j)) kick(relay);
}
async function current($: EngineInterface, relay: Relay, j: Joined) {
  const under = underOf(j);
  if (relay.under === under) return;
  if (relay.under !== undefined) await startOver($, relay);
  relay.under = under;
}

export const woken = (relay: Relay) => new Promise<undefined>(resolve => { relay.wake = () => resolve(undefined); });

/** What a terminal does with one message offered to it: decide, then claim, and only then show it. */
async function offered($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, j: Joined, m: Offer): Promise<boolean> {
  if (typeof m.offer !== "string" || typeof m.id !== "string" || typeof m.text !== "string" || typeof m.name !== "string") return true;
  const kind = m.kind === "reply" && typeof m.replyTo === "string" ? { kind: "reply" as const, replyTo: m.replyTo }
    : m.kind === "question" ? { kind: "question" as const } : m.kind === "notice" ? { kind: "notice" as const } : undefined;
  if (!kind) return true;
  const offer = m.offer;
  const c: Delivery = { ...kind, id: m.id, from: PREFIX + m.name, name: m.name, text: m.text, thread: typeof m.thread === "string" && m.thread ? m.thread : m.id,
    ...m.to === relay.address && { session: here.id },
    ...kind.kind === "reply" && m.state === "ended" && { ended: { reason: String(m.reason), shown: String(m.shown) } } };
  let claim: string | undefined;
  const take = async () => {
    // No answer to a claim is not a claim: the same offer again returns it, and nothing may start before. Else the offer,
    // claimed at the relay, would never be offered again.
    let got: Answer | undefined;
    for (let i = 0; !got && i < CLAIM_TRIES; i++) {
      if (i) await $.clock.sleep(CLAIM_PAUSE_MS);
      got = await v1($, j, j.key, { op: "claim", name: nameOf(here), offer }).catch(() => undefined);
    }
    if (typeof got?.claim !== "string") return false;
    claim = got.claim;
    relay.held.set(c.id, { claim, kind: c.kind });
    if (c.kind === "question") await $.store.set(claimKey(c.id), { claim, at: await $.clock.now() } satisfies Claimed);
    return true;
  };
  let status: string;
  try { status = (await deliver($, here, lock, c, take)).status; } catch {
    if (claim) await settle($, relay, j, c.id, claim, await read($, "seen/" + c.id) !== undefined);
    return false;
  }
  if (status === "delivered" && !claim) await take();
  if (claim && status === "delivered") await shownAt($, relay, j, c.id);
  if (claim && status === "elsewhere") await settle($, relay, j, c.id, claim, false);
  return status === "delivered";
}

async function settle($: EngineInterface, relay: Relay, j: Joined, id: string, claim: string, wasShown: boolean) {
  if (wasShown) return shownAt($, relay, j, id);
  // The prompt was refused: nothing started, so another terminal may take it.
  await v1($, j, j.key, { op: "release", name: "session", claim }).catch(() => undefined);
  relay.held.delete(id);
  await $.store.delete(claimKey(id)).catch(() => undefined);
}

/** The turn that shows it has started: a notice or reply ends there, a question waits for its answer. */
export async function shownAt($: EngineInterface, relay: Relay, j: Joined | undefined, id: string) {
  const held = relay.held.get(id);
  if (!held || !j) return;
  held.shown = true;
  const r = await v1($, j, j.key, { op: "shown", name: "session", claim: held.claim }).catch(() => undefined);
  if (r && held.kind !== "question") relay.held.delete(id);
}

export async function poll($: EngineInterface, here: Here, lock: ReadLock, relay: Relay, joins: Joins): Promise<number> {
  if (!here.since || !here.shared) return POLL_MS;
  const j = await joined($);
  if (!j) await rest($, here);
  if (!j || !here.id) return POLL_MS;
  await current($, relay, j);
  const body = { op: "receive", name: nameOf(here), instance: relay.terminal, group: await groupOf(here.project), abilities: [],
    // A message this terminal did not take yet is decided again soon, not after a full hold; nor is its first, which brings its group.
    holdMs: relay.waits || relay.knocking || relay.address === undefined ? 0 : HOLD_MS, claims: [...relay.held.values()].map(h => h.claim), "x-project": here.projectName,
    ...here.alive.typed && { "x-typed": here.alive.typed } };
  const r: Answer | undefined = await Promise.race([ask($, j, body, relay, () => here.shared), woken(relay)]).catch(async (error: unknown) => {
    // Busy was the last answer of a relay that now does not answer: a question says it is not at the relay.
    relay.busy = undefined;
    if (failure(error) === "other" && j.file && !lock.locked) await joins.byFile();
    // A failure on the old relay must not delay asking its replacement.
    const now = await joined($);
    if (now && (now.base !== j.base || now.pin !== j.pin)) return undefined;
    throw error;
  });
  if (!r) return 0;
  if (reasonOf(r) === "denied") return joins.denied(j, said(r));
  // Too many receivers of this machine: said by /shipgang, as nothing reaches this terminal until one closes.
  relay.busy = reasonOf(r) === "busy" ? said(r) ?? "it has too many receivers of this machine." : undefined;
  // A question waiting for an address ends on a fresh busy too: one asked just after a place came free is sent.
  if (relay.busy) { relay.atRelay?.resolve(); relay.atRelay = undefined; }
  if (r.error) throw new Error(said(r));
  relay.removed = false;
  relay.address = typeof r.address === "string" ? r.address : undefined;
  here.alive.mark = relay.address?.slice(0, MARK);
  relay.group = typeof r.groupAddress === "string" ? r.groupAddress : undefined;
  if (relay.address !== undefined) { relay.atRelay?.resolve(); relay.atRelay = undefined; }
  await routesNow($, relay, j);
  const over = new Set(Array.isArray(r.ended) ? r.ended : []);
  for (const [id, held] of relay.held) if (over.has(held.claim)) {
    relay.held.delete(id);
    await $.store.delete(claimKey(id)).catch(() => undefined);
  }
  let shown = true;
  for (const m of (Array.isArray(r.messages) ? r.messages : []) as Offer[]) if (!await offered($, here, lock, relay, j, m)) shown = false;
  relay.waits = !shown;
  return shown ? 0 : RETRY_MS;
}

async function routesNow($: EngineInterface, relay: Relay, j: Joined) {
  const now = await $.clock.now();
  if (relay.routesAt !== undefined && now - relay.routesAt < ROUTES_MS) return;
  relay.routesAt = now;
  const r = await v1($, j, j.key, { op: "x-routes", name: "session" }).catch(() => undefined);
  await learnRoutes($, j.pin, r?.routes).catch(() => undefined);
}

export async function relayList($: EngineInterface, here: Here, relay: Relay): Promise<ContactPerson[] | string> {
  const j = await joined($);
  if (!j) return (await trouble($))?.say ?? [];
  let r: Answer;
  try { r = await v1($, j, j.key, { op: "list", name: nameOf(here) }); } catch (error) { return unreached(failure(error), j); }
  if (reasonOf(r) === "denied") return "the relay at " + at(j.base) + " does not know this machine.";
  if (r.error || !Array.isArray(r.contacts)) return "the relay at " + at(j.base) + " refused the list (" + (said(r) ?? "no contacts") + ").";
  const people = (r.contacts as { address: string; name: string; scope: string; note?: string }[])
    .map(c => ({ id: PREFIX + c.scope + ":" + c.address, name: c.name, ...c.note !== undefined && { note: c.note } }));
  // Kept to say what a closed terminal was, and which of its project are open instead.
  for (const p of people) relay.listed.set(p.id, p);
  return people;
}

const placeOf = (note: string | undefined) => note?.replace(/ · typed .*$/, "");
async function closed($: EngineInterface, here: Here, relay: Relay, to: string) {
  const was = relay.listed.get(to);
  const now = was ? await relayList($, here, relay) : [];
  const same = typeof now === "string" ? [] : now.filter(p => p.id.startsWith(PREFIX + "one:") && placeOf(p.note) === placeOf(was?.note));
  return (was ? "Terminal " + was.name + " is closed or not shared" : "No terminal at that address is open and shared") + ". Nothing was sent."
    + (same.length ? " Open terminals " + placeOf(was?.note) + ": " + same.map(p => p.id + " (" + p.name + ")").join(", ") + "." : " List the contacts again.");
}

const NOT_CONFIRMED: ContactSent = { status: "unknown", say: "The relay did not confirm it." };

/** A reply is the answer to a question this machine claimed. */
async function answer($: EngineInterface, here: Here, relay: Relay, j: Joined, m: ContactOut & { kind: "reply" }): Promise<ContactSent> {
  const held = await read<Claimed>($, claimKey(m.replyTo));
  if (!held) return { status: "denied", say: "No question with that id came to this machine." };
  let r: Answer;
  try { r = await v1($, j, j.key, { op: "finish", name: nameOf(here), claim: held.claim, outcome: "answered", text: m.text }); } catch { return NOT_CONFIRMED; }
  if (reasonOf(r) === "unavailable") return { status: "denied", say: "The question was cancelled or ran out of time, so the answer was not sent." };
  if (r.error) return { status: "denied", say: said(r) ?? "The relay refused it." };
  relay.held.delete(m.replyTo);
  await $.store.delete(claimKey(m.replyTo)).catch(() => undefined);
  return r.state === "answered" ? { status: "sent" } : { status: "denied", say: "The question had ended (" + String(r.reason ?? r.state) + "), so the answer was not sent." };
}

export async function relaySend($: EngineInterface, here: Here, relay: Relay, m: ContactOut): Promise<ContactSent> {
  const j = await joined($);
  if (!j) return { status: "signin", say: (await trouble($))?.say ?? "This machine has not joined a relay: " + JOIN_HOW };
  await current($, relay, j);
  if (m.kind === "reply") return answer($, here, relay, j, m);
  const to = ADDRESS.exec(m.to);
  if (!to) return { status: "denied", say: "Not a relay address: " + m.to + ". List the contacts for one." };
  // Asked with no group to come back to, the answer would be lost.
  if (m.kind === "question" && !await atRelay($, relay, FIRST_MS)) {
    if (relay.busy) return { status: "denied", say: "Nothing was sent: this terminal gets no messages, so no answer could come back. The relay is busy: " + relay.busy };
    return { status: "offline", say: "This terminal is not at the relay yet, so no answer could come back. Nothing was sent; send it again in a moment." };
  }
  const now = await $.clock.now();
  const kept = await read<Asked>($, askKey(m.id));
  const asked = kept ?? { receipt: base64url(crypto.getRandomValues(new Uint8Array(RECEIPT_BYTES))), at: now };
  // Kept before it is sent: the answer and a cancel need it even when no response comes.
  if (!kept && !await $.store.set(askKey(m.id), asked).then(() => true, () => false)) {
    return { status: "denied", say: "Not sent: its record could not be saved on this machine; the store may be full." };
  }
  let r: Answer;
  try {
    r = await v1($, j, j.key, { op: "send", name: nameOf(here), id: m.id, receipt: asked.receipt, age: now - asked.at, to: to[2], kind: m.kind, text: m.text,
      thread: m.thread, waitMs: WAIT_MS, ...m.kind === "question" && { inbox: relay.group ?? relay.address } });
  } catch (error) {
    const why = failure(error);
    if (why !== "down") return { status: "denied", say: denied(why, j.base) };
    return unsent(error) ? { status: "offline", say: "No relay answers at " + at(j.base) + ". Nothing was sent." } : NOT_CONFIRMED;
  }
  const reason = reasonOf(r);
  if (!reason) return { status: "sent" };
  if (reason === "denied") return { status: "signin", say: "The relay no longer knows this machine: " + JOIN_HOW };
  if (reason === "unavailable") return { status: "denied", say: await closed($, here, relay, m.to) };
  if (reason === "busy") return { status: "denied", say: "The relay is busy: " + (said(r) ?? "it keeps too much from this terminal.") };
  return { status: "denied", say: said(r) ?? "The relay refused it." };
}

const ENDED: Record<string, string> = {
  declined: "The terminal declined it.", unanswered: "Its turn ended without an answer.", busy: "The terminal had other work.",
  cancelled: "It was cancelled.", timeout: "Nobody took it in time.", gone: "Its terminal closed before it was answered.",
};

export async function relayStatus($: EngineInterface, id: string): Promise<ContactState | undefined> {
  const [j, asked] = await Promise.all([joined($), read<Asked>($, askKey(id))]);
  if (!j || !asked) return undefined;
  const r = await v1($, j, j.key, { op: "status", name: "session", id, receipt: asked.receipt });
  if (r.error) return undefined;
  if (r.state === "answered") return { state: "answered" };
  if (r.state === "ended" && r.reason === "gone" && r.shown === "no") return { state: "ended", say: "Its terminal closed before it was shown." };
  // A terminal that stops being shared closes its receiver too, so the sender cannot tell that from a closed one.
  if (r.state === "ended" && r.reason === "gone" && r.shown === "yes") return { state: "ended", say: "Its terminal showed it, then closed or stopped being shared before answering." };
  if (r.state === "ended") return r.reason === "delivered" ? { state: "shown" } : { state: "ended", say: ENDED[String(r.reason)] ?? "It ended." };
  if (r.state === "open") return { state: r.shown === "no" ? "queued" : "shown" };
  return undefined;
}
