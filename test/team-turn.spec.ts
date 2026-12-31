import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { Sink } from "../src/acp/link.ts";
import type { TeamResult } from "../plugin/types/index.d.ts";

const cwd = mkdtempSync(join(tmpdir(), "sg-team-turn-"));
process.env.SHIPGANG_HOME = cwd;
after(() => rmSync(cwd, { recursive: true, force: true }));
const { Session } = await import("../src/session.ts");
const { Link } = await import("../src/acp/link.ts");
const sessionId = "team-worker-0001";
const permission = (title = "write") => ({
  sessionId, toolCall: { title, toolCallId: title, rawInput: { path: "file.txt" } },
  options: [{ optionId: "a", kind: "allow_once" }, { optionId: "r", kind: "reject_once" }],
});
const declined = { outcome: { outcome: "cancelled" } };

// Control the order of replies, notifications, requests and transport loss independently.
async function fixture(t: TestContext) {
  const s = new Session("fake", {}, cwd, "isolated");
  t.after(() => s.close("team"));
  const results: TeamResult[] = [];
  const calls: unknown[] = [];
  const config = Promise.withResolvers<unknown>();
  let prompt = Promise.withResolvers<unknown>();
  const closed = Promise.withResolvers<void>();
  let sink!: Sink;
  const open = t.mock.method(Link, "open", async (_: unknown, _cwd: string, _sandbox: string, target: Sink) => {
    const link = new Link();
    sink = target;
    link.init = { protocolVersion: 1 };
    link.conn = {
      closed: closed.promise, close: closed.resolve,
      agent: {
        request(method: string, params: unknown) {
          if (method === "session/new") return Promise.resolve({ sessionId, configOptions: [{
            id: "model", category: "model", name: "Model", type: "select", currentValue: "a",
            options: ["a", "b"].map(value => ({ name: value, value })),
          }] });
          if (method === "session/set_config_option") return config.promise;
          assert.equal(method, "session/prompt");
          calls.push(params);
          return prompt.promise;
        },
        async notify(method: string) { assert.equal(method, "session/cancel"); },
      },
    } as unknown as typeof link.conn;
    return link;
  });
  await s.start();
  const update = (update: unknown) => sink.notify("session/update", { sessionId, update });
  const say = (text: string) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  const send = (id = "p1") => s.sendTeam("brief", id, result => results.push(result));
  const finish = async (stopReason = "end_turn", usage?: unknown) => {
    prompt.resolve({ stopReason, usage });
    await prompt.promise;
    prompt = Promise.withResolvers<unknown>();
  };
  const drop = async () => { closed.resolve(); await closed.promise; };
  return { s, sink, results, calls, config, open, send, say, update, finish, drop, log: () => readFileSync(s.transcript.path, "utf8") };
}

test("Team never broadcasts an answer to an unseen question or interprets it as a map", async t => {
  const { s, sink, send, finish } = await fixture(t);
  let index = 0;
  const first = { question: "Use short headings?", options: [{ label: "Yes", description: "x".repeat(3200) }] };
  for (const questions of [[first], [first, { question: "Also write?" }], [{ question: "a" }, { question: "b" }],
    [{ question: "TOKEN=private123" }], [{ question: "a\u200bb" }], [{ question: "[masked]" }]]) {
    const prompt = "turn" + index++;
    send(prompt);
    const answer = sink.request("_x.ai/ask_user_question", { sessionId, questions });
    assert.equal(s.teamPending(), undefined);
    assert.throws(() => s.replyTeam("yes", s.pending!.id), /incomplete/);
    await s.cancel("user");
    assert.deepEqual(await answer, { outcome: "cancelled" });
    await finish("cancelled");
    s.releaseTeam(prompt);
  }
  send("final");
  const reply = sink.request("_x.ai/ask_user_question", { sessionId, questions: [{ question: "Colour?" }] });
  const text = JSON.stringify({ other: "yes" });
  s.replyTeam(text, s.teamPending()!.id);
  assert.deepEqual(await reply, { outcome: "accepted", answers: { "Colour?": text } });
  await finish();
  s.releaseTeam("final");
});

