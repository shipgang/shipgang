import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { get, request } from "node:http";
import { connect, Server } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { openBoard } from "../src/board/board.ts";
import { alive } from "../src/platform/processes.ts";
import { readPage, serve } from "../src/web/http.ts";
import { boardServer } from "../src/web/server.ts";
import { clearRedirects, redirectPath, redeemed } from "../src/web/redirect.ts";
import { orcaPath, show, webHost } from "../src/web/orca.ts";
import { file, folder, uuid } from "./board-fixture.ts";

function assets(dir: string) {
  const page = join(dir, "board");
  mkdirSync(page);
  for (const name of ["index.html", "board.js", "board.css"]) writeFileSync(join(page, name), name);
  return page;
}

async function enter(url: URL) {
  const response = await fetch(url.origin + "/enter", { method: "POST", headers: { origin: url.origin }, body: url.hash.slice(1) });
  assert.equal(response.status, 200);
  const path = await response.text();
  const set = response.headers.get("set-cookie")!;
  assert.ok(set.includes("Path=" + path + "; HttpOnly; SameSite=Strict"));
  const cookie = set.split(";")[0];
  const base = url.origin + path;
  const ask = (name: string, input?: unknown, origin = url.origin) => fetch(base + "ask/" + name, {
    method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify({ input }),
  });
  return { cookie, base, ask };
}

