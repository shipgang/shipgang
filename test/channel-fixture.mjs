import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { execFile, spawn } from "node:child_process";
import { build } from "esbuild";
import { openGang } from "../sdk/src/gang.ts";

export const root = join(import.meta.dirname, "..");
export const helper = join(root, "plugin/skills/relay-message/scripts/message.mjs");
const bundle = await build({ stdin: { contents: 'export * from "./channel.ts"; export * from "./channel-command.ts"; export * from "./channel-take.ts";', resolveDir: join(root, "plugin/hooks"), loader: "ts" },
  bundle: true, format: "esm", write: false });
const source = "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64");
export const answer = "mcp__shipgang__submit_answer";
export const search = "mcp__shipgang__search_project";
export const waitFor = (t, check, timeout = 7000) => t.waitFor(async () => assert.ok(await check()), { timeout });
export const gone = pid => { try { process.kill(pid, 0); return false; } catch { return true; } };
// The background process of this home. Ended as a crash would, every session starts it again.
export const hubPid = home => { try { return JSON.parse(readFileSync(join(home, ".shipgang/v1/hub/hub.json"), "utf8")).pid; } catch {} };
export async function crash(t, home) {
  const pid = hubPid(home);
  process.kill(pid, "SIGKILL");
  await waitFor(t, () => gone(pid));
}
export const delay = (ms, fn) => { const timer = setTimeout(fn, ms); return { cancel: () => clearTimeout(timer) }; };

