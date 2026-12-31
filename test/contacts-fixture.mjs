import { AsyncLocalStorage } from "node:async_hooks";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { build } from "esbuild";

const root = join(import.meta.dirname, "..");
export const TOOL = "mcp__shipgang__message_contact";
export const SEARCH = "mcp__shipgang__search_for_contact";
export const NOTES = "mcp__shipgang__shared_notes";

// Resolve the hooks' host-style extensionless imports without a live Claude session.
async function load(entry, again = "") {
  const from = entry.includes("\n") ? { stdin: { contents: entry, resolveDir: root, loader: "ts" } } : { entryPoints: [join(root, entry)] };
  const source = await build({ ...from, bundle: true, format: "esm", write: false, external: ["claude-code"] });
  return import("data:text/javascript;base64," + Buffer.from(source.outputFiles[0].text + again).toString("base64"));
}
// One bundle, so the hooks and what a spec calls directly share what the module learned about curl.
const MACHINES = `export * from "./plugin/contacts/hooks/main";
export { command, renameMachine } from "./plugin/contacts/hooks/relay";
export { setShared } from "./plugin/contacts/hooks/share";
export { hostHere, hosting, stopHosting } from "./plugin/contacts/hooks/relay-host";
`;
/** As the plugin's hooks module does: a terminal of its own for each session, kept for the words and the page. */
const whole = part => ({ ...part, register: on => {
  const made = part.terminal();
  part.register(on, made);
  return { part, ...made };
} });
let loads = 0;
/** Contacts in a process of its own: what it learned about curl in this one is not there. */
export const freshContacts = async () => whole(await load(MACHINES, "\n// " + ++loads));
export const [contacts, connector, shipgang] = await Promise.all([
  load(MACHINES).then(whole), load("test/contacts-example/connector/hooks/main.ts"), load("plugin/hooks/answer-lock.ts"),
]);

/** The example relay, with made-up people; a token is the person's id. */
export async function relay(t) {
  const dir = mkdtempSync(join(tmpdir(), "contacts-"));
  const portFile = join(dir, "port");
  const child = spawn(process.execPath, [join(root, "test/contacts-example/relay.mjs"), join(root, "test/contacts-example/people.json"), portFile],
    { stdio: "ignore", env: { ...process.env, CONTACTS_LEASE_MS: "30000", CONTACTS_PASS_MS: "0" } });
  t.after(() => child.kill());
  while (!existsSync(portFile) || !readFileSync(portFile, "utf8")) await wait(10);
  const url = "http://127.0.0.1:" + readFileSync(portFile, "utf8");
  const post = async (token, path, body = {}) => {
    const r = await fetch(url + path, { method: "POST", headers: { authorization: "Bearer " + token }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { url, post, debug: async () => (await post("example:lead", "/debug")).body };
}

/** The LAN relay on loopback only, its state in a temporary folder; `cli` runs its own commands, as the owner does. */
export async function lanRelay(t, env = {}) {
  // Asks are answered at once unless a spec gives a hold: a held one would keep the fake clock from moving.
  env = { CONTACTS_RELAY_HOLD_MS: "0", ...env };
  const state = join(mkdtempSync(join(tmpdir(), "contacts-lan-")), "relay.json");
  const script = join(root, "plugin/contacts/relay/relay.mjs");
  let child, out = "";
  const start = async port => {
    child = spawn(process.execPath, [script, "--listen", "127.0.0.1", "--port", String(port), "--state", state],
      { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, ...env } });
    out = "";
    child.stdout.on("data", chunk => { out += chunk; });
    while (!/Join code: [A-Z0-9]{5}-[A-Z0-9]{5}/.test(out)) await wait(10);
  };
  await start(0);
  t.after(() => child.kill());
  const address = /(127\.0\.0\.1:\d+)/.exec(out)[1];
  const stop = async () => {
    child.kill("SIGKILL");
    await new Promise(resolve => child.once("exit", resolve));
  };
  /** Killed and started again on the same port and state, as after a crash or a reboot. */
  const restart = async () => {
    await stop();
    await start(Number(address.split(":")[1]));
  };
  const cli = (...args) => new Promise(resolve => {
    const run = spawn(process.execPath, [script, ...args, "--state", state], { stdio: ["ignore", "pipe", "pipe"] });
    let text = "";
    run.stdout.on("data", c => { text += c; });
    run.stderr.on("data", c => { text += c; });
    run.on("close", code => resolve({ code, text }));
  });
  const codeOf = text => /Join code: ([A-Z0-9]{5}-[A-Z0-9]{5})/.exec(text)[1];
  const pin = / ([A-Za-z0-9+/]{43}=)$/m.exec(out)[1];
  /** A call as any program on the network could make it: TLS, the relay's certificate taken as it comes. */
  const call = (path, body, key) => new Promise((resolve, reject) => {
    const req = httpsRequest("https://" + address + path, { method: "POST", rejectUnauthorized: false, agent: false,
      headers: key ? { authorization: "Bearer " + key } : {} }, res => {
      let text = "";
      res.setEncoding("utf8").on("data", c => { text += c; }).on("end", () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : undefined }));
    });
    req.on("error", reject).end(typeof body === "string" ? body : JSON.stringify(body ?? {}));
  });
  return { address, pin, call, firstCode: codeOf(out), cli, newCode: async () => codeOf((await cli("code")).text), state, output: () => out, restart, stop, start: () => start(Number(address.split(":")[1])) };
}

