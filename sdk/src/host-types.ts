import type { Access, Contact, Delivery, EndReason, Hello, Kind, Limits, Mode, Shown, State } from "./protocol.ts";

export interface Caller {
  // Who the binding vouches for: a relay member, a paired key, the account on this machine.
  // The same party always gets the same value, since dedupe, offers and inboxes are keyed by it.
  readonly from: string;
  // What the party calls itself; shown to receivers, never trusted.
  readonly name: string;
}

export interface Clock {
  now(): number;
  timer(ms: number, fire: () => void): () => void;
}

// name: the claimer's, for the reply that tells an inbox the question ended; absent in records kept before it.
interface ClaimRecord { token: string; offer: string; instance: string; member: string; name?: string }

// Plain JSON, so a store can keep it as it is.
export interface MessageRecord {
  id: string;
  from: string;
  name: string;
  receipt: string;
  // Hash of the fields that decide "the same request"; absent when a cancel came first.
  fingerprint?: string;
  to: string;
  // Whose address to is: a withdrawn member's group can end even after its last receiver closed.
  member?: string;
  // An unclaimed group message has no single receiver that can fall silent.
  direct?: boolean;
  directInbox?: boolean;
  kind: Kind | "reply";
  // The question, kept only until it ends: the receiver has it by then.
  ask?: string;
  answer?: string;
  thread?: string;
  mode: Mode;
  requires: string[];
  extra: Record<string, unknown>;
  inbox?: string;
  // The name of the address it went to, for that reply when nobody claimed it.
  toName?: string;
  replyTo?: string;
  // On such a reply, how the question ended; an answer has none.
  outcome?: { reason: EndReason; shown: Shown };
  accepted: number;
  deadline: number;
  revision: number;
  state: State;
  shown: Shown;
  reason?: EndReason;
  claim?: ClaimRecord;
  ended?: number;
  read?: number;
}

export interface Saved { epoch: string; records: MessageRecord[] }
// One change is written in one atomic, durable step before the host answers.
export interface Change { epoch?: string; put: MessageRecord[]; drop: string[] }
export interface Store {
  load(): Promise<Saved | undefined>;
  save(change: Change): Promise<void>;
}

// A contact with who stands behind it, for a binding that names or filters what a caller sees.
export interface Listed extends Contact {
  member: string;
  receivers: { instance: string; group?: string }[];
}

export interface HostOptions {
  name: string;
  access: Access;
  // Of the host itself, such as inbox on a relay.
  abilities?: readonly string[];
  limits?: Partial<Limits>;
  clock?: Clock;
  // Without one, records live as long as the process, which is right for a receiver on its own socket.
  store?: Store;
  // A relay closes an instance that has not called receive for this long.
  closeSilentMs?: number;
  // What list answers; by default every contact as the receivers named themselves.
  present?: (caller: Caller, listed: Listed[]) => Contact[];
  // The absolute path the receiver works in, said in hello so apps can show one project's sessions. Only for a host on
  // this machine's socket: a relay's host never gets one.
  folder?: string;
}

// address is where this instance is reached, and what it gives as inbox.
export interface ReceiveResult { address: string; groupAddress?: string; messages: Delivery[]; ended: string[] }

export interface Host {
  readonly limits: Limits;
  hello(): Hello;
  // Notices and replies already belong to the recipient.
  withdraw(from: string): Promise<void>;
  // A result or an ErrorBody. Throws only for a fault of the host itself, which a binding reports as no answer.
  handle(caller: Caller, request: unknown, signal?: AbortSignal): Promise<object>;
  // Stops timers and answers every waiting call with what it has.
  stop(): void;
}
