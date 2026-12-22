import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import { build } from "esbuild";
import { call, pathFor } from "../src/channel/wire.ts";
import { serve } from "../src/channel/server.ts";
import { localSessions } from "../src/channel/local.ts";
import { endpoint } from "../src/platform/ipc.ts";

const root = join(import.meta.dirname, "..");
const cli = join(root, "dist/channel.mjs");
const helper = join(root, "skills/relay-message/scripts/message.mjs");
const bundle = await build({ entryPoints: [join(root, "hooks/channel.ts")], bundle: true, format: "esm", write: false });
const source = "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64");
const read = "mcp__shipgang__read_question";
const answer = "mcp__shipgang__submit_answer";
const delay = (ms, fn) => { const timer = setTimeout(fn, ms); return { cancel: () => clearTimeout(timer) }; };

async function setup(t, parent) {
  const home = parent?.home ?? mkdtempSync(join(realpathSync("/tmp"), "acb-"));
  const env = { HOME: home, PATH: home };
  const sessionId = randomUUID();
  const path = join(home, "in" + sessionId.slice(0, 8));
  const server = createServer();
  const children = [];
  const prompts = [];
  const hooks = {};
  const tools = [{ name: "AskUserQuestion", mcp: false }];
  const { channelCommand, endChannel, channelHooks, grants, updateGrant, scheduleLocal } = await import(source + "#" + sessionId);
  channelHooks((event, ...args) => {
    hooks[event === "tool.run" ? args[0].tool : event] = args.at(-1);
    return { catch() {} };
  });
  const saved = new Map();
  const row = key => saved.get(key) ?? { value: undefined, version: 0 };
  const store = parent?.$.store ?? {
    get: async (key, options) => options ? row(key) : row(key).value,
    set: async (key, value, options) => {
      const { version } = row(key);
      if (options && version !== options.ifVersion) return { isSet: false };
      saved.set(key, { value, version: version + 1 }); return { isSet: true };
    },
    delete: async (key, options) => { if (!options || row(key).version === options.ifVersion) saved.delete(key); },
  };
  const state = new Map([["mode", "default"]]);
  const $ = {
    store, state: { get: async ref => ({ value: state.get(ref.key) }), set: async (ref, value) => { state.set(ref.key, value); return { isSet: true }; } },
    plugin: { root }, env: { get: async () => path }, session: { id: async () => sessionId, info: async () => ({ isHosted: false }) },
    clock: { now: Date.now, after: delay },
    tool: {
      register: async spec => {
        const tool = "mcp__shipgang__" + spec.name;
        tools.push({ name: tool, registeredBy: { plugin: "shipgang@fixture" } });
        return { tool };
      }, list: async () => tools,
    },
    process: {
      spawn({ argv, input }) {
        const child = spawn(process.execPath, argv.slice(1), { env });
        children.push(child);
        child.stdin.end(input);
        const chunks = child.stdout[Symbol.asyncIterator]();
        return {
          [Symbol.asyncIterator]() { return this; },
          next: async () => {
            const { done, value } = await chunks.next();
            return done ? { done } : { done, value: { stream: "stdout", text: value.toString() } };
          },
          async return() { child.kill(); },
        };
      },
      run(argv, { stdin }) {
        const { stdout, status } = spawnSync(process.execPath, argv.slice(1), { env, encoding: "utf8", input: stdin, timeout: 3500 });
        return { exitCode: status, stdout };
      },
    },
    ui: { invalidate() {}, toast() {}, ask: async (prompt, choices) => { prompts.push(prompt); return choices.options[1]; } },
  };
  server.listen(path);
  await once(server, "listening");
  chmodSync(path, 0o600);
  const cleanup = parent?.cleanup ?? [];
  if (!parent) t.after(async () => {
    try { await Promise.all(cleanup.map(close => close())); }
    finally { rmSync(home, { recursive: true, force: true }); }
  });
  cleanup.push(async () => {
    await endChannel($).catch(() => {});
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode) return;
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }));
    await new Promise(resolve => server.close(resolve));
  });
  // Replace only the host executable. The bundled FIFO helper and both local transports are real.
  writeFileSync(join(home, "claude"), "#!" + process.execPath + "\n" +
    `const helper = ${JSON.stringify(helper)};
    const run = (action, id) => JSON.parse(require('node:child_process').execFileSync(process.execPath, [helper, action, id]));
    const wake = run('read', process.env.SHIPGANG_HANDOFF);
    const target = run('check', wake.address);
    require('node:net').connect(target.socketPath).end(wake.text);
    console.log('shipgang-relay: ' + wake.receipt + ':queued');`, { mode: 0o700 });
  async function client(app) {
    const child = spawn(process.execPath, [cli, "client", app, "review"], { env });
    children.push(child);
    const rows = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const send = async message => {
      if (message) child.stdin.write(JSON.stringify(message) + "\n");
      return JSON.parse((await rows.next()).value);
    };
    const info = await send();
    assert.ok(info.pair.startsWith("/shipgang "));
    const pair = info.pair.slice("/shipgang ".length);
    return { pair, send, info };
  }
  async function question(client, simple = false, to = "@review") {
    const received = once(server, "connection", { signal: AbortSignal.timeout(7000) });
    const ask = { op: "ask", to, text: "Synthetic question", requestId: randomUUID(), threadId: "thread" };
    const receipt = client.send(ask);
    if (!simple) assert.equal((await receipt).state, "pending");
    const [socket] = await received;
    let wake = "";
    for await (const data of socket) wake += data;
    assert.match(wake, /^ShipGang question v1: [a-f0-9-]{36}$/);
    const text = '<cross-session-message from="fixture">\n' + wake + '\n</cross-session-message>';
    const receive = () => hooks["session.receive"]($, { origin: { kind: "peer" }, text }, async e => e);
    const envelope = await receive();
    assert.ok(!envelope.text.includes(ask.text));
    assert.ok(envelope.text.endsWith("</cross-session-message>"));
    assert.ok((await receive()).consumed);
    const ticket = envelope.text.match(/ticket=([0-9a-f-]+)/)[1];
    return { ticket, ask, receipt };
  }
  const discover = () => JSON.parse($.process.run(["node", cli, "discover"], {}).stdout).offers;
  async function start() {
    let task;
    $.clock.after = (_, fn) => { task = fn; };
    scheduleLocal($);
    $.clock.after = delay;
    await task();
  }
  return { $, hooks, start, cleanup, prompts, home, client, question, sessionId, children, local: localSessions(join(home, ".shipgang-v1")), grants: () => grants($), discover,
    change: (view, choice) => updateGrant($, view, choice), run: args => channelCommand($, args), end: () => endChannel($) };
}