/** One machine: the plugin store every session shares, one clock, and the host's timers. */
export class Machine {
  time = 1_000_000;
  entries = new Map();
  /** Files under the Claude Code configuration folder, which every session of the machine shares. */
  disk = new Map();
  storeWrites = 0;
  /** Awaited before each request leaves, so a spec can put another terminal's step in between. */
  hold = undefined;
  /** asleep: contacts was never used on this machine, as on one that just installed it.
   * waits: the relay holds this machine's asks, so they are not I/O the clock waits for. */
  constructor({ asleep = false, waits = false } = {}) {
    this.waits = waits;
    if (!asleep) this.disk.set("/home/me/.claude/plugins/store/shipgang-machines/active", { text: "1", mtime: 0, version: 1 });
  }
  timers = [];
  inflight = 0;
  /** A real ~/.shipgang-machines and a free port, for the relay a session of this machine starts itself. */
  async hosts(t) {
    this.real = mkdtempSync(join(tmpdir(), "contacts-host-"));
    this.hostPort = await new Promise(resolve => {
      const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
    });
    this.relays = [];
    t.after(() => { for (const child of this.relays) child.kill("SIGKILL"); });
    return this;
  }
  /** Every curl the plugin started here, to see none outlives its terminal. */
  curls = [];
  store = {
    get: async (key, opts) => {
      const it = this.entries.get(key);
      const value = it && JSON.parse(it.json);
      return opts?.isVersioned ? { value, version: it?.version ?? 0 } : value;
    },
    set: async (key, value, opts) => {
      this.storeWrites++;
      const version = this.entries.get(key)?.version ?? 0;
      if (opts?.ifVersion !== undefined && opts.ifVersion !== version) return { isSet: false, version };
      this.entries.set(key, { json: JSON.stringify(value), version: version + 1 });
      // As in Claude Code: only a set with ifVersion answers.
      return opts?.ifVersion !== undefined ? { isSet: true, version: version + 1 } : undefined;
    },
    delete: async key => ({ isDeleted: this.entries.delete(key), version: 0 }),
    keys: async () => [...this.entries.keys()],
  };
  timer(owner, ms, fn, repeat) {
    const timer = { owner, due: this.time + ms, ms, fn, repeat };
    // A killed session does nothing more, whatever it was in the middle of.
    if (!owner.dead) this.timers.push(timer);
    return { cancel: () => { this.timers = this.timers.filter(t => t !== timer); } };
  }
  /** Lets real I/O (the relay) and the hooks' promises finish. */
  async quiet() {
    for (let calm = 0; calm < 3;) { await wait(5); calm = this.inflight ? 0 : calm + 1; }
  }
  async advance(ms) {
    const end = this.time + ms;
    for (;;) {
      await this.quiet();
      const next = this.timers.filter(t => t.due <= end).sort((a, b) => a.due - b.due)[0];
      if (!next) break;
      this.time = next.due;
      if (next.repeat) next.due += next.ms;
      else this.timers = this.timers.filter(t => t !== next);
      next.fn();
    }
    this.time = end;
    await this.quiet();
  }
}

