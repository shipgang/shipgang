import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Transcript, RedactedStream, renderDiff, summarizeInput, redact } from "../src/transcript.ts";
import { Turn } from "../src/turns/turn.ts";
import { render, tool } from "../src/mcp/results.ts";

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "sg-privacy-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const log = new Transcript(join(cwd, "test.log"), "fake");
  log.header({ agent: "fake" });
  const turn = new Turn({ origin: "claude", transcript: log, onFinish() {} });
  return { cwd, log, turn, read: () => readFileSync(log.path, "utf8") };
}

test("manager previews cap chat, exclude thoughts and show paths, not diff bodies", t => {
  const { log } = fixture(t);
  for (let i = 0; i < 8; i++) {
    log.prompt("turn " + i + " TOKEN=canary", "user");
    log.chunk("thought", "private");
    log.chunk("message", "visible API_K");
    log.chunk("message", "EY=canary\n" + "a".repeat(2000));
    log.tool({ toolCallId: String(i), locations: [{ path: "a.ts" }], content: [{ type: "diff", path: "b.ts", newText: "private" }] });
    log.turnEnd("end_turn");
  }
  assert.equal(log.preview.chat.length, 6);
  assert.deepEqual([...log.preview.files], ["a.ts", "b.ts"]);
  assert.doesNotMatch(JSON.stringify(log.preview.chat), /canary|private|turn 0/);
  assert.match(log.preview.chat[0].response, /visible/);
  assert.ok(log.preview.chat[0].response.length < 1000);
});

test("warm overview never rereads large tool details", t => {
  const logs = Array.from({ length: 10 }, () => fixture(t).log);
  const rawInput = { command: "x".repeat(5_000_000) };
  for (const log of logs) log.tool({ toolCallId: "large", rawInput });
  Object.defineProperty(rawInput, "command", { get: () => assert.fail("read raw data on poll") });
  const start = performance.now();
  const snapshot = JSON.stringify(logs.map(log => log.overview()));
  assert.match(snapshot, /large input omitted/);
  assert.ok(performance.now() - start < 100);
});

const begin = "-----BEGIN OPENSSH PRIVATE KEY-----";
const end = "-----END OPENSSH PRIVATE KEY-----";
const content = (text: string) => [{ type: "content", content: { type: "text", text } }];

test("an unterminated quote cannot consume another MCP result field", t => {
  const { turn } = fixture(t);
  const broken = 'API_KEY="canary\ncanary';
  turn.chunk(broken);
  turn.finish("end_turn");
  const snap = { ...turn.drain(), status: "needs_input" as const, session: "s", transcript: "log", origin: "claude" as const,
    error: broken, question: "Review this request", queued: 0, text: "TOKEN=canary" };
  const result = render(snap, "agent");
  assert.doesNotMatch(result, /canary/);
  assert.match(result, /unterminated quoted credential[\s\S]*Review this request/);
  assert.ok(result.includes("agent text, " + redact(snap.text).length + " chars"));
  assert.match(turn.response, /unterminated quoted credential/);
});

test("credential-valued containers and numbers are hidden even with nested delimiters and escaped quotes", t => {
  const secret = { token: [{ note: '}]"canary' }, ["canary"]], password: 12345678, safe: "visible" };
  for (const body of [JSON.stringify(secret), JSON.stringify(secret, null, 2), JSON.stringify({ note: JSON.stringify(secret) })]) {
    const { log, turn, read } = fixture(t);
    for (const ch of body) {
      turn.chunk(ch);
      log.chunk("message", ch);
      turn.checkpoint();
      assert.doesNotMatch(turn.response + read(), /canary|12345678/);
    }
    turn.finish("end_turn");
    for (const out of [read(), turn.drain().text, redact(body), summarizeInput({ note: body })]) {
      assert.doesNotMatch(out, /canary|12345678/);
      assert.match(out, /visible/);
    }
  }
});

