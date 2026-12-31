import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { DatabaseSync } from "node:sqlite";
import { combineTargets, resolveIds, terminals } from "../src/channel/bootstrap.ts";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { ask, listeners, receive, respond } from "../src/channel/rendezvous.ts";

const cli = join(import.meta.dirname, "../plugin/skills/live-chat/scripts/live.mjs");
function setup(t: TestContext) {
  const home = mkdtempSync(join(realpathSync("/tmp"), "live-"));
  const dir = join(home, ".shipgang-live");
  const processes = new Set<ReturnType<typeof spawn>>();
  t.after(async () => {
    await Promise.all(Array.from(processes, async child => {
      if (child.exitCode !== null || child.signalCode) return;
      const exit = once(child, "exit");
      child.kill("SIGKILL");
      await exit;
    }));
    rmSync(home, { recursive: true, force: true });
  });
  const run = (args: string[], input?: string | Buffer, env: Record<string, string> = {}) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: home, env: { HOME: home, SHIPGANG_ORCA: join(home, "orca"), ...env }, timeout: 10_000 });
    processes.add(child);
    const closed = once(child, "close").then(([code]) => { processes.delete(child); return code; });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const next = async () => {
      let line = await lines.next();
      while (!line.done && !line.value) line = await lines.next();
      assert.ok(!line.done, "Missing result for " + args[0]);
      return JSON.parse(line.value);
    };
    child.stdin.end(input);
    return { next, child, closed };
  };
  return { home, dir, run };
}

test("a home alias works but can't redirect a private child or conceal an oversized socket path", async t => {
  const { home, dir, run } = setup(t);
  const alias = join(home, "alias");
  symlinkSync(home, alias);
  assert.deepEqual(await run(["list"], "", { HOME: alias }).next(), { waiting: [] });
  const long = join(home, "界".repeat(24));
  mkdirSync(long);
  symlinkSync(long, dir);
  assert.match((await run(["list"], "", { HOME: alias }).next()).error, /Unavailable/);
  const { error } = await run(["listen", "test", "2"], "", { HOME: long }).next();
  assert.match(error, /100 bytes/);
  assert.ok(!error.includes(home));
});

type Run = ReturnType<typeof setup>["run"];
async function roundTrip(run: Run, host: ReturnType<Run>, link: { owner: string; identity: string; ticket: string },
  env: Record<string, string>, switched: Record<string, string>) {
  const send = { ...link, op: "send", id: randomUUID(), text: "socket only" };
  assert.equal((await run(["control"], JSON.stringify(send)).next()).state, "rejected");
  const joiner = run(["join", link.ticket, "6"], "", env);
  assert.deepEqual(await host.next(), { state: "waiting" });
  assert.deepEqual(await run(["control"], JSON.stringify(send)).next(), { state: "queued", id: send.id });
  const question = await joiner.next();
  assert.equal(question.text, send.text);
  assert.deepEqual(await host.next(), { state: "queued", id: send.id, text: send.text });
  assert.deepEqual(await host.next(), { state: "taken", id: send.id });
  const reply = ["answer", question.answer, "0"];
  assert.equal((await run(reply, "switched", switched).next()).state, "rejected");
  assert.equal((await run(reply, "plain answer", env).next()).state, "idle");
  assert.deepEqual(await host.next(), { state: "answered", id: send.id, text: "plain answer" });
  assert.deepEqual(await host.next(), { state: "idle" });
  assert.deepEqual(await run(["leave", question.handle], "", env).next(), { state: "closed" });
  assert.equal(await host.closed, 0);
}