/** The plugin's curl, run for real against the relay: the clock waits for it, and `hold` may put a step before it. */
async function curl(session, argv, input) {
  const { machine } = session;
  // A make-believe tailnet: `route` sends its addresses to the specs' relays.
  // A curl built on a TLS library that cannot pin, which drops the pin with only a warning.
  if (session.unpinned) input = input.replace(/^pinnedpubkey = .*\n/m, "");
  if (session.route) input = input.replace(/^url = "([^"]+)"/m, (_, url) => 'url = "' + session.route(url) + '"');
  const path = new URL(/^url = "([^"]+)"/m.exec(input)[1]).pathname;
  const counted = !(machine.waits && path === "/inbox");
  if (counted) machine.inflight++;
  const it = {};
  it.done = (async () => {
    try {
      await machine.hold?.(path, session);
      if (session.dead) throw new Error("killed");
      session.fetched.push(path);
      return await new Promise((resolve, reject) => {
        it.child = spawn(argv[0], argv.slice(1), { stdio: ["pipe", "pipe", "ignore"] });
        machine.curls.push(it.child);
        let stdout = "";
        it.child.stdout.on("data", c => { stdout += c; });
        it.child.on("error", reject).on("close", code => resolve({ exitCode: code ?? 1, stdout, stderr: "" }));
        it.child.stdin.end(input);
      });
    } finally { if (counted) machine.inflight--; }
  })();
  // The caller gets the child at once, to kill it, and the answer later.
  return it;
}

/** The relay as a session that hosts starts it, for real: on this machine's own port and folder, loopback only. Its
 * life is the stream's, as in Claude Code. */
function hostedRelay(session, argv) {
  const { machine } = session;
  // offline: the machine has neither a Tailscale nor a LAN address, so the relay ends as it then does.
  const args = machine.offline ? ["-e", "console.error('No address.'); process.exit(3)"]
    : [...argv.slice(1), "--listen", "127.0.0.1", "--port", String(machine.hostPort), "--state", join(machine.real, "relay.json")];
  const child = spawn(process.execPath, args,
    { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CONTACTS_RELAY_HOLD_MS: "0" } });
  machine.relays.push(child);
  session.relays.push(child);
  const pieces = [];
  let wake, ended;
  const push = piece => { pieces.push(piece); wake?.(); };
  child.stdout.on("data", c => push({ stream: "stdout", text: String(c) }));
  child.stderr.on("data", c => push({ stream: "stderr", text: String(c) }));
  child.on("close", (code, signal) => { ended = { code, signal }; wake?.(); });
  return {
    [Symbol.asyncIterator]() { return this; },
    next: async () => {
      while (!pieces.length && !ended) await new Promise(resolve => { wake = resolve; });
      return pieces.length ? { done: false, value: pieces.shift() } : { done: true, value: ended };
    },
    return: async () => { child.kill(); return { done: true, value: undefined }; },
  };
}
const HOSTED = "/home/me/.shipgang-machines/";
/** The search reads real files in a process of its own: the session's files under its folder, written out once. */
const projects = new Map();
process.on("exit", () => { for (const dir of projects.values()) rmSync(dir, { recursive: true, force: true }); });
function find(session, stdin) {
  let dir = projects.get(session);
  if (!dir) {
    projects.set(session, dir = mkdtempSync(join(tmpdir(), "contacts-find-")));
    for (const [path, text] of session.texts) {
      if (!path.startsWith(session.cwd + "/")) continue;
      mkdirSync(dirname(join(dir, path.slice(session.cwd.length + 1))), { recursive: true });
      writeFileSync(join(dir, path.slice(session.cwd.length + 1)), text);
    }
  }
  const run = spawnSync(process.execPath, [join(root, "plugin/dist/channel.mjs"), "find"], { input: JSON.stringify({ ...JSON.parse(stdin), root: dir }), encoding: "utf8" });
  return { exitCode: run.status, stdout: run.stdout, stderr: run.stderr, isStdoutTruncated: false };
}
/** The file of a machine that hosts, where its relay reads and writes it. */
const realOf = (machine, path) => machine.real && path.startsWith(HOSTED) ? join(machine.real, path.slice(HOSTED.length)) : undefined;

