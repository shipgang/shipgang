import type { EngineInterface } from "claude-code";
import type { Here } from "./deliver";
import { homeOf, newKey, secret, useKey } from "./membership";
import { hostAdmin, hostHere } from "./relay-host";
import { knockRelay, type Done } from "./relay-join";
import { at, denied, failure, reasonOf, said, v1, type Relay } from "./relay-net";
import { baseOf } from "./relay-where";

/** A machine heard nearby: its relay, as this machine's own announcer heard it. */
export type Near = { address: string; port: number; pin: string };
type Said = { ok: boolean; say: string };

const NO_KEY = "This machine has not announced itself yet. Wait a moment, then press it again.";
// Beside relay.json, as the relay blocks there too; relay: where to take the no back, for a refused invitation.
const BLOCKED = "/.shipgang-machines/blocked.json";
const BLOCKED_MAX = 64;
type Block = { key: string; machine: string; at: number; relay?: Near };

async function blockedList($: EngineInterface, home: string): Promise<Block[]> {
  try {
    const list = JSON.parse(await $.fs.read(home + BLOCKED)) as unknown;
    return Array.isArray(list) ? list.filter((b): b is Block => typeof (b as Block)?.key === "string") : [];
  } catch { return []; }
}

/** The answer signed by this machine's nearby key, which the server that finds machines keeps in v1 and never shows. */
async function signed($: EngineInterface, v1dir: string | undefined, pin: string, what: "join" | "refuse" | "unrefuse", about: string) {
  const a = v1dir ? await secret($, { op: "near", dir: v1dir, pin, what, member: about }).catch(() => undefined) : undefined;
  try { return a?.text ? JSON.parse(a.text) as { key: string; sig: string } : undefined; } catch { return undefined; }
}
async function ownKey($: EngineInterface, v1dir: string | undefined) {
  const a = v1dir ? await secret($, { op: "near", dir: v1dir, pin: "", what: "key" }).catch(() => undefined) : undefined;
  try { return a?.text ? (JSON.parse(a.text) as { key?: string }).key : undefined; } catch { return undefined; }
}
const sha = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), b => b.toString(16).padStart(2, "0")).join("");

/** A fresh membership key, signed for this relay's pin alone: a false card that collects the answer cannot use it elsewhere.
 * Asked as a found relay is asked, so the host's "ask me" still holds; uninvited, the signature lets its person refuse this key. */
export async function acceptNear($: EngineInterface, here: Here, relay: Relay, r: Near & { machine?: string }, v1dir: string | undefined): Promise<Done> {
  const key = newKey();
  const near = await signed($, v1dir, r.pin, "join", await sha(key));
  if (!near) return { ok: false, say: NO_KEY };
  const address = r.address + ":" + r.port;
  const base = await baseOf($, address);
  if (!base) return { ok: false, say: "Not an address on this network: " + address + "." };
  try { await useKey($, base, r.pin, key); } catch (error) { return { ok: false, say: (error as Error).message }; }
  return knockRelay($, here, relay, address, r.pin, near, r.machine);
}

/** Only the invited machine can say no: its signature for this pin and the inviter's key, so neither a copy of its name nor a
 * false card in front of the real relay can end the real invitation.
 * Its key is blocked here first, so it invites no more until this machine's person unblocks it. */
export async function refuseNear($: EngineInterface, r: Near & { key: string; machine: string }, v1dir: string | undefined): Promise<Said> {
  const near = await signed($, v1dir, r.pin, "refuse", r.key);
  const home = await homeOf($);
  if (!near || !home) return { ok: false, say: NO_KEY };
  const list = (await blockedList($, home)).filter(b => b.key !== r.key);
  const relay = { address: r.address, port: r.port, pin: r.pin };
  try { await $.fs.write(home + BLOCKED, JSON.stringify([...list, { key: r.key, machine: r.machine, at: await $.clock.now(), relay }].slice(-BLOCKED_MAX))); } catch {
    return { ok: false, say: "Not refused: ~/.shipgang-machines could not be written." };
  }
  const base = await baseOf($, r.address + ":" + r.port);
  if (!base) return { ok: false, say: "Not an address on this network." };
  try {
    const a = await v1($, { base, pin: r.pin }, "", { v: 1, op: "refuse", near });
    return reasonOf(a) ? { ok: false, say: said(a) ?? "The other machine did not take it." } : { ok: true, say: "Refused. The other machine shows it." };
  } catch (error) {
    const why = failure(error);
    return { ok: false, say: why === "down" ? "The other machine does not answer at " + at(base) + "." : denied(why, base) };
  }
}

/** Its invitations and asks show here again; the relay it refused hears so when it answers, else its card clears in an hour. */
export async function unblockNear($: EngineInterface, key: string, v1dir: string | undefined): Promise<Said> {
  const home = await homeOf($);
  const list = home ? await blockedList($, home) : [];
  const b = list.find(x => x.key === key);
  if (!home || !b) return { ok: false, say: "That machine is not blocked here." };
  try { await $.fs.write(home + BLOCKED, JSON.stringify(list.filter(x => x !== b))); } catch {
    return { ok: false, say: "Still blocked: ~/.shipgang-machines could not be written." };
  }
  const r = b.relay;
  const near = r && await signed($, v1dir, r.pin, "unrefuse", b.key);
  const base = r && near && await baseOf($, r.address + ":" + r.port);
  if (r && near && base) await v1($, { base, pin: r.pin }, "", { v: 1, op: "unrefuse", near }).catch(() => undefined);
  return { ok: true, say: "Unblocked " + b.machine + "." };
}

/** Hosting starts by itself, as Invite on the card does; the relay then lets in what that public key signs alone. */
export async function inviteNear($: EngineInterface, here: Here, relay: Relay, key: string, machine: string, v1dir: string | undefined): Promise<Said> {
  const by = await ownKey($, v1dir);
  if (!by) return { ok: false, say: NO_KEY };
  const h = await hostHere($, here, relay);
  if (!h.ok) return h;
  const r = await hostAdmin($, "/admin/near-invite", { key, machine, by });
  return r?.status === 200 ? { ok: true, say: "Invited " + machine + ". Accept is pressed there." }
    : { ok: false, say: typeof r?.body.say === "string" ? r.body.say : "The relay did not open the invitation. Try again." };
}

export async function endNear($: EngineInterface, key: string): Promise<Said> {
  const r = await hostAdmin($, "/admin/near-end", { key });
  return r?.status === 200 ? { ok: true, say: "The invitation is taken back." } : { ok: false, say: "That invitation is not open now." };
}
