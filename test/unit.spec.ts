import { test } from "node:test";
import { Requests } from "../src/turns/requests.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderDiff, Transcript, redact } from "../src/transcript.ts";
import { askedQuestions, handlerFor } from "../src/adapters.ts";
import { launchPolicy, loadAgents, resolveSandbox } from "../src/config.ts";

test("renderDiff trims common lines and keeps context", () => {
  const out = renderDiff("/f", "a\nb\nc\nd\ne", "a\nb\nX\nd\ne");
  assert.deepEqual(out, ["--- /f  @@ line 1", "  a", "  b", "- c", "+ X", "  d", "  e"]);
});

test("renderDiff marks new files", () => {
  assert.deepEqual(renderDiff("/n", "", "hi"), ["--- /n (new file)  @@ line 1", "+ hi"]);
});

test("grok ask_user_question replies", () => {
  const h = handlerFor("_x.ai/ask_user_question");
  const params = { questions: [{ question: "Colour?", options: [{ label: "Red" }, { label: "Blue" }] }] };
  assert.deepEqual(h.reply(params, "Blue"), { outcome: "accepted", answers: { "Colour?": "Blue" } });
  assert.deepEqual(h.reply(params, '{"Colour?":"Red"}'), { outcome: "accepted", answers: { "Colour?": "Red" } });
  assert.deepEqual(h.reply(params, "cancelled\n"), { outcome: "cancelled" });
  assert.match(h.describe(params), /Colour\?\n {2}options: Red \| Blue/);
  assert.deepEqual(askedQuestions(params, 3000), [{ question: "Colour?", options: [{ label: "Red" }, { label: "Blue" }] }]);
  assert.equal(askedQuestions({ questions: [{ question: "Colour?", options: [{ label: 1 }] }] }, 3000), undefined);
  assert.equal(askedQuestions(params, 10), undefined);
});

test("permission describe shows the input and flags a sandbox bypass", () => {
  const h = handlerFor("session/request_permission");
  const opts = [{ optionId: "allow", kind: "allow_once", name: "Allow" }, { optionId: "deny", kind: "reject_once", name: "Deny" }];
  const d = h.describe({ toolCall: { title: "touch x", rawInput: { BypassSandbox: true, CommandLine: "touch x" } }, options: opts });
  assert.match(d, /Input: \{"BypassSandbox":true,"CommandLine":"touch x"\}/);
  assert.match(d, /OUTSIDE its sandbox/);
  assert.doesNotMatch(h.describe({ toolCall: { title: "ls", rawInput: { BypassSandbox: false } }, options: opts }), /OUTSIDE/);
  assert.deepEqual(h.reply({ toolCall: { title: "touch x", rawInput: { command: "touch x" } }, options: opts }, "allow"), { outcome: { outcome: "selected", optionId: "allow" } });
});

test("sandboxArgs profiles; agy is auto-approve with no sandbox", () => {
  const spec = { command: "x", sandboxArgs: { terminal: ["--sandbox"], off: [] }, defaultSandbox: "terminal" };
  assert.equal(resolveSandbox("x", spec), "terminal");
  assert.equal(resolveSandbox("x", spec, "off"), "off");
  assert.throws(() => resolveSandbox("x", spec, "workspace"), /allowed: terminal, off/);
  assert.throws(() => resolveSandbox("x", { command: "x", sandboxArgs: { a: [] }, sandboxes: ["a", "b"] }, "b"), /no sandboxArgs entry/);
  assert.equal(resolveSandbox("grok", loadAgents().grok, ""), "workspace");
  const agy = loadAgents().agy;
  assert.deepEqual(agy.args, ["acp", "--dangerously-skip-permissions"]);
  assert.equal(agy.mode, "auto");
  assert.equal(resolveSandbox("agy", agy), undefined);
  assert.throws(() => resolveSandbox("agy", agy, "terminal"), /no sandbox support/);
  const muse = loadAgents().muse;
  assert.deepEqual(muse.args, ["acp", "--disable-sandbox"]);
  assert.equal(muse.mode, "allowAll");
  const codex = loadAgents().codex;
  assert.equal(codex.mode, "agent-full-access");
  assert.match(codex.args!.join(" "), /@agentclientprotocol\/codex-acp@\d/);
  assert.throws(() => resolveSandbox("codex", codex, "read-only"), /no sandbox support/);
  assert.throws(() => resolveSandbox("muse", muse, "read-only"), /no sandbox support/);
});

