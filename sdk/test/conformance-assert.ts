import assert from "node:assert/strict";

type Fields = Record<string, unknown>;

export function record(value: unknown): Fields {
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return value as Fields;
}
export function items(value: unknown) {
  assert.ok(Array.isArray(value));
  return value.map(record);
}
export function string(value: unknown) {
  assert.ok(typeof value === "string" && value.length > 0);
  return value;
}
export function error(reply: object, reason: string) {
  const detail = record(record(reply).error);
  assert.equal(detail.reason, reason);
  string(detail.message);
  for (const k of ["state", "text", "snapshot", "claim"]) assert.ok(!(k in reply));
  return detail;
}
export function snapshot(reply: Fields, state: string, shown: string, reason?: string) {
  assert.deepEqual([reply.state, reply.shown, reply.reason], [state, shown, reason]);
  assert.ok(Number.isInteger(reply.revision) && Number.isInteger(reply.deadline));
  if (state !== "answered") assert.ok(!("text" in reply));
}