export async function setup(t, parent, options = {}) {
  const home = parent?.home ?? mkdtempSync(join(realpathSync("/tmp"), "acb-"));
  const env = { HOME: home, PATH: home };
  const sessionId = options.sessionId ?? randomUUID();
  const path = join(home, "in" + randomUUID().slice(0, 8));
  const server = createServer();
  const children = [];
  const requests = new Set();
  let dead = false;
  const hooks = {};
  const tools = [];
  const { channelCommand, endChannel, channelHooks, takeHooks, grants, updateGrant, scheduleLocal, openPairing, answerAppFromBoard, answerRequest, pairRequests, channelHost } = await import(source + "#" + randomUUID());
  // The terminal state the contacts hooks keep: the title the person gave and the project's name.
  const named = { alive: { title: options.title }, projectName: options.projectName ?? "project" };
  const on = (event, ...args) => {
    hooks[event === "tool.run" ? args[0].tool : event] = args.at(-1);
    return { catch() {} };
  };
  channelHooks(on);
  takeHooks(on, named);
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
  // Shared to stand for the same transcript resumed, or open twice.
  const state = options.state ?? new Map([["mode", "default"]]);
  const $ = {
    denied: new Set(),
    store, state: { get: async ref => ({ value: state.get(ref.key) }), set: async (ref, value) => { state.set(ref.key, value); return { isSet: true }; } },
    plugin: { root: join(root, "plugin") }, env: { get: async () => path }, fs: { stat: async name => ({ realPath: realpathSync(resolve(home, "project", name)) }) },
    session: { id: async () => sessionId, repo: async () => null, cwd: async () => join(home, "project"), info: async () => ({ isHosted: false }), redact: async text => text },
    clock: { now: Date.now, after: delay, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) },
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
      run: (argv, { stdin = "", timeoutMs }) => new Promise(resolve => {
        const child = execFile(process.execPath, argv.slice(1), { env, encoding: "utf8", timeout: timeoutMs }, (error, stdout) => resolve({ exitCode: error ? 1 : 0, stdout }));
        children.push(child);
        child.stdin.on("error", () => {}).end(stdin);
      }),
    },
    http: {
      fetch: (url, { method, body, socketPath, timeoutMs }) => new Promise((resolve, reject) => {
        const req = request({ socketPath, path: new URL(url).pathname, method, agent: false, timeout: timeoutMs }, async res => {
          try {
            let text = "";
            for await (const part of res.setEncoding("utf8")) text += part;
            resolve({ status: res.statusCode, ok: res.statusCode === 200, text });
          } catch (error) { reject(error); }
        });
        requests.add(req);
        req.on("error", reject).on("timeout", () => req.destroy(new Error("Timed out"))).on("close", () => requests.delete(req)).end(body);
        if (dead) req.destroy(new Error("Session ended"));
      }),
    },
    ui: { invalidate() {}, toasts: [], toast(text) { this.toasts.push(text); } },
  };
  server.listen(path);
  await once(server, "listening");
  chmodSync(path, 0o600);
  const cleanup = parent?.cleanup ?? [];
  if (!parent) t.after(async () => {
    try { await Promise.all(cleanup.map(close => close())); }
    finally {
      const pid = hubPid(home);
      if (pid && !gone(pid)) { process.kill(pid, "SIGKILL"); await waitFor(t, () => gone(pid)); }
      rmSync(home, { recursive: true, force: true });
    }
  });
  // A wake no test reads would keep the server open.
  server.on("connection", socket => cleanup.push(() => socket.destroy()));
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
  // An app as a developer writes it, with the SDK; codes it was shown land in pairs.
  async function client(app) {
    const pairs = [];
    const gang = await openGang({ name: app, join: false, onPair: info => pairs.push(info) }, home);
    cleanup.push(() => gang.close());
    return Object.assign(gang, { pairs });
  }
  // Starts listening as alias, lets the app ask so it pairs, and allows the request as the person would.
  async function pair(gang, alias = "review") {
    if ((await grants($)).alias !== alias) assert.equal((await updateGrant($, await grants($), { kind: "listen", alias })).ok, true);
    const asked = gang.question(alias, "Pairing check");
    let request;
    for (let i = 0; !request && i < 200; i++) {
      request = (await grants($)).requests.find(r => r.code === gang.pairs.at(-1)?.code);
      if (!request) await new Promise(r => setTimeout(r, 10));
    }
    assert.ok(request, "no pairing request");
    assert.equal(request.code, gang.pairs.at(-1).code);
    const allowed = await updateGrant($, await grants($), { kind: "allow", request });
    await asked;
    return allowed;
  }
  // Sends a question with the SDK; status() reads what came of it.
  async function arrive(gang, { to = "review", asked = "Synthetic question", ...fields } = {}) {
    const received = once(server, "connection", { signal: AbortSignal.timeout(7000) });
    const q = await gang.question(to, asked, { thread: "thread", waitMs: 1_800_000, ...fields });
    await q.send();
    const [socket] = await received;
    let wake = "";
    for await (const data of socket) wake += data;
    assert.match(wake, /^ShipGang question v1: [a-f0-9-]{36}$/);
    const text = '<cross-session-message from="fixture">\n' + wake + '\n</cross-session-message>';
    const receive = () => hooks["session.receive"]($, { origin: { kind: "peer" }, text }, async e => e);
    return { q, receive };
  }
  async function question(...args) {
    const { q, receive } = await arrive(...args);
    const envelope = await receive();
    const [, ticket] = /^<cross-session-message from="fixture">\n<shipgang app="[^"\n]+" thread="[\w-]+" mode="\w+" ticket="([0-9a-f-]+)">\n<message>\n[^<]*\n<\/message>\n<\/shipgang>\n[^<]+\n<\/cross-session-message>$/.exec(envelope.text);
    assert.ok((await receive()).consumed);
    return { ticket, q, prompt: envelope.text };
  }
  async function start() {
    let task;
    $.clock.after = (_, fn) => { task = fn; };
    scheduleLocal($);
    $.clock.after = delay;
    await task();
  }
  const breakOff = () => { for (const req of requests) req.destroy(new Error("Broken off")); };
  // As when its claude is killed: nothing is said, its requests just end.
  const die = () => { dead = true; breakOff(); };
  return { $, hooks, start, die, breakOff, cleanup, home, client, pair, arrive, question, sessionId, children, named, state, grants: () => grants($),
    change: (view, choice) => updateGrant($, view, choice), run: args => channelCommand($, args), end: reason => endChannel($, reason),
    boardAnswer: (id, allow) => answerAppFromBoard($, id, allow, Date.now()),
    pairHere: name => openPairing($, name), answer: (id, allowed) => answerRequest($, id, allowed), requests: () => pairRequests(), host: () => channelHost() };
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
  const app = await f.client("local app");
  return { ...f, app, ask: (mode, waitMs) => f.question(app, { ...mode && { mode }, ...waitMs && { waitMs } }) };
}

// What came of a question: open, answered, or the reason it ended.
export async function outcome(q) {
  const s = await q.status();
  return s.state === "ended" ? s.reason : s.state;
}

export function check({ $, hooks }, tool, input, overrides = {}, verdict = { decision: "ask" }, origin = { plugin: "engine", tier: "core" }) {
  const next = Object.assign(async () => verdict, { origin });
  return hooks["tool.check"]($, { tool, input, approver: "person", tool_use_id: randomUUID(), ...overrides }, next);
}