let turns = 0;
// The hook running now: Claude Code tells a plugin's call from inside one of its hooks from one made outside any.
const frame = new AsyncLocalStorage();
/** A terminal: Claude Code's hook chain over the plugins it loaded, a model that records what it was given. */
export class Session {
  hooks = new Map();
  stateValues = new Map();
  tools = [];
  model = [];
  queue = [];
  fetched = [];
  turn = undefined;
  dead = false;
  batch = [];
  waiting = [];
  relays = [];
  constructor(machine, { id, cwd, remote = null, root: repoRoot = cwd, noRepo, env = {}, files = [], plugins = [contacts.register], title, unpinned, headless = false }) {
    // files: paths, or [path, text] for the search to read. headless: as claude -p.
    const texts = new Map(files.map(f => Array.isArray(f) ? f : [f, ""]));
    Object.assign(this, { machine, id, cwd, env, files: new Set(texts.keys()), texts, title, unpinned, headless });
    this.repo = noRepo ? null : { root: repoRoot, remote, internal: false, name: null };
    const session = this;
    // A call from inside a hook skips only that hook; one from a plugin's timer skips every hook of that plugin.
    const noun = (name, caller) => new Proxy({}, { get: (_, method) => async args => {
      const r = await this.dispatch(name + "." + method, args, async a => ({ value: await this.base[method](a) }), caller);
      if (r.deny !== undefined) throw new Error(r.deny);
      return r.value;
    } });
    this.$ = {
      contacts: noun("contacts"),
      store: machine.store,
      state: {
        get: async ({ plugin, key }) => ({ value: this.stateValues.get(plugin + "." + key), version: 0 }),
        set: async ({ plugin, key }, value) => { this.stateValues.set(plugin + "." + key, value); return { isSet: true, version: 1 }; },
      },
      clock: {
        now: async () => machine.time,
        after: (ms, fn) => machine.timer(this, ms, fn, false),
        sleep: ms => new Promise(resolve => machine.timer(this, ms, resolve, false)),
        every: (ms, fn) => machine.timer(this, ms, fn, true),
      },
      session: {
        id: async () => this.id, cwd: async () => this.cwd, repo: async () => this.repo,
        info: async () => ({ state: { status: this.turn || this.background ? "busy" : "idle" } }),
        messages: async () => this.model.map(text => ({ role: "user", content: text })),
        redact: async text => text.replaceAll("not-a-real-secret", "[REDACTED]"),
      },
      prompt: { submit: (args, caller) => this.submit(args.text, { kind: "plugin", name: "shipgang" }, caller) },
      tool: {
        list: async () => this.tools,
        check: async () => ({ decision: "allow" }),
        register: async spec => {
          const name = "mcp__shipgang__" + spec.name;
          // As in Claude Code: a name registered again is replaced, and dispose takes it off the list.
          const tool = { name };
          this.tools = [...this.tools.filter(t => t.name !== name), tool];
          return { tool: name, dispose: async () => { this.tools = this.tools.filter(t => t !== tool); } };
        },
      },
      // The example connector's; the relay's plugin goes through curl.
      http: { fetch: async (url, init) => {
        machine.inflight++;
        try {
          if (session.dead) throw new Error("killed");
          session.fetched.push(new URL(url).pathname);
          const r = await fetch(url, init);
          return { status: r.status, ok: r.ok, text: await r.text(), headers: {} };
        } finally { machine.inflight--; }
      } },
      process: {
        run: async (argv, init) => argv[0] === "curl" ? (await curl(session, argv, init?.stdin)).done
          : argv.at(-1) === "find" ? find(session, init.stdin) : this.processRun?.(argv) ?? { exitCode: 1, stdout: "", stderr: "not here" },
        spawn: ({ argv, input }) => {
          if (argv[0] === "node") return session.dead ? { next: () => new Promise(() => {}), return: async () => ({ done: true, value: undefined }) } : hostedRelay(session, argv);
          const call = curl(session, argv, input);
          let read = false;
          return {
            [Symbol.asyncIterator]() { return this; },
            next: async () => {
              const r = await (await call).done;
              if (read) return { done: true, value: { code: r.exitCode, signal: null } };
              read = true;
              return { done: false, value: { stream: "stdout", text: r.stdout } };
            },
            return: async () => { (await call).child?.kill(); return { done: true, value: undefined }; },
            result: call.then(c => c.done).then(r => ({ code: r.exitCode, signal: null })),
          };
        },
      },
      command: { register: async ({ name }) => ({ command: name, dispose: async () => {} }) },
      turn: { abort: async ({ turnId }) => { if (this.turn === turnId) await this.complete(); } },
      fs: {
        write: async (path, text, opts) => {
          if (machine.sealed && path.startsWith(machine.sealed)) throw new Error("EACCES");
          if (realOf(machine, path)) return void writeFileSync(realOf(machine, path), text);
          const was = machine.disk.get(path);
          if (opts?.ifVersion !== undefined && opts.ifVersion !== (was?.version ?? 0)) return { isSet: false, version: was?.version ?? 0 };
          machine.disk.set(path, { text, mtime: machine.time, version: (was?.version ?? 0) + 1 });
          return opts ? { isSet: true, version: (was?.version ?? 0) + 1 } : undefined;
        },
        remove: async path => {
          if (machine.sealed && path.startsWith(machine.sealed)) throw new Error("EACCES");
          if (!machine.disk.delete(path)) throw new Error("ENOENT");
        },
        exists: async path => machine.disk.has(path) || this.texts.has(path),
        stat: async path => {
          if (path !== this.cwd && !this.files.has(path)) throw new Error("ENOENT");
          return { realPath: path };
        },
        list: async dir => {
          const names = new Map();
          for (const [path, f] of machine.disk) {
            if (path.startsWith(dir + "/") && !path.slice(dir.length + 1).includes("/")) {
              names.set(path, { name: path.slice(dir.length + 1), kind: "file", size: f.text.length, mtimeMs: f.mtime, isLink: false });
            }
          }
          for (const [path, text] of this.texts) {
            if (!path.startsWith(dir + "/")) continue;
            const [name, ...rest] = path.slice(dir.length + 1).split("/");
            names.set(name, rest.length ? { name, kind: "dir", size: 0 } : { name, kind: "file", size: text.length });
          }
          return [...names.values()];
        },
        read: async path => realOf(machine, path) ? readFileSync(realOf(machine, path), "utf8")
          : machine.disk.get(path)?.text ?? this.texts.get(path) ?? Promise.reject(new Error("ENOENT")),
      },
      env: { get: async name => name === "HOME" ? this.env.HOME ?? "/home/me" : this.env[name] },
      plugin: { root: join(root, "plugin") },
    };
    let plugin = 0;
    const on = (event, ...args) => {
      const hook = { fn: args.at(-1), filter: args.length > 1 ? args[0] : undefined, plugin };
      (this.hooks.get(event) ?? this.hooks.set(event, []).get(event)).push(hook);
      return { catch(handler) { hook.catch = handler; } };
    };
    const own = new Map();
    this.dollar = n => own.get(n) ?? own.set(n, { ...this.$, contacts: noun("contacts", n),
      prompt: { submit: args => this.$.prompt.submit(args, n) } }).get(n);
    for (const register of plugins) {
      const made = register(on);
      if (made) this.mine = { ...made, $: this.dollar(plugin) };
      plugin++;
    }
  }
  async dispatch(event, e, core, caller) {
    const inside = frame.getStore();
    const skipped = h => inside ? h === inside : caller !== undefined && h.plugin === caller;
    const hooks = (this.hooks.get(event) ?? []).filter(h => !skipped(h) && (!h.filter || Object.entries(h.filter).every(([k, v]) => v instanceof RegExp ? v.test(e[k]) : e[k] === v)));
    const run = async (i, ev) => {
      if (i < 0) return core(ev);
      const hook = hooks[i];
      const next = Object.assign(async x => { next.called = true; return next.last = await run(i - 1, x); },
        { called: false, origin: { plugin: "engine" } });
      try { return await frame.run(hook, () => hook.fn(this.dollar(hook.plugin), ev, next)); }
      catch (error) {
        if (hook.catch) return hook.catch(this.dollar(hook.plugin), ev, next);
        // As in Claude Code: a hook that fails is skipped per plugin, so the plugin's hook above it gets the error.
        if (hooks[i + 1]?.plugin === hook.plugin) throw error;
        return next.called ? next.last : run(i - 1, ev);
      }
    };
    return run(hooks.length - 1, e);
  }
  async start() {
    const built = await this.dispatch("engine.create", {}, async () => ({}));
    this.base = built.contacts;
    await this.dispatch("session.start", { cwd: this.cwd, isInteractive: !this.headless }, async () => ({}));
    await this.dispatch("classic.SessionStart", { hook_event_name: "SessionStart", source: "startup", session_id: this.id, session_title: this.title }, async () => ({}));
    await this.machine.quiet();
    return this;
  }
  /** As in Claude Code: a child the plugin spawned ends with the session. */
  async end() {
    // As in Claude Code: the processes the session started end before its session.end hooks run.
    const running = this.relays.filter(child => child.exitCode === null && child.signalCode === null);
    for (const child of running) child.kill();
    await Promise.all(running.map(child => new Promise(resolve => child.once("exit", resolve))));
    return await this.dispatch("session.end", { reason: "exit", sessionId: this.id }, async () => ({}));
  }
  /** A /clear, a resume or a branch: the process goes on under a new id with no session.start; a branch ends nothing. */
  async renew(source, between) {
    if (source !== "fork") {
      await this.dispatch("session.end", { reason: source, sessionId: this.id }, async () => ({}));
      await between?.();
    }
    const id = this.id + "+" + source;
    this.turn = undefined;
    this.queue = [];
    // As in Claude Code: after a /clear $.session.id() has the new id at once, after a resume or a branch only later.
    if (source === "clear") this.id = id;
    await this.dispatch("classic.SessionStart", { hook_event_name: "SessionStart", source, session_id: id }, async () => ({}));
    this.id = id;
    await this.machine.quiet();
  }
  /** /rename: Claude Code tells the hooks with the next prompt. */
  async rename(title) {
    this.title = title;
    await this.dispatch("classic.UserPromptSubmit", { hook_event_name: "UserPromptSubmit", prompt: "", session_id: this.id, session_title: title }, async () => ({}));
  }
  /** The rows "@…" gets under the prompt box while typing. */
  async mention(token, files = []) {
    return (await this.dispatch("prompt.autocomplete", { text: token, cursor: token.length, token, start: 0 }, async () => ({ suggestions: files }))).suggestions;
  }
  /** Killed: no session.end, no more timers. */
  kill() {
    this.dead = true;
    this.machine.timers = this.machine.timers.filter(t => t.owner !== this);
  }
  async submit(text, origin, caller) {
    const e = { text, wait: false, origin, ...(this.turn ? { turnId: this.turn } : {}) };
    return this.dispatch("prompt.submit", e, async ev => {
      if (this.stop) return { drop: "A Stop stands" };
      if (this.batching) {
        this.batch.push(ev.text);
        await new Promise(resolve => this.waiting.push(resolve));
        return { text: ev.text };
      }
      // The person pressed Enter just before: the plugin's prompt waits behind their turn.
      if (this.typesFirst) { this.typesFirst = false; await this.type(this.typesFirstText ?? "fix the tests"); }
      if (this.turn) this.queue.push(ev.text);
      else await this.startTurn([ev.text]);
      return { text: ev.text };
    }, caller);
  }
  type(text) { return this.submit(text, { kind: "composer" }); }
  /** /shipgang with its words about machines: "" for /shipgang machines where the page has no room. */
  slash(args) {
    const { part, $, here, lock, relay } = this.mine;
    return part.command($, here, lock, relay, args);
  }
  /** The session's tick on the Machines page, from this terminal or another one of the machine. */
  async share(on) {
    const { part, $, here, relay } = this.mine;
    await part.setShared($, here, relay, here.id, on);
    return { shared: here.shared, unsaved: !!here.unsaved };
  }
  /** Host here and Stop hosting on the page, and what the page shows of it. */
  host() { return this.mine.part.hostHere(this.mine.$, this.mine.here, this.mine.relay); }
  hosting() { return this.mine.part.hosting(this.mine.$, this.mine.here, this.mine.relay); }
  stopHosting() { return this.mine.part.stopHosting(this.mine.$, this.mine.here, this.mine.relay); }
  /** Save on the page's rename field. */
  renameMachine(name) {
    return this.mine.part.renameMachine(this.mine.$, name);
  }
  /** Starts one turn with the held prompts, the given ones first. */
  async flush(first = []) {
    this.batching = false;
    await this.startTurn([...first, ...this.batch.splice(0)]);
    for (const resolve of this.waiting.splice(0)) resolve();
  }
  async startTurn(texts) {
    const turnId = "turn-" + ++turns;
    this.turn = turnId;
    this.model.push(...texts);
    // Claude Code submits held messages together; turn.start hears only the first text.
    await this.dispatch("turn.start", { text: texts[0], turnId }, async () => ({ turnId }));
  }
  async complete() {
    const turnId = this.turn;
    await this.dispatch("turn.complete", { turnId }, async () => ({}));
    this.turn = undefined;
    if (this.queue.length) await this.startTurn(this.queue.splice(0));
  }
  /** The model calls a tool: the guards first, then the tool. */
  async use(tool, input = {}) {
    const ours = tool === TOOL || tool === SEARCH || tool === NOTES;
    const ran = ours ? async ev => this.dispatch("tool.run", ev, async () => ({ deny: "no tool" })) : async () => ({ result: "ran" });
    return this.dispatch("tool.call", { tool, ...input }, ran);
  }
  shown(id) { return this.model.filter(text => text.includes('<contact-message id="' + id + '"')).length; }
}

export const remote = "git@github.com:example/shop.git";
export function env(r, token, extra = {}) {
  return { CONTACTS_EXAMPLE_URL: r.url, CONTACTS_EXAMPLE_TOKEN: token, CONTACTS_EXAMPLE_PROJECT: "https://github.com/Example/shop",
    CONTACTS_EXAMPLE_MACHINE: "laptop", ...extra };
}
/** A terminal of the developer with both plugins, in a checkout of the project unless told otherwise. */
export function terminal(machine, r, id, options = {}) {
  return new Session(machine, { id, cwd: "/work/" + id, remote, env: env(r, "example:dev"),
    plugins: [contacts.register, connector.register], ...options });
}