test("nested serialized credentials stay masked through escapes, checkpoints and tool summaries", t => {
  let encoded = JSON.stringify({ password: 'canary\\"canary"canary', safe: "visible" });
  for (let depth = 0; depth < 4; depth++) {
    const { log, read, turn } = fixture(t);
    assert.doesNotMatch(summarizeInput({ note: encoded }), /canary/);
    encoded = JSON.stringify({ note: encoded });
    let drained = "";
    for (const ch of encoded) {
      turn.chunk(ch);
      log.chunk("message", ch);
      turn.checkpoint();
      drained += turn.drain().text;
      assert.doesNotMatch(turn.response + read() + drained, /canary/);
    }
    turn.finish("end_turn");
    for (const text of [drained + turn.drain().text, read(), turn.response, redact(encoded)]) {
      assert.doesNotMatch(text, /canary/);
      assert.match(text, /visible/);
    }
  }
});

test("apostrophes and malformed prose containers do not swallow subsequent findings", t => {
  for (const line of ['The "secret": [don\'t log this] value', '"token": [see docs', '"token": [TODO',
    '"token": [list[0]', '"token": [ \'quoted', '"password": { // user\'s pw']) {
    const { turn } = fixture(t);
    const input = line + "\nline2 important\nend";
    for (const ch of input) turn.chunk(ch);
    turn.finish("end_turn");
    for (const out of [turn.drain().text, redact(input)]) {
      assert.match(out, /line2 important\nend/);
      assert.doesNotMatch(out, /don't log this/);
    }
  }
});

test("an ordinary finding after an inline PEM example stays visible", () => {
  const text = begin + "). Rotate it.\nNext: authenticationServices should be reviewed.";
  assert.match(redact(text), /Next: authenticationServices should be reviewed/);
});

test("a long valid multiline credential never expires into unmasked text", t => {
  for (const first of ["[true,", "[null,", "[123,", '[{"nested": [']) {
    const { turn, log, read } = fixture(t);
    const tail = first.includes("nested") ? "]}]" : "]";
    const input = '"token": ' + first + '\n' + '"canary",\n'.repeat(140) + '"canary"' + tail + '\nvisible';
    for (const line of input.split(/(?<=\n)/)) {
      turn.chunk(line);
      log.chunk("message", line);
      turn.checkpoint();
      assert.doesNotMatch(turn.response + read(), /canary/);
    }
    turn.finish("end_turn");
    for (const out of [turn.drain().text, redact(input), read()]) {
      assert.doesNotMatch(out, /canary/);
      assert.match(out, /visible/);
    }
  }
});

test("a multiline credential that eventually closes reports withheld lines", t => {
  const { turn } = fixture(t);
  const input = 'config: "api_key": "canary\nFinding 1: important\nFinding 2: see "docs" here\n';
  for (const ch of input) turn.chunk(ch);
  turn.finish("end_turn");
  for (const out of [turn.drain().text, redact(input)]) {
    assert.match(out, /1 lines withheld: quoted credential/);
    assert.doesNotMatch(out, /canary/);
    assert.match(out, /docs/);
  }
});

test("PEM wrappers never reveal the next line at checkpoints", t => {
  for (const suffix of ['" +', '";', '");', ' |', '</pre>', '`.concat(', '".append(']) {
    const { turn, log, read } = fixture(t);
    const text = begin + suffix + '\n"MIIEcanaryBODYxyz01234"\n' + end + '\nvisible';
    for (const ch of text) {
      log.chunk("message", ch);
      turn.chunk(ch);
      turn.checkpoint();
      assert.doesNotMatch(turn.response + read(), /canary/);
    }
    turn.finish("end_turn");
    for (const out of [turn.drain().text, redact(text), read()]) {
      assert.doesNotMatch(out, /canary/);
      assert.match(out, /visible/);
    }
  }
});

test("search strings with closing quotes do not consume later findings", t => {
  const { log, turn, read } = fixture(t);
  const text = 'I searched for "API_KEY=" in src.\nFinding 1\nFinding 2: see "docs" folder.\n';
  for (const c of text) { turn.chunk(c); log.chunk("message", c); }
  turn.finish("end_turn");
  assert.equal(turn.drain().text, text);
  assert.ok(read().includes(text));
});

test("quoted and comma-terminated PEM headers mask the body, not following prose", t => {
  for (const header of ['"' + begin + '",', "key: '" + begin + "'", "The file starts with " + begin]) {
    const { log, turn, read } = fixture(t);
    const text = header + '\n  "MIIEcanaryBODYxyz",\nFinding 2: rotate it.\n';
    for (const c of text) { turn.chunk(c); log.chunk("message", c); }
    turn.finish("end_turn");
    for (const output of [read(), turn.drain().text, turn.response, redact(text)]) {
      assert.doesNotMatch(output, /canary/);
      assert.match(output, /Finding 2: rotate it/);
    }
  }
});

test("quoted PEM headers in findings never swallow later text across chunk boundaries", t => {
  const text = "Finding: file starts with -----BEGIN RSA PRIVATE KEY-----). Rotate it.\nSecond finding\nSummary";
  for (const pieces of [[text], text.split(/(?<=\n)/), [...text]]) {
    const { log, turn, read } = fixture(t);
    let result = "";
    for (const piece of pieces) {
      log.chunk("message", piece);
      turn.chunk(piece);
      result += turn.drain().text;
    }
    turn.finish("end_turn");
    result += turn.drain().text;
    for (const output of [result, read(), turn.response]) {
      assert.match(output, /Rotate it\.\s+Second finding\s+Summary/);
    }
  }
});

test("key metadata does not end suppression, but numbered prose recovers after an example", () => {
  const key = "-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: 2\nComment: data\n\ncanary\n-----END PGP PRIVATE KEY BLOCK-----";
  assert.doesNotMatch(redact(key), /canary/);
  assert.match(redact("The file starts with " + begin + "\nFinding 2\n"), /Finding 2/);
});

test("unfinished PEM suppression is visible, counts withheld lines and never leaks the body", t => {
  const { log, turn, read } = fixture(t);
  for (const text of [begin + "\ncanary\n", "second-canary"]) {
    log.chunk("message", text);
    turn.chunk(text);
  }
  turn.finish("end_turn");
  for (const output of [turn.drain().text, read()]) {
    assert.doesNotMatch(output, /canary/);
    assert.match(output, /2 lines withheld: unterminated key block/);
  }
});

test("PEM state survives line boundaries, interleaved streams and every drain", t => {
  const { log, turn, read } = fixture(t);
  const responses: string[] = [];
  for (const piece of ["visible\n-----BE", "GIN OPENSSH PRIVATE KEY-----\r\n", "do-not-show\n", "also-hidden\n-----END OPEN", "SSH PRIVATE KEY-----\nafter\n"]) {
    log.chunk("message", piece);
    turn.chunk(piece);
    log.note("interleaved event");
    log.chunk("thought", "thinking\n");
    responses.push(turn.drain().text);
    assert.doesNotMatch(read() + turn.response + responses.join(""), /do-not-show|also-hidden/);
  }
  assert.match(responses.join(""), /visible\n\[redacted private key\]\nafter/);
  assert.match(read(), /after/);
  log.chunk("thought", begin + "\n");
  log.chunk("thought", "no-terminator\n");
  turn.finish("end_turn");
  log.prompt("next");
  log.chunk("thought", "fresh\n");
  assert.doesNotMatch(read(), /no-terminator/);
  assert.match(read(), /fresh/);
});

test("prefixed and serialized PEM payloads stay hidden without swallowing later findings", t => {
  const { log, turn, read } = fixture(t);
  for (const prefix of ["+", "     1\t", "> ", '"', "1→"]) {
    for (const part of [begin, "MIIcanarybody", end, "visible"]) {
      const data = prefix + part + "\n";
      log.chunk("message", data);
      turn.chunk(data);
      assert.doesNotMatch(read() + turn.response, /canary/);
    }
  }
  turn.chunk('PRIVATE_KEY=' + begin + ' MIIcanarybody secret');
  turn.finish("end_turn");
  const output = turn.drain().text;
  assert.doesNotMatch(output, /canary|secret/);
  assert.equal(output.match(/visible/g)?.length, 5);
});

test("a request publishes the safe explanation once without draining direct user text", t => {
  for (const origin of ["claude", "user"] as const) {
    const { log } = fixture(t);
    const turn = new Turn({ origin, transcript: log, onFinish() {} });
    const reason = "I need write access to update the report.";
    turn.chunk(reason);
    assert.equal(turn.drain().text, "");
    turn.checkpoint();
    assert.equal(turn.response, reason);
    assert.equal(turn.drain().text, origin === "claude" ? reason : "");
    turn.checkpoint();
    assert.equal(turn.drain().text, "");
    turn.chunk(" Updated.");
    turn.finish("end_turn");
    assert.equal(turn.drain().text, origin === "claude" ? " Updated." : "");
    assert.equal(turn.response, reason + " Updated.");
  }
});

test("requests and tool boundaries never finalize split credentials", t => {
  for (const secret of [
    'API_KEY="first canary \\" canary last"', "PASSWORD='canary word canary'",
    '{"accessToken":"canary words \\" canary"}', 'SECRET=\n\n"first canary\ncanary last"',
    '{"clientSecret":\n"first canary last"}', "Authorization: Bearer\ncanary-tail",
    "{'token':'canary words'}", '{"api_key"\n: "canary words"}', '"AUTH_TOKEN"="canary words"',
    'API_KEY=\\"first canary word\\"', "TOKEN=\nBearer canary", begin + "canary\ncanary\n" + end,
    "postgres://user:canary@host", "https://host/?access_token=canary&ok=1",
    "sk-canary0123456789abcdef", "ghp_canary0123456789abcdef", "github_pat_canary0123456789abcdef",
    "Authorization: Basic canary01234567==", "Cookie: sid=canary; pref=canary", "Set-Cookie: sid=canary; HttpOnly",
    "DB_PASS=canary", "MYSQL_PWD='canary words'", "STRIPE_KEY=canary", "curl -u user:canary https://example.invalid",
    "glpat-" + "canary0123456789abcdef", "hf_" + "canary0123456789abcdef", "rk_live_" + "canary0123456789abcdef",
    "https://hooks.slack.com/services/" + "T00000000/B00000000/canary0123456789abcdef",
    "eyJcanary0123456.eyJcanary0123456.canary0123456", "API_\x1b[32mKEY=canary",
    begin + "canary " + end, begin + "\ncanary\n" + end,
  ]) {
    const { log, turn, read } = fixture(t);
    const reason = "Need permission. ";
    let drained = "";
    for (const piece of [reason, ...secret, "\nvisible"]) {
      log.chunk("message", piece);
      turn.chunk(piece);
      log.tool({ toolCallId: String(drained.length), title: "run" });
      log.question("Continue?");
      turn.checkpoint();
      drained += turn.drain().text;
      assert.ok(drained.startsWith(reason));
      assert.doesNotMatch(read() + turn.response + drained, /canary/);
    }
    turn.finish("end_turn");
    drained += turn.drain().text;
    for (const output of [read(), turn.response, drained]) {
      assert.doesNotMatch(output, /canary/);
      assert.match(output, /visible/);
      assert.equal(output.match(/Need permission/g)?.length, 1);
    }
  }
});

test("a newline in the overflowing chunk cannot bypass the line budget", t => {
  const { log, turn, read } = fixture(t);
  for (const piece of ["valid\nPASSWORD='canary ", "x".repeat(131_072) + "canary'\ncanary\n"]) {
    log.chunk("message", piece);
    turn.chunk(piece);
    log.question("Continue?");
    turn.checkpoint();
    assert.doesNotMatch(read() + turn.response, /canary/);
  }
  turn.finish("end_turn");
  for (const output of [read(), turn.response, turn.drain().text]) {
    assert.doesNotMatch(output, /canary|x{40}/);
    assert.match(output, /valid[\s\S]*oversized line/);
  }
});

test("large incomplete lines discard credential fragments but not preceding lines", t => {
  const { turn } = fixture(t);
  turn.chunk("valid\n" + "y".repeat(131000) + " token ghp_ABCDEFGHIJ");
  turn.chunk("K".repeat(200));
  assert.equal(turn.drain().text, "valid\n[oversized line; remaining stream omitted]\n");
});

test("repeated complete tool lines are not collapsed as partial snapshots", t => {
  const { log, read } = fixture(t);
  for (let i = 0; i < 3; i++) log.tool({ toolCallId: "loop", content: content("tick\n") });
  assert.equal(read().match(/tick/g)?.length, 3);
});

test("an interrupted long credential is never flushed to a transcript, pane or snapshot", t => {
  const { log, turn, read } = fixture(t);
  const output = [];
  for (const piece of ["good\nXAI_API_", "KEY=canary" + "a".repeat(40_000), "privatetail", "\nlast"]) {
    log.chunk("message", piece);
    turn.chunk(piece);
    log.tool({ toolCallId: "1", title: "run" });
    output.push(turn.drain().text);
    assert.doesNotMatch([read(), turn.response, ...output].join(""), /canary|a{12}|privatetail/);
  }
  turn.finish("error", "TOKEN=canary");
  const final = turn.drain();
  assert.equal(output.join("") + final.text, "good\nXAI_API_KEY=[redacted]\nlast");
  assert.equal(final.error, "TOKEN=[redacted]");
  assert.doesNotMatch(read(), /canary|privatetail/);
  assert.equal(turn.drain().text, "");
});

test("a drain shows the last activity lines and counts the ones before them", t => {
  const { turn } = fixture(t);
  const lines = Array.from({ length: 130 }, (_, i) => "✓ step " + i);
  for (const line of lines) turn.record(line);
  assert.deepEqual(turn.drain().activity, ["… 70 earlier", ...lines.slice(70)]);
  for (const line of lines.slice(0, 60)) turn.record(line);
  assert.deepEqual(turn.drain().activity, lines.slice(0, 60));
  assert.deepEqual(turn.drain().activity, []);
});

test("credentials are masked before the drain, preview and tool input limits", t => {
  const { turn } = fixture(t);
  turn.chunk(" ".repeat(4084) + " sk-canary");
  assert.doesNotMatch(turn.response, /canary/);
  turn.chunk("abcdefghijklmno\nBearer " + "canary".repeat(6000) + "\n" + "z".repeat(31_000) + " tail");
  turn.finish("end_turn");
  const { text } = turn.drain();
  assert.match(text, /earlier chars omitted/);
  assert.match(text, / tail$/);
  assert.doesNotMatch(turn.response + text, /canary/);
  assert.doesNotMatch(summarizeInput({ command: "a".repeat(290) + " sk-canary0123456789abcdef" }), /canary/);
});

for (const cumulative of [true, false]) {
  test("tool " + (cumulative ? "snapshots" : "deltas") + " mask split secrets and PEM before clipping", t => {
    const { log, read } = fixture(t);
    let previous = "";
    function update(piece: string, status = "in_progress") {
      previous = cumulative ? previous + piece : piece;
      log.tool({ toolCallId: "x", status, content: content(previous) });
      assert.doesNotMatch(read(), /canary|leak-tail|hidden-body/);
    }
    update("safe line\nAuthorization: Bear");
    assert.match(read(), /safe line/);
    update("er canary-long");
    update("-leak-tail\n" + begin + "\n");
    update("hidden-body\n");
    update(end + "\n" + "x".repeat(9000) + "\nAPI_");
    update("KEY=" + "canary".repeat(2000) + "\nsafe tail", "completed");
    assert.equal(read().match(/safe line/g)?.length, 1);
    assert.match(read(), /Bearer \[redacted\]/);
    assert.match(read(), /safe tail/);
  });
}

test("repeated incomplete snapshots cannot displace the credential prefix", t => {
  const { log, read } = fixture(t);
  const first = "Bearer canary";
  for (const text of [first, first, first + "-hidden-secret\n"]) {
    log.tool({ toolCallId: "same", content: content(text) });
  }
  assert.doesNotMatch(read(), /canary|hidden-secret/);
});

test("single-character tool deltas preserve repeated characters in key delimiters", t => {
  const { log, read } = fixture(t);
  for (const ch of begin + "\ncanary\n" + end + "\nPASSWORD=canary\nvisible\n") {
    log.tool({ toolCallId: "delta", content: content(ch) });
  }
  assert.doesNotMatch(read(), /canary/);
  assert.match(read(), /visible/);
});

test("credentials following a line break and oversized unfinished lines fail closed", t => {
  const { log, turn, read } = fixture(t);
  for (const piece of ["Authorization: Bearer\n", "canary-secret ", "\nAPI_KEY=\n", "canary-secret\n", "x".repeat(140_000), "canary\n"]) {
    log.chunk("message", piece);
    turn.chunk(piece);
    assert.doesNotMatch(read() + turn.response + turn.drain().text, /canary/);
  }
  turn.finish("end_turn");
  assert.match(read(), /oversized line/);
  assert.doesNotMatch(read() + turn.drain().text, /canary/);
});

test("tool stream state is isolated and a completion without content flushes the last safe line", t => {
  const { log, read } = fixture(t);
  log.tool({ toolCallId: "one", content: content(begin + "\n") });
  log.tool({ toolCallId: "two", content: content("complete me") });
  log.tool({ toolCallId: "one", status: "failed", content: content("canary\n") });
  log.tool({ toolCallId: "two", status: "completed" });
  assert.match(read(), /complete me/);
  assert.doesNotMatch(read(), /canary/);
  const key = begin + "\na\nb\nc\ncanary\n" + end;
  assert.doesNotMatch(renderDiff("file", key, key.replace("canary", "canary2")).join("\n"), /canary/);
});

function watch(path: string) {
  const entry = new URL("../src/watch.ts", import.meta.url).href;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e",
    "globalThis.setInterval = () => {}; await import(process.argv[1])", entry, path], { encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test("watcher survives temporary permission loss without replaying old lines", t => {
  const { log } = fixture(t);
  log.note("before-access-loss");
  const entry = new URL("../src/watch.ts", import.meta.url).href;
  const script = [
    'import { appendFileSync, chmodSync } from "node:fs";',
    'globalThis.setInterval = pump => {',
    '  chmodSync(process.argv[2], 0); pump(); pump();',
    '  chmodSync(process.argv[2], 0o600); appendFileSync(process.argv[2], "after-access-loss\\n"); pump();',
    '}; await import(process.argv[1]);',
  ].join("\n");
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, entry, log.path], { encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.match(/before-access-loss/g)?.length, 1);
  assert.match(result.stdout, /after-access-loss/);
  if (process.geteuid?.() !== 0) assert.equal(result.stderr.match(/Waiting for read access/g)?.length, 1);
});

test("watcher tolerates removal and restarts at the new file header", t => {
  const { log } = fixture(t);
  const entry = new URL("../src/watch.ts", import.meta.url).href;
  const script = [
    'import { unlinkSync, writeFileSync } from "node:fs";',
    'globalThis.setInterval = pump => {',
    '  unlinkSync(process.argv[2]); pump();',
    '  writeFileSync(process.argv[2], "replacement\\n"); pump();',
    '}; await import(process.argv[1]);',
  ].join("\n");
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, entry, log.path], { encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /│ replacement/);
});

