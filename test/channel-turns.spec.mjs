import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { answer, search, setup, begin, bash, shared } from "./channel-fixture.mjs";

test("denied hits leave room for readable files, and an oversized file makes the answer partial", async t => {
  const f = await shared(t);
  const project = join(f.home, "project");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "a.txt"), "needle hidden\n".repeat(120));
  writeFileSync(join(project, "b.txt"), "needle visible");
  writeFileSync(join(project, "c.txt"), "x".repeat(1_048_577));
  f.$.denied.add("a.txt");
  await begin(f, "a", (await f.ask("answer")).prompt);
  const run = async query => (await f.hooks[search](f.$, { query })).result;
  assert.match(await run("needle"), /^b\.txt:1: needle visible\n\(Not everything/);
  assert.match(await run("absent"), /^No match\.\n\(Not everything/);
});

test("a failed second search page keeps the readable hits from the first", async t => {
  const f = await shared(t);
  const project = join(f.home, "project");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "a.txt"), "needle first");
  writeFileSync(join(project, "b.txt"), "needle hidden\n".repeat(98));
  writeFileSync(join(project, "c.txt"), "needle last\nneedle next");
  f.$.denied.add("b.txt");
  await begin(f, "a", (await f.ask("answer")).prompt);
  const run = f.$.process.run;
  let calls = 0;
  f.$.process.run = async (argv, options) => {
    if (argv.at(-1) === "find" && ++calls === 2) throw new Error("timed out");
    return run(argv, options);
  };
  const { result } = await f.hooks[search](f.$, { query: "needle" });
  assert.equal(calls, 2);
  assert.equal(result, "a.txt:1: needle first\nc.txt:1: needle last\n(Not everything was searched or shown. Use a narrower text.)");
});

test("an answer turn can only search and read the project, until that turn ends", async t => {
  const { $, home, hooks, question, sessionId, local, change, grants } = await setup(t);
  const project = join(home, "project");
  mkdirSync(join(project, "src"), { recursive: true });
  writeFileSync(join(project, "src/price.ts"), "export const PRICE = 42;\n");
  writeFileSync(join(project, ".env"), "PRICE=secret\n");
  writeFileSync(join(home, "private.txt"), "PRICE elsewhere\n");
  symlinkSync(join(home, "private.txt"), join(project, "link.txt"));
  assert.equal((await change(await grants(), { kind: "local", alias: "review" })).ok, true);
  const app = await local.connect(sessionId);
  const { ticket, prompt } = await question({ send: ({ requestId, text, threadId }) => app.send({ requestId, text, threadId }) });
  const use = (tool, input = {}, plugin = "engine") => hooks["tool.call"]($, { tool, ...input }, Object.assign(async () => "ran", { origin: { plugin } }));
  assert.equal(await use("Bash"), "ran");
  await hooks["turn.start"]($, { turnId: "a", text: prompt }, async () => {});
  assert.equal(await use("Read", { file_path: "src/price.ts" }), "ran");
  assert.equal(await use(answer, { ticket }), "ran");
  for (const file_path of [".env", "link.txt", "../private.txt", join(home, "private.txt")]) assert.ok((await use("Read", { file_path })).deny, file_path);
  for (const tool of ["Bash", "Edit", "Write", "Agent", "WebFetch", "mcp__other__tool"]) assert.ok((await use(tool)).deny, tool);
  assert.equal(await use("Bash", {}, "other"), "ran");
  assert.equal(await use("Bash", { agentId: "earlier" }), "ran");
  assert.equal((await hooks[search]($, { query: "price" })).result, "src/price.ts\nsrc/price.ts:1: export const PRICE = 42;");
  await hooks[answer]($, { ticket, answer: "42" });
  assert.ok((await use("Bash")).deny);
  mkdirSync(join(project, "~"));
  writeFileSync(join(project, "~/price.ts"), "decoy");
  for (const file_path of ["~/price.ts", " src/price.ts"]) assert.ok((await use("Read", { file_path })).deny, file_path);
  $.denied.add("src/price.ts");
  assert.equal((await hooks[search]($, { query: "price" })).result, "~/price.ts");
  await hooks["turn.complete"]($, { turnId: "a" }, async () => {});
  assert.equal(await use("Bash"), "ran");
  assert.ok((await hooks[search]($, { query: "price" })).deny);
});