function check({ $, hooks }, tool, input, overrides = {}, verdict = { decision: "ask" }, origin = { plugin: "engine", tier: "core" }) {
  const next = Object.assign(async () => verdict, { origin });
  return hooks["tool.check"]($, { tool, input, approver: "person", tool_use_id: randomUUID(), ...overrides }, next);
}

test("UI pairing covers only a live ticket's read and draft, and never overrides policy", async t => {
  const f = await setup(t);
  const { $, client, grants, change, discover, question, hooks } = f;
  const app = await client("demo");
  assert.equal((await change(await grants(), discover()[0])).ok, true);
  await app.send({ op: "session" });
  const { ticket } = await question(app);
  const args = { ticket }, draft = { ticket, answer: "Synthetic answer" };
  for (const extra of [{ rule: read }, { hook: "PreToolUse" }, { setting: "policy" }, { plugin: "other" }, { ceiling: "ask" }]) {
    const policy = { decision: "ask", ...extra };
    assert.deepEqual(await check(f, read, args, {}, policy), policy);
  }
  for (const decision of ["allow", "deny"]) {
    const policy = { decision, reason: "existing policy" };
    assert.deepEqual(await check(f, read, args, {}, policy), policy);
  }
  for (const extra of [{ agentId: "other" }, { tool_use_id: undefined }, { approver: "host" }, { approver: undefined },
    { ceiling: "ask" }, { ceiling: "deny" }, { isCeilingUnread: true }, { op: "fs.read" }]) {
    assert.equal((await check(f, read, args, extra)).decision, "ask");
  }
  assert.equal((await check(f, read, args, {}, undefined, { plugin: "other", tier: "user" })).decision, "ask");
  assert.equal((await check(f, read, { ticket: randomUUID() })).decision, "ask");
  assert.equal((await check(f, read, draft)).decision, "ask");
  assert.equal((await check(f, answer, draft)).decision, "ask");
  const list = $.tool.list;
  $.tool.list = async () => [{ name: read, registeredBy: { plugin: "other" } }];
  assert.equal((await check(f, read, args)).decision, "ask");
  $.tool.list = list;
  for (const value of ["auto", "acceptEdits", "plan", "bypassPermissions", "dontAsk", undefined]) {
    $.state.get = async () => ({ value });
    assert.equal((await check(f, read, args)).decision, "ask");
  }
  $.state.get = async () => ({ value: "default" });
  $.clock.now = () => Date.now() + 301_000;
  assert.equal((await check(f, read, args)).decision, "ask");
  $.clock.now = Date.now;
  assert.equal((await check(f, read, args)).decision, "allow");
  assert.match((await hooks[read]($, args)).result, /Synthetic question/);
  assert.equal((await check(f, read, args)).decision, "ask");
  assert.equal((await check(f, answer, { ...draft, to: "other" })).decision, "ask");
  assert.equal((await check(f, answer, draft)).decision, "allow");
  assert.equal((await check(f, "Bash", draft)).decision, "ask");
  let review;
  $.ui.ask = async (_, dialog) => { review = dialog; return "changed wording"; };
  assert.equal((await hooks[answer]($, draft)).result, "No reply released.");
  assert.deepEqual(review, { header: "ShipGang", options: ["Keep private", "Send reply"] });
  assert.equal((await check(f, answer, draft)).decision, "ask");
});