test("a Team turn whose transcript lost output does not pass as a clean end", async t => {
  const { s, results, send, say, finish } = await fixture(t);
  // A directory in the file's place fails every write.
  rmSync(s.transcript.path);
  mkdirSync(s.transcript.path);
  send();
  say("done");
  await finish();
  assert.deepEqual(results, [{ text: "done", truncated: false, stop: "error", error: "Could not finalize the Team transcript" }]);
});

test("synchronous handoff, only the RPC can succeed, durable release retains the exact slot", async t => {
  const { s, sink, results, calls, send, say, finish, log } = await fixture(t);
  assert.equal(send(), undefined);
  assert.deepEqual(calls, [{ sessionId, prompt: [{ type: "text", text: "brief" }], _meta: { promptId: "p1" } }]);
  assert.equal(s.overview().origin, "team");
  assert.equal(s.status(), "running");
  assert.throws(() => s.releaseTeam("p1"));
  assert.throws(() => send("race"));
  say("before\n");
  sink.notify("_x.ai/session/prompt_complete", { sessionId, promptId: "p1", stopReason: "end_turn" });
  sink.notify("_x.ai/session_notification", { sessionId, update: { sessionUpdate: "turn_completed", prompt_id: "other", usage: { totalTokens: 1 } } });
  assert.equal(s.turn!.done, false);
  assert.equal(s.turn!.drain().text, "");
  assert.equal(s.snapshot().text, "");
  assert.equal(s.overview(true).response, undefined);
  assert.equal(results.length, 0);
  say("after");
  const ordinary = s.wait(1000);
  await finish("end_turn", { inputTokens: 8, outputTokens: 2, modelCalls: -1, totalTokens: Infinity, unsafe: 42, token: "secret" });
  assert.deepEqual(results, [{ text: "before\nafter", truncated: false, stop: "end_turn", usage: { inputTokens: 8, outputTokens: 2 } }]);
  const snap = (await ordinary)!;
  assert.equal(snap.origin, "team");
  assert.deepEqual([snap.text, snap.error, snap.usage, snap.stopReason, snap.transcript], ["", undefined, undefined, undefined, undefined]);
  assert.equal(s.turn!.drain().text, "");
  assert.equal(s.turn!.undrained, true);
  assert.equal(s.overview().canSend, false);
  assert.throws(() => s.releaseTeam("wrong"));
  assert.throws(() => send("p2"));
  await assert.rejects(s.configure("model", "b"));
  assert.deepEqual(await sink.request("session/request_permission", permission()), declined);
  s.releaseTeam("p1");
  assert.equal(s.overview().canSend, true);
  await assert.rejects(s.sendDirect("no"));
  await assert.rejects(s.send("no"));
  send("p2");
  assert.throws(() => s.releaseTeam("p1"));
  say("other");
  await finish("max_tokens");
  assert.deepEqual(results[1], { text: "other", truncated: false, stop: "max_tokens" });
  assert.equal(s.transcript.preview.chat[0].origin, "team");
  assert.match(log(), /▶ TEAM → FAKE/);
  assert.match(log(), /tokens in 8 \/ out 2/);
});

test("an oversized single line leaves no reviewable evidence, even when ACP reports end_turn", async t => {
  const { send, say, finish, results } = await fixture(t);
  send();
  say("x".repeat(131_073) + "\nfinal");
  await finish();
  assert.equal(results[0].stop, "error");
  assert.equal(results[0].truncated, true);
  assert.match(results[0].error!, /Check the workspace/);
});

test("Team keeps bounded redacted multiline output, never thought/tool previews or unsafe controls", async t => {
  const { s, results, update, say, finish, log } = await fixture(t);
  s.sendTeam("TOKEN=canary", "p1", result => results.push(result));
  update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "private reasoning" } });
  say("x".repeat(32_000) + "\n\x1b[31mreport\x1b[0m‮\nTO​K");
  say("EN=canary\r\nnext\u0000 line\n" + "𐐀".repeat(3));
  await finish();
  const result = results[0];
  assert.equal(result.text.length, 30_000);
  assert.equal(result.truncated, true);
  assert.match(result.text, /report\nTOKEN=\[redacted\]\nnext line\n𐐀𐐀𐐀$/);
  assert.doesNotMatch(result.text, /private reasoning/);
  assert.doesNotMatch(result.text + log(), /canary|\p{Cf}|(?!\n)\p{Cc}/u);
});

