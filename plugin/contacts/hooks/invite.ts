import type { EngineInterface } from "claude-code";
import { failure, HELLO, NO_CURL, UNPINNED, v1 } from "./relay-net";
import { baseOf, PROBE_MS } from "./relay-where";

// The invite word, as sdk/src/invite.ts makes it; test/contacts-invite.spec.mjs pastes words made there into this one.
export const INVITE_PREFIX = "sg1.";
export type Invite = { host: string; addresses: string[]; port: number; code: string; pin: string };

const ADDRESSES_MAX = 8;
const WORD_MAX = 1024;
const HOST = /^[a-z0-9-]{1,32}$/;
const IP = /^(?:(?:\d{1,3}\.){3}\d{1,3}|[\da-f:.]{2,45})$/i;
const CODE = /^[2-9A-Z]{5}-?[2-9A-Z]{5}$|^[2-9A-Z]{20}$/;
const PIN = /^[A-Za-z\d+/]{43}=$/;
const WHOLE = "That is not a whole invite: copy the line again on the machine that hosts, and paste all of it.";
export const NEWER = "That invite is from a newer ShipGang: update ShipGang on this machine, then paste it again.";
const NOT_NEAR = (host: string) => "This machine is not on the same network as " + host
  + ". Put both on the same Wi-Fi, or turn on Tailscale on both, then paste the invite again.";

/** The invite, or the words that say why it is none. */
export function parseInvite(word: string): Invite | string {
  if (!word.startsWith(INVITE_PREFIX) || word.length > WORD_MAX) return WHOLE;
  let d: unknown;
  try {
    const b64 = word.slice(INVITE_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
    d = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0))));
  } catch { return WHOLE; }
  if (typeof d !== "object" || d === null) return WHOLE;
  const { v, h, a, p, c, k } = d as Record<string, unknown>;
  if (v !== 1) return NEWER;
  if (typeof h !== "string" || !HOST.test(h) || !Array.isArray(a) || !a.length || a.length > ADDRESSES_MAX
    || !a.every(x => typeof x === "string" && IP.test(x)) || !Number.isInteger(p) || (p as number) < 1 || (p as number) > 65_535
    || typeof c !== "string" || !CODE.test(c) || typeof k !== "string" || !PIN.test(k)) return WHOLE;
  return { host: h, addresses: a as string[], port: p as number, code: c, pin: k };
}

/** Every address side by side, each with the pin checked before anything is sent: the first that the relay answers at. */
export async function reach($: EngineInterface, i: Invite): Promise<{ address: string } | { say: string }> {
  const tries = i.addresses.map(async ip => {
    const address = (ip.includes(":") ? "[" + ip + "]" : ip) + ":" + i.port;
    const base = await baseOf($, address);
    if (!base) throw new Error("not private");
    await v1($, { base, pin: i.pin }, "", HELLO, PROBE_MS);
    return address;
  });
  try { return { address: await Promise.any(tries) }; } catch (error) {
    const whys = ((error as AggregateError).errors ?? []).map(failure);
    if (whys.includes("curl")) return { say: NO_CURL };
    if (whys.includes("unpinned")) return { say: UNPINNED };
    // Only another key answered: it could be anyone's machine at that address, and nothing went to it.
    if (whys.includes("other")) return { say: "Another machine answers where " + i.host + " should be, with a key that is not its relay's. Nothing was sent to it. " + NOT_NEAR(i.host) };
    return { say: NOT_NEAR(i.host) };
  }
}