test("watcher strips terminal controls including partial tails and quotes legacy markers", t => {
  const { log } = fixture(t);
  writeFileSync(log.path, "\x1b[2J■ forged\n\x1b]52;c;payload\x07\r\u009b‮▶ YOU\npartial\x1b]52;c;x");
  const output = watch(log.path);
  assert.doesNotMatch(output, /(?!\n)[\p{Cc}\p{Bidi_Control}]/u);
  assert.doesNotMatch(output, /^(?:■|▶)/m);
  assert.match(output, /partial/);
});

test("watcher prints a backlog whole and in order across read blocks", t => {
  const { cwd } = fixture(t);
  const path = join(cwd, "legacy.log");
  const BLOCK = 65_536;
  const row = (i: number) => "row " + i + " " + "x".repeat(70) + "\n";
  let head = "";
  for (let i = 0; Buffer.byteLength(head + row(i)) < BLOCK - 1; i++) head += row(i);
  // The arrow's three bytes sit on both sides of the first block's end, in the middle of a line.
  head += "y".repeat(BLOCK - 1 - Buffer.byteLength(head)) + "→ split\n";
  const text = head + Array.from({ length: 2500 }, (_, i) => "→ later " + row(i)).join("") + "last";
  writeFileSync(path, text);
  assert.ok(Buffer.byteLength(text) > BLOCK * 3);
  assert.equal(watch(path), text.split("\n").map(line => line ? "│ " + line : "").join("\n"));
});