for (const when of ["on arrival", "before delivery"]) test("a running turn refuses an answer message as busy " + when + ", but takes work", async t => {
  for (const mode of ["answer", "work"]) {
    const { $, hooks, arrive, sessionId, local, change, grants } = await setup(t);
    assert.equal((await change(await grants(), { kind: "local", alias: "review" })).ok, true);
    const app = await local.connect(sessionId);
    const { ask, receive } = await arrive({ send: ({ requestId, text, threadId }) => app.send({ requestId, text, threadId, mode }) });
    const start = () => hooks["turn.start"]($, { turnId: "user", text: "Fix the build" }, async () => {});
    if (when === "on arrival") await start();
    const { text } = await receive();
    await start();
    const delivered = text && await hooks["prompt.submit"]($, { origin: { kind: "peer" }, turnId: "user", text }, async () => ({}));
    assert.equal(!!delivered && !delivered.drop, mode === "work");
    assert.equal((await app.get(ask.requestId)).state, mode === "work" ? "queued" : "busy");
    assert.equal(await hooks["tool.call"]($, { tool: "Bash" }, Object.assign(async () => "ran", { origin: { plugin: "engine" } })), "ran");
  }
});

for (const mode of ["answer", "work"]) test("a turn that ends without a reply closes its question at once: " + mode, async t => {
  const f = await shared(t);
  const { ask, ticket, prompt } = await f.ask(mode);
  const end = turnId => f.hooks["turn.complete"](f.$, { turnId }, async () => {});
  await f.hooks["turn.start"](f.$, { turnId: "user", text: "Fix the build" }, async () => {});
  await end("user");
  assert.equal((await f.app.get(ask.requestId)).state, "queued");
  await begin(f, "a", prompt);
  await end("a");
  assert.equal((await f.app.get(ask.requestId)).state, "refused");
  assert.ok((await f.hooks[answer](f.$, { ticket, answer: "Late" })).deny);
});

for (const how of ["cancelled", "stopped"]) test("a held question that closed never starts a turn, and would still be locked: " + how, async t => {
  const f = await shared(t);
  const { ask, prompt } = await f.ask();
  if (how === "cancelled") assert.equal((await f.app.cancel(ask.requestId)).state, "cancelled");
  else assert.equal((await f.change(await f.grants(), { kind: "off" })).ok, true);
  assert.ok((await begin(f, "a", prompt)).drop);
  await f.hooks["turn.start"](f.$, { turnId: "a", text: "Hello\n" + prompt }, async () => {});
  assert.ok((await bash(f)).deny);
  await f.hooks["turn.start"](f.$, { turnId: "b", text: "Hello" }, async () => {});
  assert.equal(await bash(f), "ran");
});

for (const own of [false, true]) test(own ? "a lock left without a turn doesn't reach the person's own turn" : "an answer message second in a batch keeps its lock", async t => {
  const f = await shared(t);
  const { prompt } = await f.ask();
  const submit = (kind, text) => f.hooks["prompt.submit"](f.$, { origin: { kind }, text }, async e => e);
  await submit("peer", prompt);
  if (own) await submit("composer", "FYI");
  await f.hooks["turn.start"](f.$, { turnId: "a", text: "FYI" }, async () => {});
  if (own) assert.equal(await bash(f), "ran");
  else assert.ok((await bash(f)).deny);
});