test("manual pairing keeps normal tool prompts and missing reply UI prevents sharing", async t => {
  const f = await setup(t);
  const { $, client, question, run, local } = f;
  const app = await client("manual");
  const list = $.tool.list;
  $.tool.list = async () => (await list()).filter(tool => tool.name !== "AskUserQuestion");
  assert.match(await run(app.pair), /AskUserQuestion/);
  assert.deepEqual(await local.list(), []);
  $.tool.list = list;
  assert.match(await run(app.pair), /Paired/);
  await app.send({ op: "session" });
  const { ticket } = await question(app);
  assert.equal((await check(f, read, { ticket })).decision, "ask");
});


const persistent = { kind: "local", alias: "desk", remember: true };
const stopAll = { kind: "all-off" };

for (const failure of ["missing relay executable", "blocked sender slot"]) test(failure + " refuses the question promptly and releases the only slot", async t => {
  const a = await setup(t);
  assert.equal((await a.change(await a.grants(), persistent)).ok, true);
  if (failure === "blocked sender slot") writeFileSync(join(a.home, ".shipgang-v1", "sender-0"), "blocked");
  else renameSync(join(a.home, "claude"), join(a.home, "disabled"));
  const result = spawnSync(process.execPath, [join(root, "skills/live-chat/scripts/live.mjs"), "claude", a.sessionId], {
    env: { HOME: a.home, PATH: a.home }, input: "Is it ready?", encoding: "utf8", timeout: 4000,
  });
  assert.equal(result.status, 0, result.error?.message);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.state, "refused");
  assert.match(receipt.warning, /could not be delivered/);
  const client = await a.local.connect(a.sessionId);
  assert.deepEqual(await client.ask("Another question"), { error: "rate_limited" });
});

test("a live helper with a PID invisible in this namespace keeps its sockets and registration", async t => {
  const a = await setup(t), next = await setup(t, a);
  assert.equal((await a.change(await a.grants(), persistent)).ok, true);
  const dir = join(a.home, ".shipgang-v1");
  const { pid, status } = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(status, 0);
  const markers = readdirSync(dir).filter(name => name.startsWith("owner!"));
  assert.equal(markers.length, 3);
  for (const name of markers) renameSync(join(dir, name), join(dir, name.replace(/^owner!\d+!/, "owner!" + pid + "!")));
  await next.start();
  assert.equal((await a.local.connect(a.sessionId)).sessionId, a.sessionId);
  assert.equal(readdirSync(dir).filter(name => name.startsWith("owner!" + pid + "!")).length, 3);
});