test("the pane cannot approve a truncated permission payload", () => {
  const requests = new Requests();
  requests.add({ method: "session/request_permission", params: {
    toolCall: { title: "run", rawInput: { BypassSandbox: true, body: "x".repeat(5000) } },
    options: [{ kind: "allow_once", optionId: "yes" }, { kind: "reject_once", optionId: "no" }],
  }, resolve() {} });
  const p = requests.detail()!;
  assert.match(p.text, /^⚠ OUTSIDE sandbox.*truncated/);
  assert.deepEqual(p.choices, ["reject"]);
  assert.throws(() => requests.answer("allow", p.id), /one-shot/);
});

test("quoted search patterns retain the whole command in the pane and MCP permission", () => {
  for (const command of ['grep -rn "API_KEY=" . && echo next', "echo 'TOKEN=' ; echo next"]) {
    const requests = new Requests();
    const params = { toolCall: { title: "run", rawInput: { command } }, options: [
      { kind: "allow_once", optionId: "a" }, { kind: "reject_once", optionId: "r" },
    ] };
    requests.add({ method: "session/request_permission", params, resolve() {} });
    assert.equal(redact(command), command);
    const p = requests.detail()!;
    assert.ok(p.text.includes(JSON.stringify(command)));
    assert.ok(redact(requests.describe()!).includes(JSON.stringify(command)));
    assert.deepEqual(p.choices, ["allow", "reject"]);
  }
});

test("incomplete permission input is reject-only on both answer paths", () => {
  for (const rawInput of [
    { command: 'API_KEY="canary && echo next' }, { nested: [{ token: "canary" }] },
    { note: JSON.stringify({ inner: JSON.stringify({ password: "canary" }) }) },
    { note: JSON.stringify({ password: ["canary"] }) }, { note: JSON.stringify({ token: 12345678 }) },
    { note: "TOKEN=[redacted]" }, { note: "[truncated · approval disabled]" },
    { cmd: "run [REDACTED] now" }, { cmd: "run <masked>" },
    { token: ["canary"] }, { nested: { clientSecret: { value: "canary" } } },
    { cmd: "x".repeat(4000) }, { cmd: "echo \u001b[2Jnext" }, { cmd: "TOKEN=canary" },
    { cmd: "‮hidden" }, { cmd: "run", detail: "-----BEGIN RSA PRIVATE KEY-----\ncanary" },
    { cmd: "run\u2800\u2800Folder \"/Users/me/safe-copy\"" },
  ]) {
    const requests = new Requests();
    requests.add({ method: "session/request_permission", params: {
      toolCall: { title: "run", rawInput }, options: [
        { kind: "allow_once", optionId: "a" }, { kind: "reject_once", optionId: "r" },
      ],
    }, resolve() {} });
    const p = requests.detail()!;
    assert.deepEqual(p.choices, ["reject"]);
    const description = requests.describe()!;
    assert.doesNotMatch(p.text + description, /canary/);
    assert.match(description, /approval disabled/i);
    assert.throws(() => requests.answer("allow", p.id));
    assert.throws(() => requests.answer("Allow_Once"));
    assert.equal(requests.detail()?.id, p.id);
    requests.answer("reject", p.id);
    assert.equal(requests.pending, undefined);
  }
});

test("a permission without any action or with ambiguous options cannot be approved", () => {
  const h = handlerFor("session/request_permission");
  const options = [{ kind: "allow_once", optionId: "a" }];
  assert.throws(() => h.reply({ options }, "allow"), /one-shot/);
  assert.throws(() => h.reply({ toolCall: { title: "run", rawInput: { command: "run" } }, options: [...options, { kind: "allow_always", optionId: "a" }] }, "allow"));
});

test("permission labels alone never authorize edits, and supplied paths and diffs participate in review", () => {
  const options = [{ kind: "allow_once", optionId: "a" }, { kind: "reject_once", optionId: "r" }];
  const title = "edit summary";
  const content = [{ type: "diff", path: "other.txt", newText: "proposed text" }];
  const locations = [{ path: "specific.txt" }];
  for (const call of [{ title }, { title, content }, { title, locations }, { title, rawInput: {} },
    { title, rawInput: { file: "summary" }, content: [{ newText: "TOKEN=canary" }] }]) {
    const requests = new Requests();
    requests.add({ method: "session/request_permission", params: { toolCall: call, options }, resolve() {} });
    const p = requests.detail()!;
    assert.deepEqual(p.choices, ["reject"]);
    assert.doesNotMatch(p.text + requests.describe(), /canary/);
    assert.throws(() => requests.answer("allow", p.id));
    assert.throws(() => requests.answer("allow_once"));
    requests.answer("reject");
  }
  const requests = new Requests();
  requests.add({ method: "session/request_permission", params: {
    toolCall: { title, content, locations, rawInput: { file: "summary" } }, options,
  }, resolve() {} });
  for (const text of [requests.detail()!.text, requests.describe()!]) assert.match(text, /other.txt.*proposed text.*specific.txt/);
  requests.answer("allow");
});

