import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import { build } from "esbuild";
import { localSessions } from "../src/channel/local.ts";

export const root = join(import.meta.dirname, "..");
const cli = join(root, "dist/channel.mjs");
export const helper = join(root, "skills/relay-message/scripts/message.mjs");
const bundle = await build({ entryPoints: [join(root, "hooks/channel.ts")], bundle: true, format: "esm", write: false });
const source = "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64");
export const answer = "mcp__shipgang__submit_answer";
export const search = "mcp__shipgang__search_project";
export const delay = (ms, fn) => { const timer = setTimeout(fn, ms); return { cancel: () => clearTimeout(timer) }; };

export async function setup(t, parent) {
  const home = parent?.home ?? mkdtempSync(join(realpathSync("/tmp"), "acb-"));
  const env = { HOME: home, PATH: home };
  const sessionId = randomUUID();
  const path = join(home, "in" + sessionId.slice(0, 8));
  const server = createServer();
  const children = [];
  const prompts = [], printed = [];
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
    denied: new Set(),
    store, state: { get: async ref => ({ value: state.get(ref.key) }), set: async (ref, value) => { state.set(ref.key, value); return { isSet: true }; } },
    plugin: { root }, env: { get: async () => path }, fs: { stat: async name => ({ realPath: realpathSync(resolve(home, "project", name)) }) },
    session: { id: async () => sessionId, cwd: async () => join(home, "project"), info: async () => ({ isHosted: false }) },
    clock: { now: Date.now, after: delay },
    tool: {
      register: async spec => {
        const tool = "mcp__shipgang__" + spec.name;
        tools.push({ name: tool, registeredBy: { plugin: "shipgang@fixture" } });
        return { tool };
      }, list: async () => tools,
      check: async ({ input }) => ({ decision: $.denied.has(input.file_path.split("/project/")[1]) ? "deny" : "allow" }),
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
    ui: { invalidate() {}, toast() {}, log: line => { printed.push(line); }, ask: async (prompt, choices) => {
      // The host refuses a longer question.
      if (prompt.length > 2000) throw new Error("InputValidationError");
      prompts.push(prompt);
      return choices.options[1];
    } },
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
  async function arrive(client, simple = false, to = "@review") {
    const received = once(server, "connection", { signal: AbortSignal.timeout(7000) });
    const ask = { op: "ask", to, text: "Synthetic question", requestId: randomUUID(), threadId: "thread", waitMs: 1_800_000 };
    const receipt = client.send(ask);
    if (!simple) assert.equal((await receipt).state, "pending");
    const [socket] = await received;
    let wake = "";
    for await (const data of socket) wake += data;
    assert.match(wake, /^ShipGang question v1: [a-f0-9-]{36}$/);
    const text = '<cross-session-message from="fixture">\n' + wake + '\n</cross-session-message>';
    const receive = () => hooks["session.receive"]($, { origin: { kind: "peer" }, text }, async e => e);
    return { ask, receipt, receive };
  }
  async function question(...args) {
    const { ask, receipt, receive } = await arrive(...args);
    const envelope = await receive();
    const [, ticket] = /^<cross-session-message from="fixture">\n<shipgang app="[^"\n]+" thread="[\w-]+" mode="\w+" ticket="([0-9a-f-]+)">\n<message>\nSynthetic question[^<]*\n<\/message>\n<\/shipgang>\n[^<]+\n<\/cross-session-message>$/.exec(envelope.text);
    assert.ok((await receive()).consumed);
    return { ticket, ask, receipt, prompt: envelope.text };
  }
  const discover = () => JSON.parse($.process.run(["node", cli, "discover"], {}).stdout).offers;
  async function start() {
    let task;
    $.clock.after = (_, fn) => { task = fn; };
    scheduleLocal($);
    $.clock.after = delay;
    await task();
  }
  return { $, hooks, start, cleanup, prompts, printed, home, client, arrive, question, sessionId, children, local: localSessions(join(home, ".shipgang-v1")), grants: () => grants($), discover,
    change: (view, choice) => updateGrant($, view, choice), run: args => channelCommand($, args), end: () => endChannel($) };
}

// Claude Code submits a held message, then starts its turn.
export async function begin({ $, hooks }, turnId, text) {
  const start = () => hooks["turn.start"]($, { turnId, text }, async () => {});
  return hooks["prompt.submit"]($, { origin: { kind: "peer" }, text }, async e => { await start(); return e; });
}
export const bash = ({ $, hooks }) => hooks["tool.call"]($, { tool: "Bash" }, Object.assign(async () => "ran", { origin: { plugin: "engine" } }));
export async function shared(t) {
  const f = await setup(t);
  assert.equal((await f.change(await f.grants(), { kind: "local", alias: "review" })).ok, true);
  const app = await f.local.connect(f.sessionId);
  return { ...f, app, ask: (mode, waitMs) => f.question({ send: ({ requestId, text, threadId }) => app.send({ requestId, text, threadId, mode, waitMs }) }) };
}

export function check({ $, hooks }, tool, input, overrides = {}, verdict = { decision: "ask" }, origin = { plugin: "engine", tier: "core" }) {
  const next = Object.assign(async () => verdict, { origin });
  return hooks["tool.check"]($, { tool, input, approver: "person", tool_use_id: randomUUID(), ...overrides }, next);
}