test("a new Local session reclaims only the killed helper’s sockets and registration", async t => {
  const a = await setup(t), live = await setup(t, a), next = await setup(t, a);
  assert.equal((await a.change(await a.grants(), persistent)).ok, true);
  const dir = join(a.home, ".shipgang-v1");
  const sockets = () => readdirSync(dir).filter(name => name.endsWith(".sock"));
  const old = sockets();
  assert.equal(old.length, 2);
  await live.start();
  const exited = once(a.children[0], "exit");
  a.children[0].kill("SIGKILL");
  await exited;
  await next.start();
  const rows = JSON.parse(readFileSync(join(dir, "endpoints.json"), "utf8"));
  assert.deepEqual(rows.map(r => r.sessionId).sort(), [live.sessionId, next.sessionId].sort());
  assert.equal(sockets().length, 4);
  assert.ok(old.every(name => !sockets().includes(name)));
  assert.equal((await live.local.connect(live.sessionId)).sessionId, live.sessionId);
});

test("Local consent covers new sessions; Stop here survives reload, Paired stays private and Stop all retires idle children", async t => {
  const first = await setup(t), next = await setup(t, first), paired = await setup(t, first);
  await first.start();
  assert.equal(first.children.length, 0);
  assert.equal((await first.change(await first.grants(), persistent)).ok, true);
  await next.start();
  assert.equal((await next.grants()).alias, "session-" + next.sessionId.slice(0, 8));
  assert.equal((await first.local.list()).length, 2);
  assert.equal((await first.change(await first.grants(), { kind: "off" })).ok, true);
  await first.start();
  assert.equal((await first.grants()).local, false);
  assert.equal((await first.grants()).pref.automatic, true);
  const app = await paired.client("demo");
  assert.match(await paired.run(app.pair), /Paired/);
  await paired.start();
  assert.equal((await paired.grants()).local, false);
  const client = await first.local.connect(next.sessionId);
  const exited = once(next.children[0], "exit", { signal: AbortSignal.timeout(12500) });
  assert.equal((await paired.change(await paired.grants(), stopAll)).ok, true);
  await assert.rejects(client.ask("stopped"));
  await exited;
  assert.deepEqual(await first.local.list(), []);
  assert.equal((await next.grants()).local, false);
  assert.equal((await app.send({ op: "session" })).sessionId, paired.sessionId);
  await next.start();
  assert.equal(next.children.length, 1);
  assert.equal((await first.grants()).pref.automatic, false);
  assert.equal((await first.change(await first.grants(), persistent)).ok, true);
  await paired.end();
  await paired.start();
  assert.equal((await paired.grants()).local, false);
  await next.start();
  assert.equal((await next.grants()).local, true);
  await assert.rejects(client.ask("old client"));
});

test("Stop all in another terminal invalidates an open review, including manual Local", async t => {
  const first = await setup(t), other = await setup(t, first);
  assert.equal((await other.change(await other.grants(), { ...persistent, remember: false })).ok, true);
  assert.equal((await first.change(await first.grants(), persistent)).ok, true);
  const client = await first.local.connect(other.sessionId);
  const { ticket, receipt } = await other.question({ send: ({ text }) => client.ask(text) }, true);
  assert.match((await other.hooks[read](other.$, { ticket })).result, /Synthetic/);
  other.$.ui.ask = async () => {
    assert.equal((await first.change(await first.grants(), stopAll)).ok, true);
    return "Send reply";
  };
  assert.ok((await other.hooks[answer](other.$, { ticket, answer: "Private draft" })).deny);
  const outcome = await receipt;
  assert.equal(outcome.answer, undefined);
  assert.equal(outcome.state, "unknown");
});