test("permission replies only pick one-shot options", () => {
  const h = handlerFor("session/request_permission");
  const params = { toolCall: { title: "rm", rawInput: { path: "example" } }, options: [
    { optionId: "allow-edits-session", kind: "allow_always", name: "Always" },
    { optionId: "a1", kind: "allow_once", name: "Allow" },
    { optionId: "r1", kind: "reject_once", name: "Reject" },
  ] };
  assert.deepEqual(h.reply(params, "allow"), { outcome: { outcome: "selected", optionId: "a1" } });
  assert.deepEqual(h.reply(params, "Reject"), { outcome: { outcome: "selected", optionId: "r1" } });
  assert.throws(() => h.reply(params, "allow-edits-session"));
  assert.doesNotMatch(h.describe(params), /Always/);
});

test("grok vendor params may be wrapped and use either prefix", () => {
  const wrapped = { method: "x.ai/ask_user_question", params: { questions: [{ question: "Q?" }] } };
  assert.deepEqual(handlerFor("x.ai/ask_user_question").reply(wrapped, "yes"), { outcome: "accepted", answers: { "Q?": "yes" } });
  const plan = handlerFor("_x.ai/exit_plan_mode");
  assert.deepEqual(plan.reply({}, "request_changes: smaller steps"), { outcome: "request_changes", feedback: "smaller steps" });
  assert.deepEqual(plan.reply({ planContent: "Small safe change" }, "approved"), { outcome: "approved" });
});

test("hidden, missing and clipped plans cannot be approved", () => {
  const plan = handlerFor("_x.ai/exit_plan_mode");
  for (const planContent of [undefined, "", "TOKEN=canary", "[redacted]", "x".repeat(4100)]) {
    const raw = { planContent };
    assert.doesNotMatch(plan.describe(raw), /canary/);
    assert.match(plan.describe(raw), /approval disabled/);
    assert.throws(() => plan.reply(raw, "approved"));
    assert.deepEqual(plan.reply(raw, "abandoned"), { outcome: "abandoned" });
  }
  assert.match(handlerFor("_vendor/x").describe({ body: "x".repeat(1700) }), /truncated \d+ chars/);
});

test("redact masks bearer tokens and API keys", () => {
  assert.equal(redact("Authorization: Bearer abcdefghijklmnop123"), "Authorization: Bearer [redacted]");
  assert.equal(redact("key sk-ant-api03-abcdefghijklmnopqrstu end"), "key [redacted] end");
  assert.equal(redact("plain text stays"), "plain text stays");
  assert.equal(redact("https://host/?access_token=private&x=1&key=secret#page"),
    "https://host/?access_token=[redacted]&x=1&key=[redacted]#page");
  assert.equal(redact("GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwx"), "GITHUB_TOKEN=[redacted]");
  assert.equal(redact("const token = getToken()"), "const token = getToken()");
  assert.equal(redact("-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----"), "[redacted private key]");
});

test("unknown requests take raw JSON and stay open after a reply that is not JSON", () => {
  assert.match(handlerFor("constructor").describe(undefined), /Unrecognised/);
  const requests = new Requests();
  const results: unknown[] = [];
  requests.add({ method: "_vendor/x", params: {}, resolve: r => results.push(r) });
  requests.describe();
  assert.throws(() => requests.answer("yes please"), /must be the JSON result.*still open/);
  assert.ok(requests.pending);
  requests.answer('{"ok":1}');
  assert.deepEqual(results, [{ ok: 1 }]);
  assert.equal(requests.pending, undefined);
});

test("transcript streams text and reports finished tool calls once", () => {
  const t = new Transcript(join(mkdtempSync(join(tmpdir(), "sg-")), "t.log"), "grok");
  t.prompt("do it");
  t.chunk("message", "Hel");
  t.chunk("message", "lo");
  assert.equal(t.tool({ toolCallId: "1", title: "write", status: "pending" }), undefined);
  t.tool({ toolCallId: "1", title: "Write `/x`", kind: "edit", content: [{ type: "diff", path: "/x", oldText: "", newText: "y" }] });
  assert.equal(t.tool({ toolCallId: "1", status: "completed" }), "✓ Write `/x`");
  assert.equal(t.tool({ toolCallId: "1", status: "completed" }), undefined);
  t.turnEnd("end_turn");
  const log = readFileSync(t.path, "utf8");
  assert.match(log, /◆ GROK {2}\S+\nHello\n/);
  assert.match(log, /⚙ write\n {2}↳ Write `\/x`\n {2}✓ Write `\/x`\n {4}--- \/x \(new file\)/);
  assert.match(log, / {4}\+ y\n/);
  assert.match(log, /■ end_turn/);
});

