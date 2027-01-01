// Protocol v1 as code: wire types, limits and the checks a host makes on every request (PROTOCOL.md).
// No Node import, so a browser, Bun or Deno program can use this file as it is.
import * as v from "valibot";

export const VERSION = 1;
export const VERSIONS: readonly number[] = [VERSION];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const DEFAULT_WAIT_MS = 5 * MINUTE;
export const TEXT_AFTER_READ_MS = 5 * MINUTE;
export const MIN_KEEP_MS = HOUR;
export const LINE_BYTES = 65_536;
// The largest response a reader between machines must accept.
export const ANSWER_BYTES = 1_048_576;
export const HELLO_TIMEOUT_MS = 300;
export const PAIR_MS = 5 * MINUTE;
export const RELAY_HOLD_MS = 25_000;

export type Reason = "invalid" | "version" | "unsupported" | "denied" | "unavailable" | "conflict" | "taken" | "busy";

/** A mistake or a refusal, as against an outcome; programs branch on reason, message is for people. */
export class ShipGangError extends Error {
  readonly reason: Reason | (string & {});
  /** With reason "version": the versions the other side speaks. */
  // Declared only, so an error without it does not print "supported: undefined".
  declare readonly supported?: readonly number[];
  constructor(reason: Reason | (string & {}), message: string, supported?: readonly number[]) {
    super(message);
    this.name = "ShipGangError";
    this.reason = reason;
    if (supported) this.supported = supported;
  }
}

