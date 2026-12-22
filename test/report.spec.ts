import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Sink } from "../src/acp/link.ts";

const home = mkdtempSync(join(tmpdir(), "sg-report-"));
process.env.SHIPGANG_HOME = home;
after(() => rmSync(home, { recursive: true, force: true }));
const { Session } = await import("../src/session.ts");
const { SpecialistReport } = await import("../src/report-acp.ts");
const { saveReport, REPORT_LIMIT } = await import("../src/report.ts");
const { Turn } = await import("../src/turns/turn.ts");
const { Transcript } = await import("../src/transcript.ts");
const dir = join(home, "reports");
const fingerprint = (text: string) => createHash("sha256").update(text).digest().join(".");

test("direct specialist reports keep Markdown beyond the pane preview and exclude prompts, thoughts and split secrets", async t => {
  const session = new Session("fake", { specialist: true, command: process.execPath,
    args: [join(import.meta.dirname, "fake-agent.mjs")], env: { FAKE_MODE: "excerpt", FAKE_ID: "../../agent-id" } }, home, "read-only");
  t.after(() => session.close());
  const id = randomUUID();
  session.report = new SpecialistReport(id, fingerprint("private prompt"));
  await session.start();
  await session.sendDirect("private prompt");
  assert.equal((await session.wait(3000))?.text, "");
  assert.equal(session.report.path, join(dir, id + ".md"));
  assert.equal(readFileSync(session.report.path, "utf8"), "prefix XAI_API_KEY=[redacted]\n" + "x".repeat(5000) + " suffix");
});

test("no escaping, overwrite, destination symlinks or permissive report directories", () => {
  const id = randomUUID();
  const path = saveReport(id, "original");
  assert.throws(() => saveReport("../outside", "escape"));
  assert.equal(existsSync(join(home, "outside.md")), false);
  assert.throws(() => saveReport(id, "replacement"));
  assert.equal(readFileSync(path, "utf8"), "original");
  const other = join(home, "outside");
  writeFileSync(other, "untouched");
  unlinkSync(path);
  symlinkSync(other, path);
  assert.throws(() => saveReport(id, "followed"));
  assert.equal(readFileSync(other, "utf8"), "untouched");
  chmodSync(dir, 0o755);
  try { assert.throws(() => saveReport(randomUUID(), "public")); }
  finally { chmodSync(dir, 0o700); }
});

function capture() {
  const instance = randomUUID();
  const report = new SpecialistReport(instance, fingerprint("review"));
  const transcript = Transcript.create(home, "fixture", "test", instance);
  const turn = () => new Turn({ origin: "user", transcript, onFinish: () => report.finish(session.turn, true) });
  const session = { id: "fixture", turn: turn() };
  report.claim(session.turn, "review");
  const sink: Sink = { request: async () => ({}), notify(_, p) {
    if (p.sessionId === session.id) session.turn.chunk(p.update.content.text);
  } };
  const wire = report.bind(sink, session, () => true);
  const chunk = (text: string, messageId: string, sessionId = session.id) => wire.notify("session/update", { sessionId,
    update: { sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } } });
  return { instance, report, turn, session, chunk };
}

test("failed, truncated and cancelled turns permanently disarm even when a follow-up repeats the reviewed brief", () => {
  for (const stop of ["error", "lost", "refusal", "max_tokens", "cancelled", "cancel-race"]) {
    const { report, session, chunk, turn, instance } = capture();
    chunk("partial", "a");
    if (stop === "cancel-race") session.turn.cancelledBy = "user";
    session.turn.finish(stop === "cancel-race" ? "end_turn" : stop);
    assert.equal(report.path, undefined);
    assert.equal(report.failed, true);
    session.turn = turn();
    report.claim(session.turn, "review");
    chunk("unrelated follow-up", "b");
    session.turn.finish("end_turn");
    assert.equal(report.failed, true);
    assert.equal(existsSync(join(dir, instance + ".md")), false);
  }
});

test("only the exact user turn's final message survives, without exposing Direct text to interim agent_wait drains", () => {
  const { instance, report, session, chunk } = capture();
  chunk("draft\n", "b");
  chunk("# Result\n", "c");
  assert.equal(session.turn.drain().text, "");
  chunk("foreign", "c", "other");
  chunk("body", "c");
  session.turn.finish("end_turn");
  assert.equal(session.turn.drain().text, "");
  assert.equal(report.failed, undefined);
  assert.equal(readFileSync(join(dir, instance + ".md"), "utf8"), "# Result\nbody");
});

test("empty and oversized answers cannot leave partial reports", () => {
  for (const answer of ["\n\t", "x".repeat(REPORT_LIMIT + 1)]) {
    const id = randomUUID();
    assert.throws(() => saveReport(id, answer));
    assert.equal(existsSync(join(dir, id + ".md")), false);
  }
});