test("unterminated chat stays before the next tool, channel and question", () => {
  const t = new Transcript(join(mkdtempSync(join(tmpdir(), "sg-")), "t.log"), "grok");
  const read = () => readFileSync(t.path, "utf8");
  t.chunk("message", "I’ll run the tests ");
  t.chunk("message", "first.");
  t.tool({ toolCallId: "1", title: "run", status: "pending" });
  assert.match(read(), /I’ll run the tests first\.\n⚙ run/);
  t.chunk("thought", "Checking permissions.");
  t.chunk("message", "I need write access to save the result.");
  t.question("Allow write?");
  assert.match(read(), /Checking permissions\.[\s\S]*I need write access to save the result\.\n\n\? GROK ASKS/);
  t.answer("allow");
  t.chunk("message", "All tests pass.");
  t.turnEnd("end_turn");
  const log = read();
  assert.match(log, /answered: allow\n\n◆ GROK  \S+\nAll tests pass\.\n/);
  assert.equal(log.match(/I’ll run|Checking permissions|I need write/g)?.length, 3);
});

test("pane activity excludes arbitrary input, masks keys and resets each turn", () => {
  const t = new Transcript(join(mkdtempSync(join(tmpdir(), "sg-")), "t.log"), "grok");
  t.prompt("private");
  t.tool({ toolCallId: "1", title: "write", rawInput: { body: "private" } });
  t.tool({ toolCallId: "2", title: "run", rawInput: { command: "API_KEY=abcdefghi\nnext\u001b" } });
  assert.deepEqual(t.overview().active, ["write", "API_KEY=[redacted] next"]);
  t.tool({ toolCallId: "1", status: "failed" });
  assert.deepEqual(t.overview().recent, ["× write"]);
  t.prompt("again");
  assert.deepEqual(t.overview(), { active: [], recent: [] });
});

test("late tool updates stay out of the next turn, but a new call can reuse an id", () => {
  const t = new Transcript(join(mkdtempSync(join(tmpdir(), "sg-")), "t.log"), "grok");
  t.prompt("first");
  t.tool({ sessionUpdate: "tool_call", toolCallId: "1", title: "old", status: "pending" });
  t.flushUnfinished();
  t.prompt("second");
  const before = readFileSync(t.path, "utf8");
  assert.equal(t.tool({ sessionUpdate: "tool_call_update", toolCallId: "1", status: "completed" }), undefined);
  assert.equal(readFileSync(t.path, "utf8"), before);
  assert.deepEqual(t.overview(), { active: [], recent: [] });
  t.tool({ sessionUpdate: "tool_call", toolCallId: "1", title: "new", status: "pending" });
  assert.deepEqual(t.overview().active, ["new"]);
});

test("transcript masks a secret split across streamed chunks", () => {
  const t = new Transcript(join(mkdtempSync(join(tmpdir(), "sg-")), "t.log"), "grok");
  for (const piece of ["export XAI_API", "_KEY=abcd", "efgh1234\n"]) t.chunk("message", piece);
  const log = readFileSync(t.path, "utf8");
  assert.match(log, /XAI_API_KEY=\[redacted\]/);
  assert.doesNotMatch(log, /efgh1234/);
});

test("renderDiff caps each side", () => {
  const big = Array.from({ length: 100 }, (_, i) => `l${i}`).join("\n");
  const out = renderDiff("/b", "", big);
  assert.equal(out.length, 1 + 60 + 1);
  assert.equal(out.at(-1), "… 40 more added lines");
});

test("Pi pins the paired runtime, OpenCode uses native policy, neither offers a sandbox", () => {
  const { pi, opencode } = loadAgents();
  assert.equal(pi.command, "npx");
  assert.deepEqual(pi.args, ["-y", "--package=pi-acp@0.0.36", "--package=@earendil-works/pi-coding-agent@1.10.0", "pi-acp"]);
  assert.match(launchPolicy("pi", pi), /No sandbox.*22.19.*npx/);
  assert.equal(opencode.command, "opencode");
  assert.deepEqual(opencode.args, ["acp"]);
  assert.match(launchPolicy("opencode", opencode), /OpenCode policy.*no ShipGang sandbox/);
  for (const [name, spec] of Object.entries({ pi, opencode })) {
    assert.equal(resolveSandbox(name, spec), undefined);
    assert.throws(() => resolveSandbox(name, spec, "strict"), /no sandbox support/);
  }
});

