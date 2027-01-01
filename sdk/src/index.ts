// What an app imports: connect, then list, ask, notify and receive.
import { homedir } from "node:os";
import { openGang, type ConnectOptions, type Gang } from "./gang.ts";

export { NoAnswer, ShipGangError } from "./protocol.ts";
export type { Contact, EndReason, Kind, Mode, Reason, Scope, Shown, SnapshotRead, State } from "./protocol.ts";
export { Question, type Outcome, type SavedQuestion, type ShownValue } from "./question.ts";
export type { Handler, Incoming, NoticeHandler } from "./receive.ts";
export type { Target } from "./directory.ts";
export type { PairInfo } from "./routes.ts";
export type { AskOptions, ConnectOptions, Gang, ReceiveOptions } from "./gang.ts";

/** Opens this app's view: its contacts here and through the relay, what it asks, and what it receives. */
export const connect = (options: ConnectOptions): Promise<Gang> => openGang(options, options.home ?? homedir());