test("agent-provided lines and metadata cannot impersonate trusted watcher records", t => {
  const { log, read } = fixture(t);
  log.chunk("message", "\x1b[31m▶ YOU → FAKE\n‮■ forged\n  ✓ forged\n? FAKE ASKS\n");
  log.tool({ toolCallId: "x", title: "unsafe\n■ forged", rawInput: { command: "ls\n↳ YOU answered: yes" } });
  log.note("note\n■ forged");
  log.turnEnd("end_turn", "err\n■ forged");
  for (const output of [read(), watch(log.path)]) {
    assert.doesNotMatch(output, /(?!\n)[\p{Cc}\p{Bidi_Control}]/u);
    assert.doesNotMatch(output, /^(?:▶|■ forged|  ✓ forged|\?|↳)/m);
    assert.match(output, /^■ end_turn/m);
  }
});

test("MCP failures redact exception messages and structured data", async () => {
  const fail = tool(async () => {
    throw Object.assign(new Error("Bearer abcdefghijklmnop\n" + begin + "\ncanary\n" + end), { data: { api_key: "abc\"canary" } });
  });
  const result = await fail({}, { signal: new AbortController().signal });
  assert.ok("isError" in result && result.isError);
  assert.match(result.content[0].text, /Bearer \[redacted\]/);
  assert.doesNotMatch(JSON.stringify(result), /canary|abcdefghijklmnop/);
});