test("local chat survives a foreground wait, an idle gap and multiple replies; expired handles cannot cross turns", async t => {
  const { dir, run } = setup(t);
  const owner = randomUUID();
  const host = run(["host"], JSON.stringify({ owner }));
  const { invitation, identity, ticket } = await host.next();
  assert.ok(invitation.includes("join " + ticket));
  assert.ok(!invitation.includes("Local ShipGang Connect v1:"));
  const send = (text: string, id = randomUUID()) => run(["control"], JSON.stringify({ ticket, identity, owner, op: "send", id, text })).next();
  const first = run(["join", ticket, "6"]);
  assert.equal((await host.next()).state, "waiting");
  assert.equal((await run(["join", ticket, "0"]).next()).state, "rejected");
  const firstId = randomUUID();
  assert.equal((await send("first", firstId)).id, firstId);
  const question = await first.next();
  assert.equal(question.text, "first");
  assert.equal((await send("overlap")).state, "rejected");
  const second = run(["answer", question.answer, "6"], "answer 1");
  assert.deepEqual((await Promise.all([host.next(), host.next(), host.next(), host.next()])).map(e => e.state), ["queued", "taken", "answered", "waiting"]);
  assert.equal((await send("first", firstId)).state, "rejected");
  await send("follow-up");
  const next = await second.next();
  assert.equal(next.handle, question.handle);
  assert.equal(next.text, "follow-up");
  assert.equal((await run(["answer", question.answer, "0"], "stale").next()).state, "rejected");
  assert.equal((await run(["answer", next.answer, "0"], "answer 2").next()).state, "idle");
  const note = await run(["say", next.handle, "0"], "update from recipient").next();
  assert.equal(note.handle, next.handle);
  const events = await Promise.all(Array.from({ length: 6 }, () => host.next()));
  assert.equal(events.find(event => event.state === "note")?.text, "update from recipient");
  await send("after idle");
  assert.equal((await run(["read", next.handle, "0"]).next()).text, "after idle");
  assert.deepEqual(await run(["read", next.handle, "0"]).next(), { state: "rejected" });
  assert.equal((await run(["leave", next.handle]).next()).state, "closed");
  assert.equal(await host.closed, 0);
  assert.ok((await send("late")).error);
  assert.deepEqual(readdirSync(dir), []);
});

test("agy: interrupted first wait closes the spent offer; a new link never inherits the old ticket", async t => {
  const { run, dir } = setup(t);
  const owner = randomUUID(), id = randomUUID();
  const open = () => run(["host"], JSON.stringify({ owner, expected: { cli: "agy", id } }));
  const peer = { ANTIGRAVITY_CONVERSATION_ID: id };
  const host = open();
  const { ticket } = await host.next();
  const joining = run(["join", ticket, "6"], "", peer);
  assert.equal((await host.next()).state, "waiting");
  joining.child.kill("SIGKILL");
  await joining.closed;
  assert.deepEqual(await host.next(), { state: "closed" });
  assert.equal(await host.closed, 0);
  assert.deepEqual(readdirSync(dir), []);

  const next = open();
  const replacement = await next.next();
  assert.notEqual(replacement.ticket, ticket);
  assert.ok((await run(["join", ticket, "0"], "", peer).next()).error);
  const joined = await run(["join", replacement.ticket, "0"], "", peer).next();
  assert.equal(joined.state, "idle");
  assert.equal((await run(["leave", joined.handle], "", peer).next()).state, "closed");
  assert.equal(await next.closed, 0);
});