test("a closed question submitted with an open one sends the open one back as busy", async t => {
  const f = await shared(t);
  const { ask, ticket, prompt } = await f.ask();
  for (const text of [prompt.replace(ticket, randomUUID()), prompt]) assert.ok((await f.hooks["prompt.submit"](f.$, { origin: { kind: "peer" }, text }, async e => e)).drop);
  assert.equal((await f.app.get(ask.requestId)).state, "busy");
});

// The next call of this helper operation fails, or waits for `gate`.
function interrupt({ $ }, op, gate) {
  const { run } = $.process;
  let left = 1;
  $.process.run = async (argv, options) => {
    const result = run(argv, options);
    if (argv.at(-1) !== "control" || JSON.parse(options.stdin).data.op !== op || !left--) return result;
    left = 0;
    await gate;
    return gate ? result : { ...result, exitCode: 1 };
  };
}
// Fails before the session's server hears it.
function lose({ $ }, op) {
  const { run } = $.process;
  let lost = false;
  $.process.run = (argv, options) => {
    if (!lost && argv.at(-1) === "control" && JSON.parse(options.stdin).data.op === op) { lost = true; return { exitCode: 1, stdout: "" }; }
    return run(argv, options);
  };
}
const complete = ({ $, hooks }, turnId) => hooks["turn.complete"]($, { turnId }, async () => {});
const typing = ({ $, hooks }, turnId) => hooks["prompt.submit"]($, { origin: { kind: "composer" }, turnId, text: "Run the tests" }, async e => e);

test("a reply whose result is lost isn't sent twice", async t => {
  const f = await shared(t);
  const { ask, ticket, prompt } = await f.ask();
  interrupt(f, "answer");
  await begin(f, "a", prompt);
  assert.match((await f.hooks[answer](f.$, { ticket, answer: "Ready" })).deny, /unconfirmed/);
  assert.ok((await f.hooks[answer](f.$, { ticket, answer: "Ready" })).deny);
  await complete(f, "a");
  assert.equal((await f.app.get(ask.requestId)).state, "answered");
});

for (const [op, state] of [["answer", "refused"], ["busy", "busy"]]) test("a lost close is sent again: " + op, async t => {
  const f = await shared(t);
  const { ask, prompt } = await f.ask();
  f.$.turn = { abort: ({ turnId }) => complete(f, turnId) };
  await begin(f, "a", prompt);
  lose(f, op);
  await (op === "busy" ? typing : complete)(f, "a");
  assert.equal((await f.app.get(ask.requestId)).state, state);
});

test("a failed identify frees the app, but not work that already started", async t => {
  const f = await shared(t);
  const requestId = randomUUID();
  const { receive } = await f.arrive({ send: () => f.app.send({ requestId, text: "Synthetic question", threadId: "thread", mode: "work" }) });
  interrupt(f, "identify");
  assert.ok((await receive()).consumed);
  assert.equal((await f.app.get(requestId)).state, "busy");
  assert.equal((await f.change(await f.grants(), { kind: "off" })).ok, true);
  assert.equal((await f.change(await f.grants(), { kind: "local", alias: "review" })).ok, true);
  const app = await f.local.connect(f.sessionId), id = randomUUID();
  const again = await f.arrive({ send: () => app.send({ requestId: id, text: "Synthetic question", threadId: "thread", mode: "work" }) });
  await begin(f, "a", (await again.receive()).text);
  interrupt(f, "identify");
  assert.ok((await again.receive()).consumed);
  assert.equal((await app.get(id)).state, "queued");
});