test("only the matching Team reply answers the head; masked input never enables approval", async t => {
  const { s, sink, results, send, finish, say, log } = await fixture(t);
  send();
  say("TO");
  const first = sink.request("session/request_permission", permission());
  const second = sink.request("session/request_permission", permission("TOKEN=canary"));
  const p = s.teamPending()!;
  assert.equal(s.pending?.origin, "team");
  assert.deepEqual(p.choices, ["allow", "reject"]);
  assert.equal(s.overview(true).pending, undefined);
  const snap = (await s.wait(0))!;
  assert.equal(snap.question, undefined);
  assert.equal(snap.queued, 0);
  assert.throws(() => s.reply("allow"));
  assert.throws(() => s.replyDirect(p.id, "allow"));
  assert.throws(() => s.replyTeam("allow", "wrong"));
  assert.throws(() => s.replyTeam("allow_always", p.id));
  s.replyTeam("allow", p.id);
  assert.deepEqual(await first, { outcome: { outcome: "selected", optionId: "a" } });
  assert.throws(() => s.replyTeam("allow", p.id));
  const next = s.teamPending()!;
  assert.deepEqual(next.choices, ["reject"]);
  assert.doesNotMatch(next.text, /canary/);
  assert.throws(() => s.replyTeam("allow", next.id));
  s.replyTeam("reject", next.id);
  assert.deepEqual(await second, { outcome: { outcome: "selected", optionId: "r" } });
  const question = sink.request("_x.ai/ask_user_question", { sessionId, questions: [{ question: "colour?" }] });
  assert.equal(s.teamPending()?.kind, "question");
  s.replyTeam("blue", s.teamPending()!.id);
  assert.deepEqual(await question, { outcome: "accepted", answers: { "colour?": "blue" } });
  say("KEN=canary\ncomplete");
  await finish();
  assert.equal(results[0].text, "TOKEN=[redacted]\ncomplete");
  assert.doesNotMatch(log(), /canary/);
  assert.match(log(), /YOU \(TEAM\) answered: blue/);
});

for (const event of ["yolo", "current_mode_update", "config_option_update"]) {
  test(event + " fences pending and future permissions and invalidates eventual success", async t => {
    const { s, sink, send, update, say, results, finish } = await fixture(t);
    send();
    const pending = sink.request("session/request_permission", permission());
    const { id } = s.teamPending()!;
    if (event === "yolo") sink.notify("_x.ai/sessions/changed", { upserted: [{ sessionId, yolo: true }] });
    else update({ sessionUpdate: event, currentModeId: "changed", configOptions: [] });
    assert.deepEqual(await pending, declined);
    assert.throws(() => s.replyTeam("allow", id));
    assert.deepEqual(await sink.request("session/request_permission", permission()), declined);
    say("purported success");
    await finish();
    assert.equal(results[0].stop, "error");
    assert.ok(results[0].error);
    assert.doesNotMatch(readFileSync(s.transcript.path, "utf8"), /■ end_turn/);
  });
}

test("loss after early completion cannot reconnect, publish success or call the collector twice", async t => {
  const { s, sink, results, open, send, say, finish, drop } = await fixture(t);
  send();
  say("partial");
  sink.notify("_x.ai/session/prompt_complete", { sessionId, promptId: "p1", stopReason: "end_turn" });
  await drop();
  await finish();
  assert.equal(results.length, 1);
  assert.equal(results[0].stop, "lost");
  assert.equal(results[0].text, "partial");
  s.releaseTeam("p1");
  assert.throws(() => send("p2"), /lost/);
  assert.equal(open.mock.callCount(), 1);
  assert.equal(s.link, null);
});

