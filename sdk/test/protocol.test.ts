import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkRequest, DEFAULT_LIMITS, keyHashOf, matchingCode, ShipGangError, socketFields } from "../src/protocol.ts";
import { parseJoinLine } from "../src/relay.ts";
import { fault, isContact } from "../src/routes.ts";

const send = { v: 1, op: "send", id: crypto.randomUUID(), receipt: "a".repeat(22), to: "étage 2", kind: "question", text: "Port?" };
const reason = (value: unknown, understood?: ReadonlySet<string>) => {
  try {
    checkRequest(value, DEFAULT_LIMITS, understood);
    return "ok";
  } catch (e) {
    assert.ok(e instanceof ShipGangError);
    return e.reason;
  }
};

test("absent takes the default, null is a wrong value, and a request without v is invalid", () => {
  const cases: [unknown, string][] = [
    [send, "ok"],
    [{ ...send, age: null }, "invalid"],
    [{ ...send, thread: null }, "invalid"],
    [{ ...send, v: undefined }, "invalid"],
    [{ ...send, waitMs: 999 }, "invalid"],
    [{ ...send, receipt: "a".repeat(201) }, "invalid"],
    [{ ...send, to: "x".repeat(301) }, "invalid"],
    [{ ...send, to: "a\u0007b" }, "invalid"],
    [{ v: 1, op: "receive", name: "t", instance: "i" }, "invalid"],
    [{ v: 1, op: "receive", name: "t", instance: "i", abilities: Array.from({ length: 65 }, (_, i) => "x-" + i) }, "invalid"],
    [{ v: 1, op: "finish", claim: "c", outcome: "busy", text: 17 }, "invalid"],
    [{ v: 1, op: "finish", claim: "c", outcome: "busy" }, "ok"],
    [{ v: 1, op: "finish", claim: "c", outcome: "answered" }, "invalid"],
    [{ v: 1, op: "x-board" }, "unsupported"],
  ];
  assert.deepEqual(cases.map(([value]) => reason(value)), cases.map(([, expected]) => expected));
});

test("a refusal names the field and what it must be, also when the field is missing", () => {
  const { text: _text, ...untexted } = send;
  const { id: _id, ...unnamed } = send;
  const receive = { v: 1, op: "receive", name: "api", instance: "i" };
  const cases: [unknown, string][] = [
    [untexted, "text must be text"],
    [unnamed, "id must be a UUID"],
    [receive, "abilities must be a list of at most 64"],
    [{ ...receive, abilities: ["ok", "not ok"] }, "abilities has an entry that is not allowed"],
    [{ ...send, requires: [1] }, "requires has an entry that is not allowed"],
    [{ v: 1, op: "finish", claim: "c", outcome: "answered" }, "text must be text"],
    [{ ...receive, abilities: [], name: "lead@laptop" }, "name must not contain @: other machines see it as name@machine"],
    [{ ...receive, abilities: [], group: "api@laptop" }, "group must not contain @: other machines see it as name@machine"],
  ];
  for (const [value, message] of cases) assert.throws(() => checkRequest(value, DEFAULT_LIMITS), { reason: "invalid", message }, message);
});

test("a program's name with @ is refused on a socket too, and a join line's fields after the third are left for later", () => {
  assert.throws(() => socketFields({ name: "lead@laptop@evil" }), { reason: "invalid" });
  const pin = "A".repeat(43) + "=";
  assert.deepEqual(parseJoinLine("10.0.0.2:47621 ABCDE-FGHJK " + pin + " x-later"), { host: "10.0.0.2", port: 47621, pin, code: "ABCDEFGHJK" });
  for (const host of ["192.168.1.5", "100.100.1.2", "[fd7a:115c:a1e0::1]", "[::ffff:10.0.0.1]", "[0:0:0:0:0:0:0:1]"]) assert.doesNotThrow(() => parseJoinLine(host + ":47621 ABCDE-FGHJK " + pin), host);
  for (const host of ["010.0.0.1", "999.9.9.9", "8.8.8.8", "[2001:db8::1]", "[::ffff:8.8.8.8]"]) assert.throws(() => parseJoinLine(host + ":47621 ABCDE-FGHJK " + pin), { reason: "invalid" }, host);
});

test("fields that requires carries count into the text limit", () => {
  // The carried fields count as their JSON: {"x-note":"short"} is 18 long.
  const near = "a".repeat(DEFAULT_LIMITS.text - 30);
  assert.equal(reason({ ...send, text: near, requires: ["x-note"], "x-note": "short" }), "ok");
  assert.equal(reason({ ...send, text: near, requires: ["x-note"], "x-note": "b".repeat(20) }), "invalid");
  assert.equal(reason({ ...send, text: "Port?", requires: ["x-blob"], "x-blob": { many: "c".repeat(55_000) } }), "invalid");
});

test("requires: a name nobody here understands is unsupported before anything runs; a send leaves it to the receiver", () => {
  assert.equal(reason({ v: 1, op: "list", requires: ["x-missing"] }), "unsupported");
  assert.equal(reason({ v: 1, op: "list", requires: ["x-board", "thread"] }, new Set(["x-board"])), "ok");
  assert.equal(reason({ ...send, requires: ["x-missing"] }), "ok");
});

test("text refuses what a reader cannot see, and keeps what scripts and emoji need", () => {
  for (const hidden of ["\u206A", "\u202E", "\u200B", "\u00AD", "\u3164", "\u{E0041}", "\u2028", "\r"])
    assert.equal(reason({ ...send, text: "a" + hidden + "b" }), "invalid", JSON.stringify(hidden));
  for (const seen of ["👨‍👩‍👧", "❤️", "क्‍ष", "line\n\ttab"]) assert.equal(reason({ ...send, text: seen }), "ok", seen);
});

test("the matching code is the first 12 hex digits of SHA-256 over name, a zero byte and keyHash", async () => {
  const key = "11".repeat(32);
  const keyHash = await keyHashOf(key);
  assert.equal(keyHash, createHash("sha256").update(Buffer.from(key, "hex")).digest("hex"));
  const digits = createHash("sha256").update("my app\0" + keyHash).digest("hex").slice(0, 12).toUpperCase();
  assert.equal(await matchingCode("my app", keyHash), digits.match(/.{4}/g)?.join("-"));
});

test("what a relay lists or says reaches a terminal only as one clean line", () => {
  const contact = { address: "a1", name: "api~ab12@desk", scope: "one", abilities: [], note: "on desk · api" };
  assert.equal(isContact(contact), true);
  for (const bad of [{ name: "x".repeat(200_000) }, { name: "two\nlines" }, { note: "\u001b[2Jwiped" }]) assert.equal(isContact({ ...contact, ...bad }), false, JSON.stringify(bad).slice(0, 40));
  const said = fault({ error: { reason: "denied", message: "\u001b[2J\nwiped" + "y".repeat(1_000) } }).message;
  assert.ok(!/\p{Cc}/u.test(said) && said.length <= 300, said.slice(0, 40));
});

test("a field whose value is undefined counts as absent", () => {
  const cases = [
    { ...send, thread: undefined, inbox: undefined },
    { v: 1, op: "status", id: send.id, receipt: send.receipt, after: undefined },
    { v: 1, op: "receive", name: "t", instance: "i", abilities: [], group: undefined },
    { v: 1, op: "finish", claim: "c", outcome: "declined", text: undefined },
  ];
  for (const request of cases) assert.doesNotThrow(() => checkRequest(request, DEFAULT_LIMITS), JSON.stringify(request).slice(0, 60));
  assert.deepEqual(socketFields({ name: "app", key: undefined }), { name: "app" });
});