/** No answer came, as against an error the host gave. sent "no": nothing left this program; "unknown": it may have arrived. */
// why is set for the relay: "other" when another key answers at its address.
export class NoAnswer extends ShipGangError {
  readonly sent: "no" | "unknown";
  readonly why: "other" | "down" | "stopped" | undefined;
  constructor(sent: "no" | "unknown", why?: "other" | "down" | "stopped") {
    super("unavailable", why === "other" ? "another key answers at that address; nothing was sent"
      : why === "stopped" ? "no answer in time, or the caller stopped waiting" : why === "down" ? "the relay did not answer"
        : sent === "unknown" ? "the receiver did not answer: the outcome is unknown, so ask with status or send the same request again"
          : "the receiver is not there any more; nothing was sent");
    this.sent = sent;
    this.why = why;
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export interface ErrorBody { error: { reason: string; message: string; supported?: number[] } }

export function errorBody(e: ShipGangError): ErrorBody {
  return { error: { reason: e.reason, message: e.message, ...e.supported && { supported: [...e.supported] } } };
}

export type Access = "open" | "pair" | "member";
export type Scope = "one" | "group";
export type Kind = "question" | "notice";
export type Mode = "answer" | "work";
export type State = "open" | "answered" | "ended";
export type Shown = "no" | "yes" | "unknown";
export type EndReason = "delivered" | "declined" | "unanswered" | "busy" | "cancelled" | "timeout" | "gone";
export type FinishOutcome = "answered" | "declined" | "unanswered" | "busy";

export interface Limits { readonly text: number; readonly waitMs: number; readonly holdMs: number; readonly keepMs: number }
export const DEFAULT_LIMITS: Limits = { text: 8_000, waitMs: 7 * DAY, holdMs: RELAY_HOLD_MS, keepMs: DAY };

// receiver comes from a socket binding and pin from a relay.
// folder: on a local socket only, the absolute path the receiver works in; a relay never has one.
export interface Hello { versions: number[]; name: string; abilities: string[]; access: Access; limits: Limits; receiver?: string; pin?: string; folder?: string }
export interface Contact {
  /** Opaque; it lasts one session of the receiver. */
  address: string;
  /** Chosen by the other side: it proves nothing, and two contacts can have the same one. */
  name: string;
  /** "group": a question goes to one of its members. */
  scope: Scope;
  abilities: string[];
  note?: string;
  /** On this machine only: the receiver's id, which outlives its sessions when it keeps its pairings. */
  id?: string;
  /** On this machine only: false while the receiver asks this app to pair first. */
  paired?: boolean;
  /** On this machine only: the absolute path the receiver works in, when it says. */
  folder?: string;
}
// deadline is by the host's clock, for people. leftMs is what was left of it as the host wrote the response: a reader times from it
// on a clock of its own, since the machines' clocks may differ. An older host leaves it out.
interface SnapshotBase { id: string; revision: number; shown: Shown; deadline: number; leftMs?: number }
export type Snapshot = SnapshotBase & ({ state: "open" } | { state: "answered"; text?: string } | { state: "ended"; reason: EndReason });
// What a reader takes: a newer host may send states, reasons and shown values this version does not know.
export type SnapshotRead = Snapshot | (Omit<SnapshotBase, "shown"> & { state: string; shown: string; reason?: string; text?: string });

interface DeliveryBase {
  offer: string;
  id: string;
  to: string;
  from: string;
  name: string;
  text: string;
  thread?: string;
  mode: Mode;
  deadline: number;
  leftMs?: number;
  requires?: string[];
  [field: string]: unknown;
}
// A reply with state tells that the question ended without an answer; its text is then "".
export type Delivery = DeliveryBase & ({ kind: Kind } | { kind: "reply"; replyTo: string; state?: "ended"; reason?: EndReason; shown?: Shown });

// Checked requests: defaults filled in, so a host reads one shape whatever the sender left out.
type Checked<K extends keyof Shapes> = v.InferOutput<Shapes[K]>;
export type Send = Checked<"send"> & {
  // Fields that requires names and v1 does not: carried to the receiver as they came.
  extra: Record<string, unknown>;
};
export type Status = Checked<"status">;
export type Cancel = Checked<"cancel">;
export type Receive = Checked<"receive">;
export type Claim = Checked<"claim">;
export type ClaimHeld = Checked<"shown">;
export type Finish = Checked<"finish">;
export type Close = Checked<"close">;
export type Pair = Checked<"pair">;

export type Request = { requires: string[] } & (
  | { op: "hello" } | { op: "list" }
  | ({ op: "send" } & Send) | ({ op: "status" } & Status) | ({ op: "cancel" } & Cancel)
  | ({ op: "receive" } & Receive) | ({ op: "claim" } & Claim)
  | ({ op: "shown" } & ClaimHeld) | ({ op: "release" } & ClaimHeld)
  | ({ op: "finish" } & Finish) | ({ op: "close" } & Close) | ({ op: "pair" } & Pair)
);

// Names a host always understands in requires: the fields of v1.
export const FIELDS: ReadonlySet<string> = new Set([
  "v", "op", "requires", "id", "receipt", "age", "to", "kind", "text", "thread", "mode", "waitMs", "inbox",
  "after", "holdMs", "name", "instance", "group", "abilities", "claims", "offer", "claim", "outcome", "keyHash", "key",
]);

// Line breaks, direction overrides, zero-width and tag characters let a text look unlike what a model reads.
// Joiners and variation selectors stay: scripts and emoji need them. They are listed one by one, not as a sequence.
// oxlint-disable-next-line no-misleading-character-class -- each one is listed on purpose
const HIDDEN = /(?![\n\t])\p{Cc}|[\p{Zl}\p{Zp}\uFFF9-\uFFFB]|[\p{Default_Ignorable_Code_Point}--[\u200C\u200D\uFE00-\uFE0F\u{E0100}-\u{E01EF}]]/v;
const CONTROL = /\p{Cc}/u;
const RECEIPT = /^[\w-]{22,200}$/;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const HEX64 = /^[\da-f]{64}$/;
const ABILITY = /^[a-z\d][\w.-]{0,63}$/i;
const NAME_MAX = 100;
const OPAQUE_MAX = 300;
const FOLDER_MAX = 1_024;
const MIN_WAIT_MS = 1_000;
const LIST_MAX = 64;
const CLAIMS_MAX = 1_000;

type Obj = Record<string, unknown>;

const fault = (field: string, rule: string) => new ShipGangError("invalid", field + " " + rule);

const ONE_LINE = /^[^\n\t]*$/;
const plain = (limit: number) => v.pipe(v.string("must be text"), v.maxLength(limit, "is longer than " + limit),
  v.check(s => s.isWellFormed(), "has a broken character"), v.check(s => !HIDDEN.test(s), "has a control or invisible character"));
const NAME = v.pipe(plain(NAME_MAX), v.check(s => s.trim() !== "" && ONE_LINE.test(s), "must be one line that is not empty"));
// Listed as name@machine: one more @ would let lead@laptop@evil pass for another machine's lead.
const LISTED = v.pipe(NAME, v.check(s => !s.includes("@"), "must not contain @: other machines see it as name@machine"));
const matching = (pattern: RegExp, rule: string) => v.pipe(v.string(rule), v.regex(pattern, rule));
const WHOLE = "must be a whole number of 0 or more";
const COUNT = v.pipe(v.number(WHOLE), v.safeInteger(WHOLE), v.minValue(0, WHOLE));
const isOpaque = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= OPAQUE_MAX && value.isWellFormed() && !CONTROL.test(value);
const TOKEN = v.custom<string>(isOpaque, "must be 1 to " + OPAQUE_MAX + " characters without control characters");
const ID = v.pipe(matching(UUID, "must be a UUID"), v.toLowerCase());
const RECEIPT_RULE = matching(RECEIPT, "must be 22 to 200 letters, digits, - or _");
const KEY_HASH = matching(HEX64, "must be 64 lowercase hex digits");
const hold = (limit: number) => v.pipe(v.optional(COUNT, limit), v.transform(n => Math.min(n, limit)));
const oneOf = <const T extends readonly string[]>(allowed: T) => v.picklist(allowed, "must be one of " + allowed.join(", "));
// A list past its limit is refused before any entry is read; repeated entries count once.
function list(allowed: (value: unknown) => boolean, max: number) {
  const rule = "must be a list of at most " + max;
  return v.pipe(v.array(v.unknown(), rule), v.maxLength(max, rule), v.array(v.custom<string>(allowed, "has an entry that is not allowed")),
    v.transform(items => [...new Set(items)]));
}
const ABILITIES = list(value => typeof value === "string" && ABILITY.test(value), LIST_MAX);
// As long as a path may be on macOS; one line, as a name is, since apps show it.
const FOLDER = v.pipe(plain(FOLDER_MAX), v.startsWith("/"), v.regex(ONE_LINE));
export const isFolder = (value: unknown): value is string => v.is(FOLDER, value);

// A relay lists a name with "@machine" and a mark for two of one name, so a listed name may be longer than one it takes.
const LISTED_NAME = v.pipe(plain(2 * NAME_MAX), v.check(s => s.trim() !== "" && ONE_LINE.test(s)));
const CONTACT = v.object({
  address: TOKEN, name: LISTED_NAME, scope: oneOf(["one", "group"]), abilities: ABILITIES, note: v.exactOptional(v.pipe(plain(OPAQUE_MAX), v.regex(ONE_LINE))),
});
export const isContact = (value: unknown): value is Contact => v.is(CONTACT, value);

const UNSHOWN = new RegExp(HIDDEN.source + "|[\\n\\t]", "gv");
/** Words of another program as one line a terminal shows as written: what could move the cursor or hide becomes a space. */
export function oneLine(text: string, max = OPAQUE_MAX): string {
  const line = text.toWellFormed().replace(UNSHOWN, " ");
  return line.length > max ? line.slice(0, max - 1).toWellFormed() + "…" : line;
}

// valibot words a missing field with the object's message; the field's own rule tells the sender what to put there.
const shape = <E extends v.ObjectEntries>(entries: E) => v.object(entries, issue => {
  const entry = entries[String(issue.path?.[0]?.key)];
  return entry && "message" in entry && typeof entry.message === "string" ? entry.message : "is required";
});
const REQUIRES = shape({ requires: v.optional(ABILITIES, []) });
const SOCKET = shape({ name: LISTED, key: v.exactOptional(KEY_HASH) });

function shapes(limits: Limits) {
  const text = plain(limits.text);
  const waits = "must be " + MIN_WAIT_MS + " to " + limits.waitMs;
  return {
    send: shape({
      waitMs: v.optional(v.pipe(COUNT, v.minValue(MIN_WAIT_MS, waits), v.maxValue(limits.waitMs, waits)), DEFAULT_WAIT_MS), text,
      id: ID, receipt: RECEIPT_RULE, age: v.optional(COUNT, 0), to: TOKEN, kind: oneOf(["question", "notice"]),
      thread: v.exactOptional(NAME), mode: v.optional(oneOf(["answer", "work"]), "answer"), inbox: v.exactOptional(TOKEN),
    }),
    status: shape({ id: ID, receipt: RECEIPT_RULE, after: v.exactOptional(COUNT), holdMs: hold(limits.holdMs) }),
    cancel: shape({ id: ID, receipt: RECEIPT_RULE, age: v.optional(COUNT, 0) }),
    receive: shape({
      name: LISTED, instance: TOKEN, group: v.exactOptional(LISTED), abilities: ABILITIES, holdMs: hold(limits.holdMs),
      claims: v.optional(list(isOpaque, CLAIMS_MAX), []),
    }),
    claim: shape({ offer: TOKEN }),
    shown: shape({ claim: TOKEN }),
    finish: shape({ outcome: oneOf(["answered", "declined", "unanswered", "busy"]), text: v.exactOptional(text), claim: TOKEN }),
    close: shape({ instance: TOKEN }),
    pair: shape({ keyHash: KEY_HASH }),
  };
}
type Shapes = ReturnType<typeof shapes>;
const shaped = new WeakMap<Limits, Shapes>();

// The first rule broken, as "field rule".
function checked<S extends v.GenericSchema>(schema: S, value: unknown): v.InferOutput<S> {
  const result = v.safeParse(schema, value, { abortEarly: true });
  if (result.success) return result.output;
  const issue = result.issues[0];
  throw fault(String(issue.path?.[0]?.key), issue.message);
}

function send(o: Obj, s: Shapes, limits: Limits, requires: string[]): Request {
  const body = checked(s.send, o);
  const extra: Record<string, unknown> = {};
  for (const field of requires) if (!FIELDS.has(field) && o[field] !== undefined) extra[field] = o[field];
  // The host keeps and offers them with the text, so they share its limit: else one send could carry 60 KB unseen.
  const carried = Object.keys(extra).length === 0 ? 0 : JSON.stringify(extra).length;
  if (body.text.length + carried > limits.text) throw fault("requires", "its fields and text together, as JSON, must be at most " + limits.text + " long");
  return { op: "send", requires, ...body, extra };
}

const among = <T extends string>(allowed: readonly T[], value: unknown): value is T => allowed.some(a => a === value);
const OPS = ["hello", "list", "send", "status", "cancel", "receive", "claim", "shown", "release", "finish", "close", "pair"] as const;
type Op = (typeof OPS)[number];

// An undefined value is an absent field, as JSON has it, also for a program that calls a host in its own process.
const defined = (o: Obj): Obj => Object.fromEntries(Object.entries(o).filter(([, field]) => field !== undefined));

function fields(op: Op, o: Obj, limits: Limits, requires: string[]): Request {
  let s = shaped.get(limits);
  if (!s) shaped.set(limits, s = shapes(limits));
  switch (op) {
    case "send": return send(o, s, limits, requires);
    case "status": return { op, requires, ...checked(s.status, o) };
    case "cancel": return { op, requires, ...checked(s.cancel, o) };
    case "receive": return { op, requires, ...checked(s.receive, o) };
    case "claim": return { op, requires, ...checked(s.claim, o) };
    case "shown": case "release": return { op, requires, ...checked(s.shown, o) };
    case "finish":
      // Only an answer must have its text.
      if (o.outcome === "answered" && o.text === undefined) throw fault("text", "must be text");
      return { op, requires, ...checked(s.finish, o) };
    case "close": return { op, requires, ...checked(s.close, o) };
    case "pair": return { op, requires, ...checked(s.pair, o) };
    case "hello": case "list": default: return { op, requires };
  }
}

// Checks a parsed request line or body and throws ShipGangError. The version comes first, so a newer sender
// learns what is spoken. understood is what the host knows besides the v1 fields: its abilities and own operations.
// A name in a send's requires that the host does not know may still be one the receiver states, so the host checks it there.
export function checkRequest(raw: unknown, limits: Limits, understood: ReadonlySet<string> = new Set()): Request {
  if (!isRecord(raw)) throw new ShipGangError("invalid", "a request is one JSON object");
  const value = defined(raw);
  if (value.v === undefined) throw fault("v", "is required");
  if (value.v !== VERSION) throw new ShipGangError("version", "this host speaks version " + VERSIONS.join(", "), VERSIONS);
  const op = value.op;
  if (typeof op !== "string") throw fault("op", "must be text");
  if (!among(OPS, op)) throw new ShipGangError("unsupported", "unknown op " + op.slice(0, 40));
  const { requires } = checked(REQUIRES, value);
  const unknown = requires.filter(entry => !FIELDS.has(entry) && !understood.has(entry));
  if (op !== "send" && unknown.length > 0) throw new ShipGangError("unsupported", "this host lacks " + unknown.join(", "));
  return fields(op, value, limits, requires);
}

// Every request on a socket carries the app's name, and its key once paired.
export function socketFields(value: Obj): { name: string; key?: string } {
  return checked(SOCKET, defined(value));
}

const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

export async function sha256Hex(data: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

export const randomHex = (bytes: number) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
export const newKey = () => randomHex(32);

export async function keyHashOf(key: string): Promise<string> {
  if (!HEX64.test(key)) throw new ShipGangError("invalid", "a key is 64 lowercase hex digits");
  return sha256Hex(Uint8Array.from(key.match(/../g) ?? [], pair => Number.parseInt(pair, 16)));
}

// The code both sides show while pairing: the person compares them, so a program in between is seen.
export async function matchingCode(appName: string, keyHash: string): Promise<string> {
  const digits = (await sha256Hex(appName + "\0" + keyHash)).slice(0, 12).toUpperCase();
  return [digits.slice(0, 4), digits.slice(4, 8), digits.slice(8)].join("-");
}