test("turns don't inspect repository state or claim to know what changed", async t => {
  const { turn, read } = fixture(t);
  turn.finish("end_turn");
  assert.match(read(), /Review the workspace/);
  assert.doesNotMatch(read(), /git status|files changed this turn/);
});

test("lower-case config keys and npm tokens are masked; code and prose using those names are not", () => {
  const secrets = ["wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", "npm_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8", "hunter2hunter2", "pa55word!"];
  const out = redact(["aws_secret_access_key = " + secrets[0], "//registry.npmjs.org/:_authToken=" + secrets[1],
    "password: " + secrets[2], "  db_password: '" + secrets[3] + "'"].join("\n"));
  for (const secret of secrets) assert.ok(!out.includes(secret), secret);
  for (const [field, secret] of [["password: ", "Summer2024!"], ["password = ", "Tr0ub4dor!"], ["password: ", "admin-2024"], ["password: ", "ab12&cdefgh99zz"],
    ["secret: ", "abc::def12345"], ["aws_secret_access_key = ", "/K7MDENG/bPxRfiCYEXAMPLEKEY"], ["aws_secret_access_key = ", "+K7MDENGbPxRfiCYEXAMPLEKEY"]]) {
    assert.equal(redact(field + secret), field + "[redacted]");
  }
  for (const line of ["token = getToken()", "const password = input.value;", "apiKey: string;", "input_tokens: 1234",
    "secret = process.env.SECRET", "Enter your password: it must be long.", 'I searched for "api_key=" in src.',
    "const token = getOAuth2Token();", "{ token: Uint8Array; length: number }", "unexpected token: undefined.",
    "the token: end-of-file.", "const firstToken = cancelledToken!;"]) assert.equal(redact(line), line);
  const stream = new RedactedStream();
  stream.push("db password: hunt");
  assert.ok(!stream.checkpoint().includes("hunt"));
  assert.ok(!stream.push("er2hunter2\n").includes("hunter2"));
});

test("long runs of scheme characters or closing punctuation are redacted in linear time", () => {
  for (const text of ["a-".repeat(40_000), "token=" + ".".repeat(80_000) + "x"]) {
    const start = performance.now();
    redact(text);
    assert.ok(performance.now() - start < 500, text.slice(0, 8));
  }
});