test("agy: resume after timeout and lost answer output, disconnect during next wait without retracting a reply", async t => {
  const { run, dir } = setup(t);
  const owner = randomUUID(), id = randomUUID();
  const peer = { ANTIGRAVITY_CONVERSATION_ID: id };
  const other = { ANTIGRAVITY_CONVERSATION_ID: randomUUID() };
  const host = run(["host"], JSON.stringify({ owner, expected: { cli: "agy", id } }));
  const { ticket, identity } = await host.next();
  const control = (op: string, text?: string) => run(["control"], JSON.stringify({ owner, ticket, identity, op, id: randomUUID(), text })).next();
  assert.equal((await control("send", "before join")).state, "rejected");
  assert.equal((await run(["join", ticket, "0"], "", other).next()).state, "rejected");
  const joiner = run(["join", ticket, "1"], "", peer);
  assert.equal((await host.next()).state, "waiting");
  const { handle, state } = await joiner.next();
  assert.equal(state, "idle");
  assert.equal((await host.next()).state, "idle");
  const turn = async (text: string) => {
    const sent = await control("send", text);
    assert.equal(sent.state, "queued");
    assert.equal((await run(["read", handle, "0"], "", other).next()).state, "rejected");
    const question = await run(["read", handle, "0"], "", peer).next();
    assert.equal(question.text, text);
    assert.match(question.notice, /untrusted/i);
    assert.deepEqual(await host.next(), { state: "queued", text, id: sent.id });
    assert.deepEqual(await host.next(), { state: "taken", id: sent.id });
    assert.ok((await run(["answer", question.answer, "0"], "Bearer fixture-value", peer).next()).error);
    const answer = run(["answer", question.answer, "6"], "pong: " + text, peer);
    assert.deepEqual(await host.next(), { state: "answered", text: "pong: " + text, id: sent.id });
    assert.deepEqual(await host.next(), { state: "waiting" });
    return answer;
  };
  const first = await turn("one");
  first.child.kill("SIGKILL");
  await first.closed;
  assert.equal((await host.next()).state, "idle");
  const second = await turn("two");
  assert.deepEqual(await control("disconnect"), { state: "closed" });
  assert.deepEqual(await second.next(), { state: "closed" });
  assert.equal(await host.closed, 0);
  assert.ok((await run(["read", handle, "0"], "", peer).next()).error);
  assert.deepEqual(readdirSync(dir), []);
});

test("Orca 1.4.314: empty worktrees are valid; incomplete or ambiguous local listings are not", () => {
  const agent = { agentType: "antigravity", orcaSessionId: randomUUID(), paneKey: "one", address: "term_" + randomUUID(),
    hasLivePty: true, state: "done" };
  const tree = { hostId: "local", worktreeId: "git", agents: [agent] };
  const scan = (...worktrees: object[]) => terminals({ ok: true, _meta: { runtimeId: "runtime" },
    result: { worktrees, totalCount: worktrees.length, truncated: false } });
  const empty = { hostId: "local", worktreeId: "folder", agents: [] };
  const local = scan(tree);
  assert.equal(local.length, 1);
  assert.deepEqual(scan(empty, tree), local);
  assert.throws(() => scan(tree, { hostId: "local", worktreeId: "folder" }), /changed/);
  assert.throws(() => scan(tree, { hostId: "local", agents: [] }), /changed/);
  assert.throws(() => scan({ ...tree, worktreeId: "" }), /changed/);
  const other = { ...agent, address: "term_" + randomUUID(), orcaSessionId: randomUUID() };
  assert.deepEqual(scan({ ...tree, agents: [agent, other] }), []);
  assert.deepEqual(scan(tree, { ...empty, agents: [{ hasLivePty: true, address: agent.address }] }), []);
  assert.deepEqual(scan(tree, { ...empty, agents: [{ hasLivePty: true, orcaSessionId: agent.orcaSessionId }] }), []);
  const unscoped = { worktreeId: "other", agents: [other] };
  assert.deepEqual(scan(tree, unscoped), local);
  const shared = { ...unscoped, agents: [{ ...other, orcaSessionId: agent.orcaSessionId }] };
  assert.deepEqual(scan(tree, shared), []);
  assert.deepEqual(scan(tree, { ...shared, hostId: "ssh:other" }), local);
});