test("Stop all during preflight and stale UI snapshots cannot resurrect Local", async t => {
  const a = await setup(t), b = await setup(t, a), c = await setup(t, a);
  assert.equal((await a.change(await a.grants(), persistent)).ok, true);
  const old = await c.grants();
  const list = b.$.tool.list;
  let stopped = false;
  b.$.tool.list = async () => {
    if (!stopped) {
      stopped = true;
      assert.equal((await a.change(await a.grants(), stopAll)).ok, true);
    }
    return list();
  };
  await b.start();
  assert.equal(stopped, true);
  assert.equal(b.children.length, 0);
  assert.equal((await c.change(old, persistent)).ok, false);
  assert.equal((await c.grants()).pref.automatic, false);
  assert.equal((await c.change(await c.grants(), persistent)).ok, true);
  await assert.rejects(serve(join(a.home, ".shipgang-v1"), helper, { key: randomUUID(), sessionId: b.sessionId,
    socketPath: await b.$.env.get(), alias: "bad", access: "local", epoch: old.pref.epoch }), /changed/);
});

test("Failed consent CAS closes the provisional channel and failed automatic checks never fall back", async t => {
  const a = await setup(t), b = await setup(t, a);
  const save = a.$.store.set;
  let refused = false;
  a.$.store.set = async () => {
    await assert.rejects(a.local.connect(a.sessionId));
    refused = true;
    return { isSet: false };
  };
  assert.equal((await a.change(await a.grants(), persistent)).ok, false);
  assert.deepEqual(await a.local.list(), []);
  assert.equal(refused, true);
  a.$.store.set = save;
  assert.equal((await a.change(await a.grants(), persistent)).ok, true);
  for (const info of [{ isHosted: true }, {}, { isHosted: false, isWorkspaceRemote: true }]) {
    b.$.session.info = async () => info;
    await b.start();
  }
  assert.equal((await b.$.tool.list()).length, 1);
  b.$.session.info = async () => ({ isHosted: false });
  const list = b.$.tool.list;
  b.$.tool.list = async () => (await list()).filter(t => t.name !== "AskUserQuestion");
  await b.start();
  assert.equal(b.children.length, 0);
  assert.equal((await b.grants()).local, false);
  assert.equal((await b.grants()).pref.automatic, true);
});

test("duplicate aliases require an exact shared session ID", async t => {
  const { sessionId, local, change, grants, home } = await setup(t);
  assert.equal((await change(await grants(), { kind: "local", alias: "work" })).ok, true);
  const socketPath = join(home, "second");
  const inbox = createServer();
  inbox.listen(socketPath);
  await once(inbox, "listening");
  chmodSync(socketPath, 0o600);
  const secondId = randomUUID();
  const second = await serve(join(home, ".shipgang-v1"), helper, {
    key: randomUUID(), socketPath, sessionId: secondId, alias: "work", access: "local", epoch: (await grants()).pref.epoch,
  });
  try {
    await assert.rejects(local.connect("work"), /Ambiguous/);
    assert.equal((await local.connect(sessionId)).sessionId, sessionId);
    assert.equal((await local.connect(secondId)).sessionId, secondId);
  } finally { await second.close(); inbox.close(); }
});

test("local is opt-in, connects by name or UUID, and a second client cannot consume a reviewed reply", async t => {
  const { $, hooks, prompts, question, sessionId, local, change, grants, run, client } = await setup(t);
  assert.deepEqual(await local.list(), []);
  const old = await grants();
  assert.equal((await change(old, { kind: "local", alias: "review" })).ok, true);
  assert.deepEqual(await local.list(), [{ alias: "review", sessionId }]);
  assert.equal((await change(old, { kind: "off" })).ok, false);
  assert.match(await run((await client("demo")).pair), /Stop local sharing/);
  await assert.rejects(local.connect("rev"), /not found/);
  const first = await local.connect("review"), other = await local.connect(sessionId);
  const { ask, ticket } = await question({ send: ({ requestId, text, threadId }) => first.send({ requestId, text, threadId }) });
  assert.deepEqual(await other.cancel(ask.requestId), { error: "unavailable" });
  assert.match((await hooks[read]($, { ticket })).result, /Synthetic question/);
  assert.equal((await hooks[answer]($, { ticket, answer: "Ready" })).result, "Reply released.");
  assert.match(prompts[0], /local app .unverified./);
  assert.equal((await first.wait(ask.requestId)).answer, "Ready");
  assert.deepEqual(await other.get(ask.requestId), { error: "unavailable" });
  assert.equal((await change(await grants(), { kind: "off" })).ok, true);
  assert.deepEqual(await local.list(), []);
  await assert.rejects(first.get(ask.requestId));
});