test("deadline cancellation declines requests and does not fabricate vendor acknowledgement", async t => {
  const { s, sink, send, results, finish, log } = await fixture(t);
  send();
  const pending = sink.request("session/request_permission", permission());
  const { id } = s.teamPending()!;
  const cancelling = s.cancel("team");
  assert.throws(() => s.replyTeam("allow", id));
  assert.deepEqual(await pending, declined);
  await cancelling;
  assert.equal(results.length, 0);
  assert.deepEqual(await sink.request("session/request_permission", permission()), declined);
  await finish();
  assert.equal(results[0].stop, "end_turn");
  assert.match(log(), /Team cancelled/);
  assert.doesNotMatch(log(), /(Claude|User) cancelled/);
});

test("a vendor cancellation beats any earlier notification; no callback on the notification", async t => {
  const { s, sink, send, results, finish } = await fixture(t);
  send();
  sink.notify("_x.ai/session/prompt_complete", { sessionId, promptId: "p1", stopReason: "end_turn" });
  await s.cancel("user");
  assert.equal(results.length, 0);
  await finish("cancelled");
  assert.deepEqual(results.map(r => r.stop), ["cancelled"]);
});

test("a failed collector leaves the slot locked and its exception out of diagnostics", async t => {
  const { s, send, finish, log } = await fixture(t);
  const errors = t.mock.method(console, "error", () => {});
  let attempts = 0;
  s.sendTeam("brief", "p1", () => { attempts++; throw new Error("TOKEN=canary"); });
  await finish();
  assert.equal(attempts, 1);
  assert.equal(errors.mock.callCount(), 1);
  assert.doesNotMatch(log() + JSON.stringify(errors.mock.calls[0].arguments), /canary/);
  await s.wait(0);
  assert.equal(s.overview().canSend, false);
  assert.throws(() => send("p2"));
});

test("close without a response settles once as lost even if a reply later arrives", async t => {
  const { s, send, results, finish } = await fixture(t);
  send();
  await s.close("team");
  await finish();
  assert.deepEqual(results.map(r => r.stop), ["lost"]);
});

test("ordinary work, unclaimed output, configuration and out-of-turn requests block Team", async t => {
  const { s, send, sink, config, calls, finish, say } = await fixture(t);
  const configuring = s.configure("model", "b");
  assert.throws(() => send(), /configuration/);
  config.reject(new Error("denied"));
  await assert.rejects(configuring);
  const request = sink.request("session/request_permission", permission());
  assert.throws(() => send());
  assert.throws(() => s.replyTeam("allow", s.pending!.id));
  assert.equal(s.teamPending(), undefined);
  await s.cancel();
  await request;
  assert.equal(calls.length, 0);
  await s.send("ordinary");
  assert.throws(() => send());
  say("for Claude");
  await finish();
  assert.throws(() => send(), /collect/);
  assert.equal(s.snapshot().text, "for Claude");
  assert.throws(() => send(), /dedicated/);
});

for (const mode of ["secret-error", "bad-stop", "crash", "normal"]) {
  test("offline SDK wire: " + mode, async t => {
    const fake = fileURLToPath(new URL("./fake-agent.mjs", import.meta.url));
    const s = new Session("fake", { command: process.execPath, args: [fake], env: { FAKE_MODE: mode } }, cwd, undefined);
    t.after(() => s.close("team"));
    await s.start();
    const { promise, resolve } = Promise.withResolvers<TeamResult>();
    s.sendTeam("brief", "prompt", resolve);
    const result = await promise;
    if (mode === "normal") {
      assert.deepEqual(result, { text: "Hello\ndone", truncated: false, stop: "end_turn", usage: { inputTokens: 111, outputTokens: 22 } });
    } else if (mode === "crash") assert.equal(result.stop, "lost");
    else {
      assert.equal(result.stop, "error");
      assert.ok(result.error);
      assert.doesNotMatch(JSON.stringify(result) + readFileSync(s.transcript.path, "utf8"), /private123|‮/);
    }
  });
}