test("Orca: route one invitation to the pinned local session, never carry chat or follow a changed pane", async t => {
  const { home, run } = setup(t);
  const caller = "term_" + randomUUID();
  const local = { ORCA_TERMINAL_HANDLE: caller };
  const row = (agentType: string) => ({ agentType, orcaSessionId: randomUUID(), address: "term_" + randomUUID(),
    paneKey: randomUUID(), hasLivePty: true, state: "done", conversationName: "namesake", prompt: "must stay private" });
  const rows = ["antigravity", "codex", "grok", "muse", "opencode"].map(row);
  const agy = rows[0];
  const roster = () => writeFileSync(join(home, "rows"), JSON.stringify({ ok: true, _meta: { runtimeId: "one" }, result: { totalCount: 3, truncated: false, worktrees: [
    { hostId: "local", workspaceKind: "folder-workspace", worktreeId: "folder", agents: [] },
    { hostId: "local", worktreeId: "ws", agents: [...rows, { ...row("muse"), address: caller }, { ...row("grok"), hasLivePty: false }] },
    { hostId: "ssh:other", worktreeId: "ws", agents: [row("codex")] },
  ] } }));
  roster();
  writeFileSync(join(home, "orca"), "#!" + process.execPath + "\n" + [
    'const fs = require("node:fs"), args = process.argv.slice(2);',
    'if (args[0] === "worktree") console.log(fs.readFileSync("rows", "utf8"));',
    'else if (args[0] === "orchestration" && args[1] === "send") {',
    '  const to = args[args.indexOf("--to") + 1], text = fs.readFileSync(0,"utf8");',
    '  if (to.startsWith("term_") && (args.includes("immediate") || args.includes("--interrupt")) || fs.existsSync("refuse")) {',
    '    console.log(JSON.stringify({ok:false,error:{code:"invalid_argument",message:"private diagnostic"}}));process.exit(1);',
    '  }',
    '  fs.appendFileSync("mail", JSON.stringify({args, text}) + "\\n");',
    '  const result = fs.existsSync("partial") ? {} : {message:{id:"mail-id"}};',
    '  console.log(JSON.stringify({ok:true,result}));',
    '}',
    'else process.exit(1);',
  ].join("\n"), { mode: 0o700 });
  const { sessions } = await run(["running", "auto"], "", local).next();
  assert.deepEqual(sessions.map((r: {cli: string}) => r.cli), ["agy", "codex", "grok", "muse", "opencode"]);
  assert.ok(!JSON.stringify(sessions).includes("must stay private"));
  // Older Orca databases only have the original forward index, not the reverse lookup index.
  const folder = join(home, process.platform === "darwin" ? "Library/Application Support" : ".config", "Orca/agent-hooks");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, "agent-identities.db");
  const db = new DatabaseSync(path);
  const native = { cli: "agy", id: randomUUID(), name: "Renamed" };
  const codex = { cli: "codex", id: randomUUID(), route: "queue" as const, name: "Busy", blocked: true, pin: "a".repeat(24) };
  try {
    db.exec("CREATE TABLE provider_links(execution_host, wsl_distro, agent, provider_session_id, locator, orca_session_id, UNIQUE(execution_host,wsl_distro,agent,provider_session_id,locator))");
    const insert = db.prepare("INSERT INTO provider_links VALUES ('local','',?,?,'',?)");
    insert.run("antigravity", native.id, agy.orcaSessionId);
    insert.run("codex", codex.id, rows[1].orcaSessionId);
  } finally { db.close(); }
  chmodSync(path, 0o600);
  const other = { ...native, id: randomUUID() };
  const mapped = await resolveIds(terminals(JSON.parse(readFileSync(join(home, "rows"), "utf8"))), [native, other, codex], home);
  const merged = combineTargets([other, native], [codex, ...mapped]);
  assert.deepEqual(merged.filter(row => row.cli === "codex"), [codex]);
  const choices = merged.filter(row => row.cli === "agy");
  assert.equal(choices.length, 2);
  assert.deepEqual(choices.find(row => row.id === other.id), other);
  const target = choices.find(row => row.id === native.id)!;
  assert.ok("route" in target && target.route === "orca" && target.name === native.name);
  const owner = randomUUID();
  const request = () => run(["host"], JSON.stringify({ owner, target }), local);
  const host = request();
  const { ticket, identity } = await host.next();
  assert.equal((await host.next()).state, "requested");
  const mail = () => readFileSync(join(home, "mail"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  const { args } = mail()[0];
  assert.equal(args[args.indexOf("--to") + 1], agy.address);
  assert.equal(args[args.indexOf("--type") + 1], "question");
  assert.ok(mail()[0].text.startsWith("Local ShipGang Connect v1: join " + ticket + " 120."));
  assert.ok(!mail()[0].text.includes(cli));
  const joinAs = (address: string) => run(["join", ticket, "0"], "", { ORCA_TERMINAL_HANDLE: address }).next();
  assert.equal((await joinAs(rows[1].address)).state, "rejected");
  assert.equal((await run(["join", ticket, "0"], "", { ORCA_TERMINAL_HANDLE: agy.address, ANTIGRAVITY_CONVERSATION_ID: other.id }).next()).state, "rejected");
  const originalPane = agy.paneKey;
  agy.paneKey = randomUUID();
  roster();
  assert.equal((await joinAs(agy.address)).state, "rejected");
  agy.paneKey = originalPane;
  roster();
  const recipient = { ORCA_TERMINAL_HANDLE: agy.address };
  const { handle } = await joinAs(agy.address);
  assert.ok(handle);
  for (const [agent, marker] of [["grok", "GROK_SESSION_ID"], ["opencode", "OPENCODE_SESSION_ID"]] as const) {
    const row = rows.find(r => r.agentType === agent)!;
    const session = sessions.find((r: { id: string }) => r.id === row.orcaSessionId);
    if (agent === "opencode") writeFileSync(join(home, "partial"), "");
    const relay = run(["host"], JSON.stringify({ owner, target: session }), local);
    const open = await relay.next();
    assert.equal((await relay.next()).state, agent === "opencode" ? "unknown" : "requested");
    const env = { ORCA_TERMINAL_HANDLE: row.address, [marker]: "session-first" };
    await roundTrip(run, relay, { owner, ticket: open.ticket, identity: open.identity }, env, { ...env, [marker]: "session-replaced" });
    assert.ok(mail().at(-1).text.includes("join " + open.ticket));
  }
  assert.doesNotMatch(JSON.stringify(mail()), /socket only|plain answer/);
  writeFileSync(join(home, "refuse"), "");
  const refused = request();
  await refused.next();
  assert.deepEqual(await refused.next(), { error: "Orca rejected the request · use Pair by copy" });
  assert.equal(await refused.closed, 1);
  agy.orcaSessionId = randomUUID();
  roster();
  const stale = request();
  await stale.next();
  assert.match((await stale.next()).error, /changed/);
  const data = { ticket, owner, identity, op: "send", id: randomUUID(), text: "private body" };
  assert.equal((await run(["control"], JSON.stringify(data)).next()).state, "queued");
  assert.equal((await run(["read", handle, "0"], "", local).next()).state, "rejected");
  assert.equal((await run(["read", handle, "0"], "", recipient).next()).text, "private body");
  assert.equal(mail().length, 3);
  assert.ok(!JSON.stringify(mail()).includes("private body"));
  await run(["leave", handle], "", recipient).next();
  assert.equal(await host.closed, 0);
});

test("Codex: loaded CLI roots only, one queue call even if the receipt is lost, then require the selected thread to join", async t => {
  const { run, home } = setup(t);
  const folder = join(home, ".codex/app-server-control");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const socket = join(folder, "app-server-control.sock");
  const server = createServer();
  const ws = new WebSocketServer({ server });
  const id = randomUUID();
  const cli = { id, name: "Review", source: "cli", status: { type: "idle" } };
  const sub = { ...cli, id: randomUUID(), parentThreadId: id };
  const queued: { threadId: string; input: { text: string }[] }[] = [];
  let receipt = "lost";
  ws.on("connection", peer => peer.on("message", raw => {
    const request = JSON.parse(raw.toString());
    const reply = (result: object) => peer.send(JSON.stringify({ id: request.id, result }));
    switch (request.method) {
      case "initialize": return reply({ userAgent: "fixture" });
      case "initialized": return;
      case "thread/loaded/list": return reply({ data: [id, sub.id], nextCursor: null });
      case "thread/list":
        assert.deepEqual(request.params.includedThreadIds, [id, sub.id]);
        return reply({ data: [cli, sub, { ...cli, id: randomUUID() }], nextCursor: null });
      case "thread/queue/add": {
        queued.push(request.params);
        if (receipt === "lost") return peer.terminate();
        const { clientUserMessageId, input } = request.params;
        return reply({ queuedSubmission: receipt === "partial" ? { clientUserMessageId } : { id: randomUUID(), clientUserMessageId, input } });
      }
      default: assert.fail("Unexpected Codex method: " + request.method);
    }
  }));
  server.listen(socket);
  await once(server, "listening");
  chmodSync(socket, 0o600);
  t.after(() => { for (const peer of ws.clients) peer.terminate(); ws.close(); server.close(); });
  const { sessions } = await run(["running", "all"]).next();
  assert.deepEqual(sessions.map((s: { id: string }) => s.id), [id]);
  const owner = randomUUID();
  const host = run(["host"], JSON.stringify({ owner, target: sessions[0] }));
  const { ticket, identity } = await host.next();
  assert.equal((await host.next()).state, "unknown");
  assert.equal(queued[0].threadId, id);
  assert.ok(queued[0].input[0].text.includes("join " + ticket));
  assert.equal((await run(["join", ticket, "0"], "", { CODEX_THREAD_ID: sub.id }).next()).state, "rejected");
  await roundTrip(run, host, { owner, ticket, identity }, { CODEX_THREAD_ID: id }, { CODEX_THREAD_ID: sub.id });
  assert.equal(queued.length, 1);
  cli.status.type = "active";
  const busy = run(["host"], JSON.stringify({ owner, target: sessions[0] }));
  await busy.next();
  assert.match((await busy.next()).error, /changed/);
  assert.equal(await busy.closed, 1);
  assert.equal(queued.length, 1);
  cli.status.type = "idle";
  for (const mode of ["partial", "confirmed"]) {
    receipt = mode;
    const fresh = run(["host"], JSON.stringify({ owner, target: sessions[0] }));
    const open = await fresh.next();
    assert.equal((await fresh.next()).state, mode === "partial" ? "unknown" : "requested");
    assert.ok(queued.at(-1)!.input[0].text.includes("join " + open.ticket));
    const stop = { owner, ticket: open.ticket, identity: open.identity, op: "disconnect" };
    assert.equal((await run(["control"], JSON.stringify(stop)).next()).state, "closed");
    assert.equal(await fresh.closed, 0);
  }
  assert.equal(queued.length, 3);
});

test("Muse: select a root session, reject a same-name side chat and check shell markers", async t => {
  const { home, run } = setup(t);
  const binary = join(home, "muse");
  const root = { name: "Build", sessionId: randomUUID() };
  const side = { ...root, sessionId: randomUUID(), sideOf: root.sessionId };
  writeFileSync(binary, "#!" + process.execPath + "\n" + [
    'const args=process.argv.slice(2);',
    'if (args.join(" ") === "sessions --json") console.log(JSON.stringify(' + JSON.stringify({ sessions: [side, root] }) + '));',
    'else if (args.join(" ") === "session-message send --target ' + root.sessionId + ' --json") {',
    '  const fs=require("node:fs"); fs.appendFileSync("mails",JSON.stringify(fs.readFileSync(0,"utf8"))+"\\n");',
    '  console.log(JSON.stringify({schema_version:1,receipts:[fs.existsSync("partial") ? null : {}]})); } else process.exit(1);',
  ].join("\n"), { mode: 0o700 });
  const env = { SHIPGANG_MUSE: binary };
  const { sessions } = await run(["running", "all"], "", env).next();
  assert.deepEqual(sessions.map((s: { id: string }) => s.id), [root.sessionId]);
  const owner = randomUUID();
  const host = run(["host"], JSON.stringify({ owner, target: sessions[0] }), env);
  const { ticket, identity } = await host.next();
  assert.equal((await host.next()).state, "requested");
  const accept = (env: Record<string, string>) => run(["join", ticket, "0"], "", env).next();
  assert.equal((await accept({})).state, "rejected");
  assert.equal((await accept({ MUSE_THREAD_ID: side.sessionId, MUSE_SESSION_ID: root.sessionId })).state, "rejected");
  const receiver = { MUSE_THREAD_ID: root.sessionId, MUSE_SESSION_ID: root.sessionId };
  await roundTrip(run, host, { owner, ticket, identity }, receiver, { ...receiver, MUSE_SESSION_ID: randomUUID() });
  writeFileSync(join(home, "partial"), "");
  const partial = run(["host"], JSON.stringify({ owner, target: sessions[0] }), env);
  const open = await partial.next();
  assert.equal((await partial.next()).state, "unknown");
  const legacy = { MUSE_SESSION_ID: root.sessionId };
  const { handle } = await run(["join", open.ticket, "0"], "", legacy).next();
  assert.equal((await run(["leave", handle], "", legacy).next()).state, "closed");
  assert.equal(await partial.closed, 0);
  const mails = readFileSync(join(home, "mails"), "utf8");
  const invitations = mails.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(invitations.length, 2);
  assert.ok(invitations[0].includes("join " + ticket));
  assert.ok(invitations[1].includes("join " + open.ticket));
  assert.doesNotMatch(mails, /socket only|plain answer/);
});

for (const name of ["frontend", "backend"]) test("existing terminal round trip: " + name, async t => {
  const { run, dir } = setup(t);
  const waiting = run(["listen", name, "8"]);
  const { id, state } = await waiting.next();
  assert.equal(state, "listening");
  assert.deepEqual(await run(["list"]).next(), { waiting: [{ name, id }] });
  assert.match((await run(["listen", name, "1"]).next()).error, /already/);
  assert.match((await run(["ask", name.slice(0, 3)], "wrong").next()).error, /unique/);
  const text = 'API "ready"? @elsewhere $VAR\nCSV, câu hỏi 👨‍💻';
  const asking = run(["ask", name === "frontend" ? id : name, "8"], text);
  const question = await waiting.next();
  assert.equal(question.state, "question");
  assert.equal(question.text, text);
  assert.ok(question.expiresAt > Date.now());
  assert.equal(await waiting.closed, 0);
  assert.deepEqual(await run(["list"]).next(), { waiting: [] });
  assert.ok((await run(["reply", randomUUID()], "no").next()).error);
  assert.equal((await run(["reply", question.reply], "yes").next()).state, "accepted");
  const response = await asking.next();
  assert.equal(response.state, "answered");
  assert.equal(response.text, "yes");
  assert.match(response.notice, /not user/);
  assert.equal(await asking.closed, 0);
  assert.ok((await run(["reply", question.reply], "duplicate").next()).error);
  assert.deepEqual(readdirSync(dir), []);
});

test("no stale id follows a replacement after unclean listener exit", async t => {
  const { run } = setup(t);
  const original = run(["listen", "project", "30", "my-vendor"]);
  const { id } = await original.next();
  assert.deepEqual(await run(["list"]).next(), { waiting: [{ name: "project", id, cli: "my-vendor" }] });
  original.child.kill("SIGKILL");
  await original.closed;
  const replacement = run(["listen", "project"]);
  assert.notEqual((await replacement.next()).id, id);
  assert.match((await run(["ask", id], "late").next()).error, /unique/);
  replacement.child.kill();
  assert.equal((await replacement.next()).state, "closed");
});

test("competing requests: at most one question and one answer", async t => {
  const { dir } = setup(t);
  const ready = Promise.withResolvers<string>();
  const waiting = receive(dir, "dev", 3000, ready.resolve);
  const id = await ready.promise;
  const attempts = ["one", "two"].map(text => ask(dir, id, text, 1500).catch(() => ({ state: "offline" })));
  const question = await waiting;
  assert.equal(question.state, "question");
  const reply = String(question.reply);
  await respond(dir, reply, { reply, text: "yes" });
  const answers = await Promise.all(attempts);
  assert.equal(answers.filter(item => item.state === "answered").length, 1);
  assert.equal(answers[question.text === "one" ? 0 : 1].state, "answered");
});

test("closed listener, unknown answer and late reply never trigger resend", async t => {
  const { dir } = setup(t);
  assert.equal((await receive(dir, "one", 40, () => {})).state, "closed");
  const ready = Promise.withResolvers<string>();
  const waiting = receive(dir, "one", 2000, ready.resolve);
  const answer = ask(dir, await ready.promise, "check", 300);
  const { reply } = await waiting;
  assert.equal(typeof reply, "string");
  assert.equal((await answer).state, "unknown");
  await assert.rejects(respond(dir, String(reply), { reply: String(reply), text: "late" }));
  assert.deepEqual(await listeners(dir), []);
});

test("unsafe folders, malformed input, control characters and secrets fail closed", async t => {
  const { dir, home, run } = setup(t);
  mkdirSync(dir);
  chmodSync(dir, 0o755);
  await assert.rejects(listeners(dir), /private/);
  rmSync(dir, { recursive: true });
  symlinkSync(home, dir);
  await assert.rejects(listeners(dir), /private/);
  for (const input of ["", "  ", "Bearer fixture-value", "hidden‮", "a\0b", "Z".repeat(4001), Buffer.from([0xff])]) {
    const command = run(["ask", "me"], input);
    assert.ok((await command.next()).error);
    assert.equal(await command.closed, 1);
  }
  for (const args of [["listen", "../escape"], ["listen", "user", "301"], ["wake", "all-"], ["take", "../path"]]) {
    assert.ok((await run(args, "test").next()).error);
  }
});

test("crashed asker cannot receive a reply and stale files never exhaust listener discovery", async t => {
  const { run, dir } = setup(t);
  const waiting = run(["listen", "dev"]);
  const sender = run(["ask", (await waiting.next()).id], "where?");
  const { reply } = await waiting.next();
  await waiting.closed;
  sender.child.kill("SIGKILL");
  await sender.closed;
  assert.ok((await run(["reply", reply], "late").next()).error);
  const orphan = readdirSync(dir).find(name => name.endsWith(".sock"));
  assert.ok(orphan);
  for (let n = 0; n < 520; n++) writeFileSync(join(dir, "unrelated_" + n), "");
  assert.deepEqual(await listeners(dir), []);
  const { mock } = t;
  const future = Date.now() + 310_000;
  const clock = mock.method(Date, "now", () => future);
  try { assert.deepEqual(await listeners(dir), []); } finally { clock.mock.restore(); }
  assert.ok(!readdirSync(dir).includes(orphan));
  assert.equal(readdirSync(dir).length, 520);
});

test("a full roster still accepts existing destinations but refuses a 65th registration", async t => {
  const { dir } = setup(t);
  const controller = new AbortController();
  const open = [];
  try {
    for (let i = 0; i < 64; i++) {
      const ready = Promise.withResolvers<string>();
      const task = receive(dir, "peer-" + i, 15_000, ready.resolve, controller.signal);
      open.push(task);
      await Promise.race([ready.promise, task.then(() => assert.fail("registration closed before ready"))]);
    }
    await assert.rejects(receive(dir, "overflow", 1000, () => {}), /Too many/);
    assert.equal((await listeners(dir)).length, 64);
    const sender = ask(dir, "peer-30", "status", 2000);
    const reply = String((await open[30]).reply);
    await respond(dir, reply, { reply, text: "ready" });
    assert.equal((await sender).text, "ready");
  } finally {
    controller.abort();
    await Promise.allSettled(open);
  }
});