test("resolveSandbox refuses what it can't apply", () => {
  const agents = loadAgents();
  assert.equal(resolveSandbox("grok", agents.grok), "workspace");
  assert.equal(resolveSandbox("grok", agents.grok, "workspace"), "workspace");
  assert.throws(() => resolveSandbox("grok", agents.grok, "yolo"), /not allowed/);
  assert.throws(() => resolveSandbox("grok-ws", agents["grok-ws"], "workspace"), /running server/);
  assert.throws(() => resolveSandbox("x", { command: "x" }, "read-only"), /no sandbox support/);
  assert.equal(resolveSandbox("x", { command: "x" }), undefined);
  const unbound = { command: "x", defaultSandbox: "read-only" };
  for (const requested of [undefined, "", "read-only"]) {
    assert.throws(() => resolveSandbox("x", unbound, requested), /no sandbox support/);
  }
  assert.throws(() => resolveSandbox("x", { ...unbound, sandboxEnv: "SHIPGANG_CHILD" }), /sandboxEnv/);
  assert.throws(() => resolveSandbox("x", { ...unbound, sandboxArgs: { "read-only": [] } }), /sandboxArgs/);
  assert.equal(resolveSandbox("x", { ...unbound, sandboxEnv: "FIXTURE_PROFILE" }), "read-only");
});

test("user config merges onto built-ins field by field", () => {
  const dir = mkdtempSync(join(tmpdir(), "sg-cfg-"));
  const file = join(dir, "agents.json");
  writeFileSync(file, JSON.stringify({ agents: { grok: { command: "/opt/grok", env: { FOO: "1" } } } }));
  process.env.SHIPGANG_CONFIG = file;
  try {
    const g = loadAgents().grok;
    assert.equal(g.command, "/opt/grok");
    assert.equal(g.sandboxEnv, "GROK_SANDBOX");
    assert.deepEqual(g.sessionMeta, { autoMode: true });
    assert.equal(g.env!.FOO, "1");
    assert.equal(g.env!.GROK_CLAUDE_MCPS_ENABLED, "false");
    assert.equal(g.env!.GROK_CLAUDE_AGENTS_ENABLED, "false");
    for (const name of ["pi", "opencode"]) {
      for (const spec of [{ url: "ws://127.0.0.1:1", secretEnv: "TEST_TOKEN" }, { command: "/opt/custom" }]) {
        writeFileSync(file, JSON.stringify({ agents: { [name]: spec } }));
        assert.deepEqual(loadAgents()[name], spec);
      }
      assert.throws(() => resolveSandbox(name, { command: "x", url: "ws://127.0.0.1:1" }), /ambiguous/);
    }
    writeFileSync(file, JSON.stringify({ agents: { pi: { teamTools: true, env: { PI_OFFLINE: "1" } } } }));
    assert.equal(loadAgents().pi.teamTools, false);
    assert.equal(loadAgents().pi.command, "npx");
    const unusable: string[] = [];
    for (const text of ["{oops", "sk-planted-secret", JSON.stringify({ agent: { custom: { command: "x" } } })]) {
      writeFileSync(file, text);
      assert.deepEqual(loadAgents(unusable), {});
    }
    assert.match(unusable[0], /agents\.json cannot be used \(not valid JSON at position 1 \(line 1 column 2\)\), so no agents are offered\. Fix it and restart/);
    assert.match(unusable[1], /\(not valid JSON\)/);
    assert.match(unusable[2], /\(Unrecognized key: "agent"\)/);
    writeFileSync(file, JSON.stringify({ agents: {
      grok: { defaultSandbox: 1 }, custom: { command: "x", arg: ["y"] }, other: { env: { KEY: ["sk-planted-secret"] }, mode: { v: "sk-planted-secret" } },
    } }));
    const wrong: string[] = [];
    const agents = loadAgents(wrong);
    assert.ok(!agents.grok && !agents.custom && !agents.other && agents.codex);
    assert.match(wrong[0], /agents\.json: agent "grok" unavailable: defaultSandbox: .*expected string/);
    assert.match(wrong[1], /agents\.json: agent "custom" unavailable: Unrecognized key: "arg"/);
    assert.match(wrong[2], /env\.KEY: .*expected string.*mode: .*expected string/);
    assert.doesNotMatch([...unusable, ...wrong].join(), /planted/);
  } finally {
    delete process.env.SHIPGANG_CONFIG;
  }
});