test("a late answer about an old question leaves the new one alone", async t => {
  const f = await shared(t);
  const old = await f.ask();
  let open;
  interrupt(f, "enter", new Promise(resolve => { open = resolve; }));
  const late = begin(f, "a", old.prompt);
  assert.equal((await f.change(await f.grants(), { kind: "off" })).ok, true);
  assert.equal((await f.change(await f.grants(), { kind: "local", alias: "review" })).ok, true);
  const app = await f.local.connect(f.sessionId);
  const { ask, ticket, prompt } = await f.question({ send: ({ requestId, text, threadId }) => app.send({ requestId, text, threadId, mode: "work" }) });
  await begin(f, "b", prompt);
  open();
  assert.ok((await late).drop);
  assert.equal((await f.hooks[answer](f.$, { ticket, answer: "Done" })).result, "Reply sent.");
  assert.equal((await app.get(ask.requestId)).state, "answered");
});

for (const slow of [false, true]) test("an app's question waits behind words the person typed" + (slow ? ", even if its check is slow" : ""), async t => {
  const f = await shared(t);
  const { ask, prompt } = await f.ask();
  const timers = [];
  f.$.clock.after = (_, fn) => { timers.push(fn); return { cancel() {} }; };
  await f.hooks["turn.start"](f.$, { turnId: "user", text: "Fix the build" }, async () => {});
  await typing(f, "user");
  await complete(f, "user");
  let open;
  if (slow) interrupt(f, "enter", new Promise(resolve => { open = resolve; }));
  const submitted = begin(f, "a", prompt);
  if (slow) { for (const fire of timers) fire(); open(); }
  assert.ok((await submitted).drop);
  assert.equal((await f.app.get(ask.requestId)).state, "busy");
});

test("a question its submit dropped after entering never reached Claude", async t => {
  const f = await shared(t);
  const { ask, prompt } = await f.ask();
  assert.equal((await f.hooks["prompt.submit"](f.$, { origin: { kind: "peer" }, text: prompt }, async () => ({ drop: "Held" }))).drop, "Held");
  const { state, entered } = await f.app.get(ask.requestId);
  assert.deepEqual({ state, entered }, { state: "busy", entered: false });
});

test("typed words stop blocking apps once they were read, however the turns end", async t => {
  const f = await shared(t);
  const { ask, prompt } = await f.ask();
  const timers = [];
  f.$.clock.after = (_, fn) => { timers.push(fn); return { cancel() {} }; };
  for (const turnId of ["one", "two"]) {
    await f.hooks["turn.start"](f.$, { turnId, text: "Fix the build" }, async () => {});
    if (turnId === "one") await typing(f, turnId);
    await complete(f, turnId);
  }
  assert.equal(timers.length, 2);
  timers[0]();
  timers[1]();
  assert.equal((await begin(f, "a", prompt)).drop, undefined);
  assert.equal((await f.app.get(ask.requestId)).state, "queued");
  // Typing into the answer turn starts the same wait.
  f.$.turn = { abort: ({ turnId }) => complete(f, turnId) };
  await typing(f, "a");
  assert.equal(timers.length, 3);
});

for (const kind of ["composer", "bridge"]) test("the person typing ends an answer turn and frees the app: " + kind, async t => {
  const f = await shared(t);
  const { $, hooks } = f;
  const { ask, ticket, prompt } = await f.ask();
  const aborted = [];
  $.turn = { abort: async ({ turnId }) => {
    // Claude Code also stops the helper calls still running here.
    assert.equal((await f.app.get(ask.requestId)).state, "busy");
    aborted.push(turnId);
    await hooks["turn.complete"]($, { turnId }, async () => {}); } };
  const type = wait => hooks["prompt.submit"]($, { origin: { kind }, turnId: "a", text: "Run the tests", wait }, async e => e);
  await begin(f, "a", prompt);
  await type(true);
  assert.deepEqual(aborted, []);
  assert.equal((await type(false)).text, "Run the tests");
  assert.deepEqual(aborted, ["a"]);
  const { state, entered } = await f.app.get(ask.requestId);
  assert.deepEqual({ state, entered }, { state: "busy", entered: true });
  assert.equal(await bash(f), "ran");
  assert.ok((await hooks[answer]($, { ticket, answer: "Late" })).deny);
});