test("auto reply skips the dialog only for marked questions, survives reload, and ends with Stop all or Stop here", async t => {
  const { $, hooks, prompts, question, sessionId, local, change, grants, start, end } = await setup(t);
  const on = { kind: "auto-reply", on: true };
  assert.equal((await change(await grants(), on)).ok, false);
  assert.equal((await change(await grants(), persistent)).ok, true);
  const first = await local.connect(sessionId);
  assert.equal(await first.release(), "manual");
  assert.equal((await change(await grants(), on)).ok, true);
  assert.equal(await first.release(), "auto");
  const send = (client, release) => ({ send: ({ requestId, text, threadId }) => client.send({ requestId, text, threadId, release }) });
  const marked = await question(send(first, "auto"));
  await hooks[read]($, { ticket: marked.ticket });
  assert.equal((await hooks[answer]($, { ticket: marked.ticket, answer: "Ready" })).result, "Reply released without review.");
  const { answer: text, release } = await first.wait(marked.ask.requestId);
  assert.deepEqual({ text, release }, { text: "Ready", release: "auto" });
  assert.equal(prompts.length, 0);
  assert.equal((await grants()).sent, 1);

  await end();
  await start();
  assert.equal((await grants()).auto, true);
  const next = await local.connect(sessionId);
  const plain = await question(send(next));
  await hooks[read]($, { ticket: plain.ticket });
  await hooks[answer]($, { ticket: plain.ticket, answer: "Checked" });
  assert.equal(prompts.length, 1);
  assert.equal((await next.wait(plain.ask.requestId)).release, "manual");

  assert.equal((await change(await grants(), stopAll)).ok, true);
  assert.equal((await change(await grants(), persistent)).ok, true);
  assert.equal((await grants()).auto, false);
  assert.equal((await change(await grants(), on)).ok, true);
  assert.equal((await change(await grants(), { kind: "off" })).ok, true);
  assert.equal((await change(await grants(), persistent)).ok, true);
  await end();
  await start();
  assert.equal((await grants()).auto, false);
});

test("live-chat CLI finds Claude Local and waits for a reviewed answer", async t => {
  const { $, home, sessionId, hooks, change, grants, question } = await setup(t);
  const live = join(root, "skills/live-chat/scripts/live.mjs");
  const env = { HOME: home };
  const list = () => JSON.parse(spawnSync(process.execPath, [live, "claude-list"], { env, encoding: "utf8" }).stdout);
  assert.deepEqual(list(), { local: [] });
  assert.equal((await change(await grants(), { kind: "local", alias: "review" })).ok, true);
  assert.deepEqual(list(), { local: [{ alias: "review", sessionId }] });
  const { ticket, receipt } = await question({ send: async ({ text }) => {
    const child = spawn(process.execPath, [live, "claude", sessionId], { env, timeout: 10_000 });
    child.stdin.end(text);
    let output = "";
    for await (const chunk of child.stdout) output += chunk;
    return JSON.parse(output);
  } }, true);
  assert.match((await hooks[read]($, { ticket })).result, /Synthetic question/);
  assert.equal((await hooks[answer]($, { ticket, answer: "Ready" })).result, "Reply released.");
  assert.equal((await receipt).text, "Ready");
});

test("local simple ask waits for review, even after a crash and fresh opt-in", async t => {
  const { $, hooks, question, local, change, grants, children } = await setup(t);
  const share = { kind: "local", alias: "review" };
  assert.equal((await change(await grants(), share)).ok, true);
  const old = await local.connect("review");
  const exited = once(children[0], "exit");
  children[0].kill("SIGKILL");
  await exited;
  await new Promise(r => setImmediate(r));
  assert.equal((await change(await grants(), share)).ok, true);
  await assert.rejects(old.ask("Stale client"));
  const current = await local.connect("@review");
  const { ticket, receipt } = await question({ send: ({ text }) => current.ask(text) }, true);
  assert.match((await hooks[read]($, { ticket })).result, /Synthetic question/);
  await hooks[answer]($, { ticket, answer: "Reviewed" });
  assert.equal((await receipt).answer, "Reviewed");
});

