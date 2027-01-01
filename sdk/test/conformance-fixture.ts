import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { items, record, string } from "./conformance-assert.ts";

type Caller = { from: string; name: string };
type Fields = Record<string, unknown>;
export interface Fixture {
  request(caller: Caller, request: Fields): Promise<object>;
  wire?(caller: Caller, body: string): Promise<object>;
  advance?(ms: number): Promise<void> | void;
  restart?(): Promise<void>;
  reset?(): Promise<void>;
}

export const app = { from: "app", name: "Build bot" };
export const worker = { from: "worker", name: "Reviewer" };
export const ticket = () => ({ id: randomUUID(), receipt: randomBytes(24).toString("base64url") });

// Every snapshot and message carries leftMs beside its deadline. It is kept out of deepEqual, which a real clock would fail by a
// millisecond, and stays readable for the checks that read it.
function timedOne(m: Record<string, unknown>) {
  if (!("deadline" in m)) return m;
  const { leftMs, ...rest } = m;
  assert.ok(Number.isSafeInteger(leftMs) && Number(leftMs) >= 0, "leftMs beside deadline: " + String(leftMs));
  return Object.defineProperty(rest, "leftMs", { value: leftMs, enumerable: false });
}
const timed = (value: Record<string, unknown>): Record<string, unknown> =>
  Array.isArray(value.messages) ? { ...value, messages: value.messages.map(m => timedOne(record(m))) } : timedOne(value);

export async function scenario(f: Fixture) {
  const call = async (who: Caller, op: string, fields: Fields = {}) => timed(record(await f.request(who, { v: 1, op, ...fields })));
  const receiver = (op: string, fields: Fields) => call(worker, op, fields);
  const a = randomUUID(), b = randomUUID();
  const receive = (instance = a, fields: Fields = {}) => receiver("receive", {
    name: worker.name, instance, group: "review", abilities: [], holdMs: 0, ...fields,
  });
  const registration = await receive();
  const one = string(registration.address), group = string(registration.groupAddress);
  const list = async () => items((await call(app, "list")).contacts);
  assert.deepEqual((await list()).map(c => [c.scope, c.address]).toSorted(), [["group", group], ["one", one]]);
  const key = ticket();
  const question = { ...key, to: group, kind: "question", text: "Ready?" };
  const send = (fields: Fields = {}) => call(app, "send", { ...question, ...fields });
  const status = (fields: Fields = {}) => call(app, "status", { ...key, ...fields });
  const cancel = (fields: Fields = {}) => call(app, "cancel", { ...key, ...fields });
  const messages = async (instance = a, fields?: Fields) => items((await receive(instance, fields)).messages);
  async function offer(instance = a) {
    const mail = await messages(instance);
    assert.equal(mail.length, 1);
    return string(mail[0]!.offer);
  }
  const claim = async (token: string) => receiver("claim", { offer: token });
  const take = async () => string((await claim(await offer())).claim);
  const finish = (token: string, text = "Yes") => receiver("finish", { claim: token, outcome: "answered", text });
  const hello = await call(app, "hello"), limits = record(hello.limits);
  return { f, call, receiver, a, b, receive, one, group, key, list, send, status, cancel, messages, offer, claim, take, finish, hello, limits };
}
