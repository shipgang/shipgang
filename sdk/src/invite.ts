// The invite: one word after "/shipgang join" that holds every address of the relay, so a person copies one line and the
// joiner finds whichever address its network reaches. plugin/contacts/hooks/invite.ts reads the same word, and
// test/contacts-invite.spec.mjs pastes words made here into it.
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify } from "node:crypto";
import { isRecord, ShipGangError } from "./protocol.ts";

export const INVITE_PREFIX = "sg1.";
/** host: the name of the machine that hosts, for the words a joiner reads when none of its addresses answers. */
export interface Invite { host: string; addresses: string[]; port: number; code: string; pin: string }

const ADDRESSES_MAX = 8;
const WORD_MAX = 1024;
const MAX_PORT = 65_535;
const HOST = /^[a-z0-9-]{1,32}$/;
const IP = /^(?:(?:\d{1,3}\.){3}\d{1,3}|[\da-f:.]{2,45})$/i;
const CODE = /^[2-9A-Z]{5}-?[2-9A-Z]{5}$|^[2-9A-Z]{20}$/;
const PIN = /^[A-Za-z\d+/]{43}=$/;
const CODE_DIGITS = 6;
const CODE_OF = 1_000_000;
const CODE_HEX = 12;

const invalid = () => new ShipGangError("invalid", "not a whole invite: copy the line again on the machine that hosts");

export function inviteWord(i: Invite): string {
  return INVITE_PREFIX + Buffer.from(JSON.stringify({ v: 1, h: i.host, a: i.addresses, p: i.port, c: i.code, k: i.pin })).toString("base64url");
}

function addressesIn(a: unknown) {
  const out = Array.isArray(a) ? a.filter((x): x is string => typeof x === "string" && IP.test(x)) : [];
  return Array.isArray(a) && out.length && out.length === a.length && out.length <= ADDRESSES_MAX ? out : undefined;
}

/** Throws ShipGangError "version" for an invite of a newer ShipGang, "invalid" for anything else that is not one. */
export function parseInvite(word: string): Invite {
  if (!word.startsWith(INVITE_PREFIX) || word.length > WORD_MAX) throw invalid();
  let d: unknown;
  try { d = JSON.parse(Buffer.from(word.slice(INVITE_PREFIX.length), "base64url").toString("utf8")); } catch { throw invalid(); }
  if (!isRecord(d)) throw invalid();
  const { v, h, a, p, c, k } = d;
  if (v !== 1) throw new ShipGangError("version", "this invite is from a newer ShipGang: update ShipGang on this machine, then paste it again", [1]);
  const addresses = addressesIn(a);
  if (typeof h !== "string" || !HOST.test(h) || !addresses || typeof p !== "number" || !Number.isInteger(p) || p < 1 || p > MAX_PORT
    || typeof c !== "string" || !CODE.test(c) || typeof k !== "string" || !PIN.test(k)) throw invalid();
  return { host: h, addresses, port: p, code: c, pin: k };
}

// A machine nearby is its Ed25519 key: nearby.key holds the 32-byte seed, a packet and its Accept carry the public key.
// DER wrappers of RFC 8410, so node:crypto takes the raw bytes.
const SEED_DER = "302e020100300506032b657004220420";
const PUBLIC_DER = "302a300506032b6570032100";
const SEED = /^[\da-f]{64}$/;
// Each signature starts with what it is for, so none means anything in another place.
const ANNOUNCE = "shipgang-near-announce-1 ";
const ANSWER = "shipgang-near-1 ";
const seedKey = (seed: string) => createPrivateKey({ key: Buffer.from(SEED_DER + seed, "hex"), format: "der", type: "pkcs8" });
export const publicOf = (seed: string) => createPublicKey(seedKey(seed)).export({ type: "spki", format: "der" }).subarray(-32).toString("hex");
function signedBy(key: string, text: string, sig: Buffer) {
  try { return verify(null, Buffer.from(text), createPublicKey({ key: Buffer.from(PUBLIC_DER + key, "hex"), format: "der", type: "spki" }), sig); } catch { return false; }
}
/** An announcement: its signature, then its JSON. */
export const announcement = (seed: string, json: string) => Buffer.concat([sign(null, Buffer.from(ANNOUNCE + json), seedKey(seed)), Buffer.from(json)]);
export const announced = (key: string, json: string, sig: Buffer) => signedBy(key, ANNOUNCE + json, sig);
/** join: this machine asks a relay with this pin in with the membership key of that hash (about); refuse: it says no to the
 * invitation of the machine with that public key (about), at that relay; unrefuse: it takes that no back. */
export function answerText(what: unknown, pin: unknown, about?: unknown) {
  if (typeof pin !== "string" || !/^[A-Za-z\d+/]{43}=$/.test(pin) || typeof about !== "string" || !SEED.test(about)) return undefined;
  return what === "join" || what === "refuse" || what === "unrefuse" ? ANSWER + what + " " + pin + " " + about : undefined;
}
export const answerSign = (seed: string, text: string) => sign(null, Buffer.from(text), seedKey(seed)).toString("base64");
/** The public key that signed this answer, when its signature holds. */
export function answeredBy(near: unknown, text: string | undefined) {
  const { key, sig } = (near ?? {}) as { key?: unknown; sig?: unknown };
  return text && typeof key === "string" && SEED.test(key) && typeof sig === "string" && signedBy(key, text, Buffer.from(sig, "base64")) ? key : undefined;
}

// The short code, as ZRTP's and Bluetooth's numeric comparison: the inviter commits to Na before it sees Nb.
const COMMIT = "shipgang-near-1 commit";
const NONCE_BYTES = 32;
const hex = (...parts: string[]) => createHash("sha256").update(parts.join(" ")).digest("hex");
/** Na: new for each press and each invited machine. */
export const newNonce = () => randomBytes(NONCE_BYTES).toString("hex");
/** c, which the inviter sends first. */
export const commitOf = (inviter: string, pin: string, invited: string, na: string) => hex(COMMIT, inviter, pin, invited, na);
/** The six digits both screens show, over the fields of c and Nb. */
export function shortCodeOf(inviter: string, pin: string, invited: string, na: string, nb: string) {
  const n = Number.parseInt(hex(COMMIT, inviter, pin, invited, na, nb).slice(0, CODE_HEX), 16) % CODE_OF;
  return String(n).padStart(CODE_DIGITS, "0").replace(/^(\d{3})/, "$1 ");
}