test("optional auth is enforced by the paired backend, not sent to Claude", async t => {
  const { $, hooks, prompts, home, children, run, question } = await setup(t);
  const program = `
    import { createChannel } from "./dist/channel.mjs";
    import { createInterface } from "node:readline";
    const channel = createChannel("private", "review");
    console.log(channel.pair);
    await createInterface({ input: process.stdin })[Symbol.asyncIterator]().next();
    await channel.session();
    const ask = channel.withAuth(async (context, target) => context === "fixture-permit" && target.alias === "review");
    console.log(JSON.stringify(await ask("no", "Not permitted")));
    console.log(JSON.stringify(await ask("fixture-permit", "Synthetic question")));
    process.exit(0);
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", program], { cwd: root, env: { HOME: home } });
  children.push(child);
  const rows = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  assert.match(await run((await rows.next()).value.slice("/shipgang ".length)), /Paired/);
  const { ticket, receipt } = await question({ send: async () => {
    child.stdin.end("ready\n");
    assert.deepEqual(JSON.parse((await rows.next()).value), { error: "denied" });
    return JSON.parse((await rows.next()).value);
  } }, true);
  const text = (await hooks[read]($, { ticket })).result;
  assert.match(text, /Synthetic question/);
  assert.doesNotMatch(text, /fixture-permit|Not permitted/);
  await hooks[answer]($, { ticket, answer: "Reviewed" });
  assert.equal(prompts.length, 1);
  assert.equal((await receipt).answer, "Reviewed");
});

test("paired sessions are not locally discoverable and cannot be widened", async t => {
  const { client, run, grants, change, local, sessionId } = await setup(t);
  assert.match(await run((await client("demo")).pair), /Paired/);
  assert.deepEqual(await local.list(), []);
  await assert.rejects(local.connect(sessionId), /not found/);
  assert.equal((await change(await grants(), { kind: "local", alias: "review" })).ok, false);
  assert.deepEqual(await local.list(), []);
});

test("a delayed tool readiness check cannot grant after the terminal has reported timeout", async t => {
  const { $, grants, change, discover, client } = await setup(t);
  await client("late");
  const offer = discover()[0];
  const view = await grants();
  let resolve;
  const late = new Promise(r => { resolve = r; });
  $.tool.list = () => late;
  $.clock.after = (_, fn) => delay(10, fn);
  assert.match((await change(view, offer)).message, /timed out/);
  resolve([read, answer].map(name => ({ name, registeredBy: { plugin: "shipgang" } })));
  await new Promise(r => setImmediate(r));
  assert.deepEqual((await grants()).apps, []);
  assert.deepEqual(discover(), [offer]);
});

test("app pane: review one exact live request, stale snapshots cannot grant or revoke", async t => {
  const { grants, discover, client, change, sessionId } = await setup(t);
  const demo = await client("demo"), other = await client("other");
  const all = discover();
  const offer = all.find(o => o.app === "demo");
  assert.equal(all.length, 2);
  assert.equal(demo.info.match, offer.code.toUpperCase().slice(0, 12).match(/.{4}/g).join("-"));
  const empty = await grants();
  assert.deepEqual(empty.apps, []);
  assert.equal((await change({ ...empty, sessionId: randomUUID() }, offer)).ok, false);
  assert.equal((await change(await grants(), { ...offer, expires: Date.now() - 1 })).ok, false);
  assert.equal((await change(await grants(), offer)).ok, true);
  assert.equal((await demo.send({ op: "session" })).sessionId, sessionId);
  assert.equal((await other.send({ op: "session" })).error, "offline");
  const second = discover();
  assert.deepEqual(second.map(o => o.app), ["other"]);
  assert.equal((await change(empty, second[0])).ok, false);
  const first = await grants();
  assert.equal((await change(first, second[0])).ok, true);
  assert.equal((await change(first, "demo")).ok, false);
  assert.deepEqual((await grants()).apps, ["demo", "other"]);
  assert.equal((await change(await grants(), "demo")).ok, true);
  assert.equal((await demo.send({ op: "session" })).error, "offline");
  assert.deepEqual((await grants()).apps, ["other"]);
  assert.equal((await change(await grants(), "other")).ok, true);
  assert.equal((await change(await grants(), offer)).ok, false);
  assert.deepEqual((await grants()).apps, []);
});

for (const decision of ["send", "dismiss", "cancel", "revoke"]) test("paired local round trip: " + decision, async t => {
  const { $, hooks, home, prompts, client, question, sessionId, run, end } = await setup(t);
  const app = await client("demo"), other = await client("other");
  assert.equal((await app.send({ op: "session" })).error, "offline");
  assert.match(await run(app.pair), /Paired demo/);
  assert.match(await run(other.pair), /Paired other/);
  assert.equal((await app.send({ op: "get", requestId: randomUUID() })).error, "select_session");
  const a = await app.send({ op: "session" });
  assert.equal((await app.send({ op: "ask", to: "@wrong", requestId: randomUUID(), threadId: "test", text: "check" })).error, "select_session");
  assert.equal(a.sessionId, sessionId);
  assert.deepEqual(await other.send({ op: "session" }), a);
  assert.ok(a.instanceId);
  assert.deepEqual(await app.send({ op: "ask", to: randomUUID(), requestId: randomUUID(), threadId: "test", text: "wrong target" }),
    { error: "select_session" });
  const path = pathFor(join(home, ".shipgang-v1"), app.pair.split(" ").at(-1));
  await assert.rejects(call(path, endpoint(path), randomUUID(), { op: "session" }));
  const { ticket, ask } = await question(app, false, sessionId);
  const { requestId, threadId } = ask;
  const accepted = await app.send({ op: "get", requestId });
  assert.equal(accepted.requestId, requestId);
  assert.equal(accepted.threadId, threadId);
  assert.equal((await other.send({ op: "get", requestId })).error, "unavailable");
  assert.ok((await hooks[read]($, { ticket, agentId: "other" })).deny);
  assert.ok((await hooks[answer]($, { ticket, answer: "unread" })).deny);
  assert.match((await hooks[read]($, { ticket })).result, /Synthetic question/);
  assert.ok((await hooks[read]($, { ticket })).deny);
  const submit = { ticket, answer: "Synthetic reply" };
  assert.ok((await hooks[answer]($, { ...submit, agentId: "other" })).deny);
  assert.ok((await hooks[answer]($, { ...submit, ticket: randomUUID() })).deny);
  if (decision === "dismiss") $.ui.ask = async () => { throw new Error("dismissed"); };
  if (decision === "cancel") await app.send({ op: "cancel", requestId });
  if (decision === "revoke") $.ui.ask = async (_, labels) => { await run("unshare demo"); return labels.options[1]; };
  const reply = await hooks[answer]($, submit);
  if (decision === "send") assert.equal(reply.result, "Reply released.");
  if (decision === "cancel" || decision === "revoke") assert.ok(reply.deny);
  assert.equal(prompts.length, decision === "send" ? 1 : 0);
  if (decision === "send") {
    assert.match(prompts[0], /Question preview: "Synthetic question"/);
    assert.match(prompts[0], /Reply: "Synthetic reply"/);
  }
  assert.ok((await hooks[answer]($, submit)).deny);
  const outcome = await app.send({ op: "wait", requestId });
  if (decision === "revoke") assert.equal(outcome.error, "offline");
  else {
    assert.equal(outcome.requestId, requestId);
    assert.equal(outcome.threadId, threadId);
    assert.equal(outcome.state, decision === "cancel" ? "cancelled" : decision === "send" ? "answered" : "refused");
  }
  assert.equal(outcome.answer, decision === "send" ? submit.answer : undefined);
  await end();
  assert.equal((await other.send({ op: "session" })).error, "offline");
});