test("only the empty entry document accepts a file navigation; board actions need a same-origin session", async t => {
  const { dir, put } = folder(t);
  for (const n of [1, 2]) put(uuid(n) + ".json", file(n, { takes: true }));
  const page = assets(dir);
  const web = await serve(readPage(page), changed => openBoard(webHost(async () => null), { home: dir, changed, claude: async () => [] }), () => {});
  t.after(web.close);
  const url = new URL(web.launch(dir));
  const path = redirectPath(dir, url.href);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.ok(!path.includes(url.hash.slice(1)));
  assert.ok(readFileSync(path, "utf8").includes('content="0;url=' + url.href + '"'));
  const observed = redeemed(path);
  assert.equal(url.hostname, "127.0.0.1");
  const { cookie, base, ask } = await enter(url);
  assert.ok(await observed);
  assert.ok(!existsSync(path));
  const headers = { cookie };
  async function navigate(target: string, dest = "document") {
    const [response] = await once(get(target, { headers: { cookie, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": dest } }), "response");
    response.resume();
    return response.statusCode;
  }
  assert.equal(await navigate(url.origin), 200);
  assert.equal(await navigate(url.origin, "iframe"), 403);
  assert.equal(await navigate(base), 403);
  assert.equal(await navigate(base + "events"), 403);
  const foreign = "http://127.0.0.1:1";
  assert.equal((await fetch(url.origin + "/enter", { method: "POST", headers: { origin: url.origin }, body: url.hash.slice(1) })).status, 403);
  assert.equal((await fetch(base)).status, 403);
  assert.equal((await fetch(base + "events")).status, 403);
  assert.equal((await fetch(base + "events", { headers: { cookie, origin: foreign } })).status, 403);
  for (const name of ["board", "act", "withdraw"]) {
    assert.equal((await ask(name, null, foreign)).status, 403);
    assert.equal((await fetch(base + "ask/" + name, { method: "POST", headers: { origin: url.origin, "content-type": "application/json" }, body: "{}" })).status, 403);
  }
  const [bad] = await once(get(base, { headers: { cookie, host: "elsewhere" } }), "response");
  assert.equal(bad.statusCode, 403);
  bad.resume();
  writeFileSync(join(page, "board.js"), "new version");
  assert.equal(await (await fetch(base + "board.js", { headers })).text(), "board.js");
  const html = await fetch(base, { headers });
  assert.match(html.headers.get("content-security-policy")!, /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal(html.headers.get("access-control-allow-origin"), null);
  assert.equal(html.headers.get("cache-control"), "no-store");
  assert.equal(await html.text(), "index.html");
  const at = Date.now();
  assert.equal((await ask("seen", at)).status, 200);
  assert.equal((await ask("seen", "bad")).status, 400);
  const { output } = await (await ask("board")).json();
  assert.equal(output.seen, at);
  assert.equal(output.parties[0].name, "s1");
  assert.equal(output.parties[0].opens, false);
  assert.equal((await ask("open", output.parties[0].key)).status, 410);
  assert.equal((await ask("send", "unavailable")).status, 404);
  assert.deepEqual(await ask("act", { act: "introduce", on: output.parties[0].key }).then(async r => [r.status, (await r.json()).error.code]), [400, "invalid_params"]);
  const [from, to] = output.parties;
  const result = await ask("act", { act: "introduce", on: from.key, to: to.key, text: "Compare the two changes." });
  const { placed } = (await result.json()).output;
  assert.equal(placed.length, 2);
  for (const request of placed) {
    assert.deepEqual(await (await ask("withdraw", request.id)).json(), { output: { withdrawn: true } });
    assert.deepEqual(await (await ask("withdraw", request.id)).json(), { output: { withdrawn: false } });
  }
});

test("the built board page holds nothing the server's CSP refuses: no style attribute, no inline style or script", async t => {
  const { dir } = folder(t);
  const web = await serve(readPage(join(import.meta.dirname, "../plugin/dist/board")), changed => openBoard(webHost(async () => null), { home: dir, changed, claude: async () => [] }), () => {});
  t.after(web.close);
  const { cookie, base } = await enter(new URL(web.launch(dir)));
  const page = await fetch(base, { headers: { cookie } });
  const csp = page.headers.get("content-security-policy")!;
  assert.match(csp, /style-src 'self';/);
  assert.match(csp, /img-src data:;/, "the favicon is a data: image");
  const html = await page.text();
  const js = await (await fetch(base + "board.js", { headers: { cookie } })).text();
  assert.doesNotMatch(html, /\sstyle=|<style|<script>|\son[a-z]+=/i);
  assert.doesNotMatch(js, /\sstyle=|setAttribute\(\s*["']style|\.cssText\s*=/, "markup with a style attribute loses it under the CSP");
});

test("a live EventSource gets revisions and keeps the server alive until the last page closes", async t => {
  const { dir } = folder(t);
  const idle = 200;
  const done = Promise.withResolvers<void>();
  let notify!: (n: number) => void;
  const web = await serve(readPage(assets(dir)), changed => {
    notify = changed;
    return openBoard(webHost(async () => null), { home: dir, changed, claude: async () => [] });
  }, done.resolve, idle);
  t.after(web.close);
  const { cookie, base } = await enter(new URL(web.launch()));
  const open = async () => {
    const response = await fetch(base + "events", { headers: { cookie } });
    assert.equal(response.headers.get("content-type"), "text/event-stream");
    const stream = response.body!.getReader();
    await stream.read();
    return stream;
  };
  const a = await open(), b = await open();
  const expired = new URL(web.launch(dir));
  await a.cancel();
  await delay(idle * 2);
  assert.ok(!existsSync(redirectPath(dir, expired.href)));
  assert.equal((await fetch(expired.origin + "/enter", { method: "POST", headers: { origin: expired.origin }, body: expired.hash.slice(1) })).status, 403);
  notify(42);
  assert.equal(new TextDecoder().decode((await b.read()).value), "event: changed\ndata: 42\n\n");
  await b.cancel();
  await done.promise;
  await assert.rejects(fetch(base, { headers: { cookie } }));
});

/** A plugin folder with the built program, in a home of its own. */
function installed(t: TestContext) {
  const { dir } = folder(t);
  const plugin = join(dir, "plugin");
  mkdirSync(plugin);
  assets(plugin);
  const bin = join(plugin, "hub.mjs");
  for (const name of ["hub.mjs", "relay.mjs"]) copyFileSync(join(import.meta.dirname, "../plugin/dist", name), join(plugin, name));
  const built = (at: number, where = plugin) => writeFileSync(join(where, "build.json"), JSON.stringify({ built: at }));
  built(1000);
  const env = { HOME: dir, SHIPGANG_ORCA: join(dir, "missing"), SSH_CONNECTION: "remote", SESSION_SECRET: "stays" };
  const root = join(dir, ".shipgang/v1");
  const web = join(root, "web");
  mkdirSync(web, { recursive: true, mode: 0o700 });
  const launch = async (path = bin) => {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [path, "web"], { env, timeout: 30_000 });
    assert.equal(stderr, "");
    return new URL(stdout.split(" ").at(-1)!);
  };
  // As the program does: the whole path can be too long for a socket.
  const near = async <T>(name: string, use: (path: string) => Promise<T>) => {
    const before = process.cwd();
    process.chdir(join(root, name));
    try { return await use("./" + (name === "hub" ? "hub.sock" : "open.sock")); } finally { process.chdir(before); }
  };
  const hello = () => near("hub", async socketPath => {
    const [response] = await once(request({ socketPath, path: "/hello", method: "POST", agent: false }).end("{}"), "response");
    return JSON.parse((await response.toArray()).join("")) as { pid: number };
  });
  t.after(async () => { try { process.kill((await hello()).pid, "SIGKILL"); } catch {} });
  return { dir, bin, plugin, web, launch, near, hello, built };
}
const answer = async (path: string) => (await connect(path).toArray()).join("");

test("concurrent commands and a second plugin copy share one background process and one board", async t => {
  const { dir, launch, hello, near, web } = installed(t);
  const urls = await Promise.all([launch(), launch(), launch()]);
  const { pid } = await hello();
  const other = join(dir, "second/hub.mjs");
  cpSync(join(dir, "plugin"), join(dir, "second"), { recursive: true });
  urls.push(await launch(other));
  // What a session of 0.8 does: it connects and reads an address.
  urls.push(new URL(await near("web", answer)));
  assert.equal(new Set(urls.map(u => u.port)).size, 1);
  assert.equal(new Set(urls.map(u => u.hash)).size, urls.length);
  assert.equal((await hello()).pid, pid);
  await Promise.all(urls.map(enter));
  process.kill(pid, "SIGTERM");
  const end = Date.now() + 5000;
  // oxlint-disable-next-line no-await-in-loop -- polls another process
  while (existsSync(join(web, "open.sock")) && Date.now() < end) await delay(20);
  assert.ok(!existsSync(join(web, "open.sock")));
});

test("the background process asks the session's own claude, with what that session passed and nothing else of it; its page outlives the plugin folder", async t => {
  const { dir, plugin, launch } = installed(t);
  const seen = join(dir, "seen");
  mkdirSync(join(dir, ".local/bin"), { recursive: true });
  writeFileSync(join(dir, ".local/bin/claude"), "#!/bin/sh\n/usr/bin/env > '" + seen + "'\necho '[]'\n", { mode: 0o700 });
  const first = await launch();
  rmSync(plugin, { recursive: true });
  const { base, cookie, ask } = await enter(first);
  assert.equal(await (await fetch(base + "board.js", { headers: { cookie } })).text(), "board.js");
  assert.equal((await ask("board")).status, 200);
  const env = readFileSync(seen, "utf8");
  assert.match(env, new RegExp("^HOME=" + dir + "$", "m"));
  assert.doesNotMatch(env, /SESSION_SECRET|SSH_CONNECTION/);
});

test("beside ShipGang 0.8.1 one board opens, whichever came first, and the one that runs keeps its pages", async t => {
  for (const first of ["0.8.1", "this one"]) {
    const { dir, launch, hello } = installed(t);
    const old = join(dir, "old");
    mkdirSync(old);
    assets(old);
    copyFileSync(join(import.meta.dirname, "released/0.8.1/web.mjs"), join(old, "web.mjs"));
    const starts = [() => launch(join(old, "web.mjs")), () => launch()];
    if (first !== "0.8.1") starts.reverse();
    // oxlint-disable-next-line no-await-in-loop -- the order is what is tested
    const a = await starts[0]!(), b = await starts[1]!();
    assert.equal(a.port, b.port, first);
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    const { base, cookie } = await enter(a);
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    assert.equal((await fetch(base, { headers: { cookie } })).status, 200, first);
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    const state = JSON.parse(readFileSync(join(dir, ".shipgang/v1/web/server.json"), "utf8")), { pid } = await hello();
    assert.equal(state.pid === pid, first !== "0.8.1");
    if (state.pid !== pid) process.kill(state.pid, "SIGTERM");
  }
});

test("no cookie of an earlier server is ever accepted, since anyone can hear it on the port it left", async t => {
  const { launch, hello, built, web } = installed(t);
  const ended = async (pid: number) => {
    const end = Date.now() + 5000;
    // oxlint-disable-next-line no-await-in-loop -- polls another process
    for (; alive(pid); await delay(20)) assert.ok(Date.now() < end, "it ended");
  };
  let page = await enter(await launch());
  for (const [what, end] of [
    ["crash", async (pid: number) => { process.kill(pid, "SIGKILL"); await ended(pid); }],
    ["hang", (pid: number) => { process.kill(pid, "SIGSTOP"); }],
    ["end", async (pid: number) => { process.kill(pid, "SIGTERM"); await ended(pid); }],
    ["update", () => { built(2000); }],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    const { pid } = await hello();
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await end(pid);
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    const next = await enter(await launch()), { origin } = new URL(next.base);
    for (const base of [next.base, origin + new URL(page.base).pathname]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      const answer = await fetch(base + "ask/board", { method: "POST", headers: { cookie: page.cookie, origin, "content-type": "application/json" }, body: "{}" });
      assert.equal(answer.status, 403, what);
    }
    page = next;
    assert.notEqual((await hello()).pid, pid, what);
    assert.deepEqual(readdirSync(web).filter(f => f.endsWith(".json")), ["server.json"], what);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(web, "server.json"), "utf8"))), ["pid", "started"], what);
  }
});

test("a board that closed leaves no socket open in the process", async t => {
  const { dir } = folder(t);
  const at = join(dir, "hub");
  mkdirSync(at);
  const before = process.cwd();
  process.chdir(at);
  t.after(() => process.chdir(before));
  const open = () => (process as unknown as { _getActiveHandles(): unknown[] })._getActiveHandles().filter((h): h is Server => h instanceof Server && typeof h.address() === "string");
  // A leaked one would keep this run alive.
  t.after(() => { for (const server of open()) server.close(); });
  const sockets = () => open().length;
  let holds = 0;
  const board = await boardServer(dir, readPage(assets(dir)), () => { holds++; return () => { holds--; }; }, 100);
  for (let i = 0; i < 2; i++) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await board.open({ HOME: dir });
    assert.equal(sockets(), 1);
    // oxlint-disable-next-line no-await-in-loop -- polls
    for (const end = Date.now() + 3000; (holds || sockets()) && Date.now() < end;) await delay(20);
    assert.deepEqual([holds, sockets()], [0, 0]);
  }
});

test("a fresh server removes redirect files left after a crash, not other files", t => {
  const { dir } = folder(t);
  const stale = redirectPath(dir, "unused");
  const other = join(dir, "open-not-a-ticket.html");
  for (const name of [stale, other]) writeFileSync(name, "");
  clearRedirects(dir);
  assert.ok(!existsSync(stale));
  assert.ok(existsSync(other));
});

test("the command opens one Orca tab, otherwise the system browser or just the address", async () => {
  const path = "/home/test user/.shipgang/v1/web/open-test.html";
  const url = pathToFileURL(path).href;
  const calls: string[][] = [];
  const run = async (args: string[]) => { calls.push(args); return { ok: true }; };
  const launch = async (...args: string[]) => { calls.push(args); };
  const env = { ORCA_TERMINAL_HANDLE: "term_" + uuid(1) };
  assert.equal(orcaPath({ ...env, ORCA_CLI_COMMAND: "/opt/orca/bin/orca" }, "linux"), "/opt/orca/bin/orca");
  assert.equal(orcaPath({ ...env, ORCA_CLI_COMMAND: "./orca" }, "darwin"), undefined);
  assert.equal(await show(path, env, "darwin", run, launch), true);
  assert.equal(await show(path, { ...env, SSH_TTY: "tty" }, "darwin", run, launch), false);
  assert.equal(await show(path, {}, "linux", run, launch), false);
  assert.equal(await show(path, {}, "darwin", run, launch), true);
  assert.equal(await show(path, { WAYLAND_DISPLAY: "local" }, "linux", run, launch), true);
  assert.deepEqual(calls, [["browser", "tab", "create", "--url", url, "--focus"], ["/usr/bin/open", url], ["/usr/bin/xdg-open", url]]);
  assert.equal(await show(path, env, "darwin", async () => { throw new Error(); }, launch), false);
  assert.equal(calls.length, 3);
  await show(path, { ...env, ORCA_WORKTREE_ID: "checkout" }, "linux", run, launch);
  assert.deepEqual(calls[3].slice(-2), ["--worktree", "checkout"]);
});

test("focus goes only to a unique local Orca handle still showing this provider session", async t => {
  const { dir, put } = folder(t);
  const live = file(1);
  put(uuid(1) + ".json", live);
  const folderPath = join(dir, process.platform === "darwin" ? "Library/Application Support" : ".config", "Orca/agent-hooks");
  mkdirSync(folderPath, { recursive: true, mode: 0o700 });
  const path = join(folderPath, "agent-identities.db");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE provider_links(execution_host, wsl_distro, agent, provider_session_id, locator, orca_session_id)");
  const conversation = "claude_" + uuid(9).replaceAll("-", "_");
  const link = db.prepare("INSERT INTO provider_links VALUES('local','','claude',?,'',?)");
  link.run(uuid(2), conversation);
  link.run(uuid(998), conversation);
  link.run(live.session.id, conversation);
  db.prepare("INSERT INTO provider_links VALUES('remote','','claude',?,'',?)").run(uuid(999), conversation);
  db.close();
  chmodSync(path, 0o600);
  const address = "term_" + uuid(2);
  const row = { address, agentType: "claude", hasLivePty: true, orcaSessionId: conversation, state: "working" };
  const tree = { hostId: "local", agents: [row] };
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    if (args[0] === "worktree") return { ok: true, _meta: { runtimeId: "one" }, result: { worktrees: [tree] } };
    calls.push(args);
    return { ok: true, result: { focus: { handle: address, navigated: true } } };
  };
  const door = openBoard(webHost(run, dir), { home: dir, claude: async () => [], changed() {} });
  t.after(door.close);
  const { parties } = await door.board();
  assert.equal(parties.length, 1);
  assert.equal(parties[0].opens, true);
  assert.equal((await door.open(address)).focused, false);
  assert.equal((await door.open(parties[0].key)).focused, true);
  assert.deepEqual(calls.splice(0), [["terminal", "switch", "--terminal", address]]);
  assert.equal((await door.open(parties[0].key)).focused, true);
  row.orcaSessionId = uuid(10);
  assert.equal((await door.open(parties[0].key)).focused, false);
  assert.deepEqual(calls, [["terminal", "switch", "--terminal", address]]);
  tree.agents.push(row);
  assert.deepEqual(await webHost(run, dir).agents(), []);
  tree.agents.pop();
  tree.hostId = "other";
  assert.deepEqual(await webHost(run, dir).agents(), []);
});

function paneRoster() {
  const meta = { runtimeId: "one" };
  const slot = (n: number) => ({ tabId: "tab", leafId: uuid(n), handle: "term_" + uuid(n + 10), worktreeId: "checkout",
    executionHostId: "local", connected: true, verdict: "live", orphaned: false });
  const terminals = [slot(1), slot(2), slot(3)];
  const agents = terminals.map((t, i) => ({ paneKey: t.tabId + ":" + t.leafId, hasLivePty: true, agentType: "grok", displayName: "same title",
    address: i === 0 ? t.handle : undefined, orcaSessionId: i === 1 ? "claude_" + uuid(9).replaceAll("-", "_") : undefined }));
  const tree = { hostId: "local", worktreeId: "checkout", agents };
  const list = { ok: true, _meta: { ...meta }, result: { terminals, truncated: false } };
  const calls: string[][] = [];
  const host = webHost(async args => {
    calls.push(args);
    if (args[0] === "worktree") return { ok: true, _meta: meta, result: { worktrees: [tree] } };
    if (args[1] === "list") return list;
    return { ok: true, result: { focus: { handle: args[3] } } };
  });
  return { host, calls, terminals, list };
}

test("the next scheduled board scan sees fresh terminals even if the previous listing took time", async t => {
  let now = 1000, reads = 0;
  t.mock.method(Date, "now", () => now);
  const host = webHost(async () => { reads++; now += 200; return {}; });
  await host.agents();
  await host.agents();
  assert.equal(reads, 1);
  now = 11_000;
  await host.agents();
  assert.equal(reads, 2);
});

test("one terminal list fills every missing address by workspace and pane, not name or order", async t => {
  const { host, calls, terminals } = paneRoster();
  const ids = terminals.map(t => t.handle);
  terminals.reverse();
  const door = openBoard(host, { home: folder(t).dir, claude: async () => [], changed() {} });
  t.after(door.close);
  const board = await door.board();
  assert.deepEqual(board.parties.map(p => p.key).sort(), ids.map(id => "t:" + id));
  assert.ok(board.parties.every(p => p.opens));
  assert.deepEqual(calls.splice(0), [["worktree", "ps", "--limit", "1000"], ["terminal", "list", "--limit", "1000"]]);
  assert.equal((await door.open("t:" + ids[1])).focused, true);
  assert.deepEqual(calls.splice(0), [["worktree", "ps", "--limit", "1000"], ["terminal", "list", "--limit", "1000"],
    ["terminal", "switch", "--terminal", ids[1]]]);
  terminals[1].handle = "term_" + uuid(99);
  assert.equal((await door.open("t:" + ids[1])).focused, false);
  assert.deepEqual(calls.map(args => args[1]), ["ps", "list"]);
});

test("a missing or ambiguous match leaves an unaddressed row visible without focus", async () => {
  for (const change of ["other runtime", "partial", "foreign", "wrong workspace", "disconnected", "unverified", "orphan", "duplicate", "gone"]) {
    const { host, terminals, list } = paneRoster();
    const second = terminals[1];
    switch (change) {
      case "other runtime": list._meta.runtimeId = "two"; break;
      case "partial": list.result.truncated = true; break;
      case "foreign": second.executionHostId = "remote"; break;
      case "wrong workspace": second.worktreeId = "other"; break;
      case "disconnected": second.connected = false; break;
      case "unverified": second.verdict = "unverifiable"; break;
      case "orphan": second.orphaned = true; break;
      case "duplicate": terminals.push({ ...second, handle: "term_" + uuid(98) }); break;
      case "gone": terminals.splice(1, 1); break;
    }
    const rows = await host.agents();
    assert.equal(rows.length, 3, change);
    assert.equal(rows[0].opens, true, change);
    assert.equal(rows[1].opens, false, change);
  }
});
