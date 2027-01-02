// What a board shows of talk with another machine: real hooks, the real relay on loopback, and each session's real server and live file.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Joiner } from "../src/board/join.ts";
import { LiveFiles } from "../src/board/live.ts";
import { reporter, writeOpen } from "../src/board/machines.ts";
import { liveInstance } from "../plugin/shared/live-instance.ts";
import { MIN_CLAUDE_CODE } from "../src/mcp/host-gate.ts";
import { fedContacts, lanRelay, Machine, remote, Session, TOOL } from "./contacts-fixture.mjs";

const POLL = 4000;
const WRITTEN_MS = 400;
let sockets = 0;

/** A computer with its own ShipGang folder; open starts a session and its server on it, board is what its page is given. */
function computer(t) {
  // Talk of the last hour only is kept, by the server's own clock.
  const m = Object.assign(new Machine(), { time: Date.now() });
  const home = mkdtempSync(join(realpathSync(tmpdir()), "b1-board-"));
  const live = join(home, "v1", "live");
  // The hooks' ShipGang folder is the one the servers and the board use.
  m.shared = home;
  const files = new LiveFiles(live, () => {});
  const joiner = new Joiner();
  t.after(() => { files.close(); rmSync(home, { recursive: true, force: true }); });
  async function server() {
    const address = "/tmp/b1-board-" + process.pid + "-" + ++sockets + ".sock";
    const client = new Client({ name: "claude-code", version: MIN_CLAUDE_CODE });
    t.after(() => client.close());
    const transport = new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dirname, "../plugin/dist/server.mjs"), "--panel"], stderr: "ignore",
      env: { PATH: process.env.PATH ?? "", HOME: home, SHIPGANG_HOME: home, CLAUDE_CODE_MESSAGING_SOCKET: address } });
    await client.connect(transport);
    const report = body => client.callTool({ name: "live_report", arguments: body });
    return { address: "uds:" + address, instance: liveInstance(address), report, client, pid: transport.pid };
  }
  return {
    m, live, server, joiner,
    async open(id, title) {
      const own = await server();
      const s = new Session(m, { id, title, cwd: "/work/" + title, remote, plugins: [(await fedContacts()).register] });
      s.mine.$.mcp = { call: async (_, tool, body) => tool === "live_report" ? own.report(body) : undefined };
      return Object.assign(await s.start(), own);
    },
    async board() {
      await wait(WRITTEN_MS);
      await files.scan();
      const chosen = reporter([...files.files.values()])?.session.id;
      if (chosen) writeOpen(join(home, "v1"), chosen, Date.now() + 90_000, []);
      const open = chosen ?? [...files.files.values()].find(f => f.machines)?.session.id;
      return joiner.build({ agents: [], claude: [], live: [...files.files.values()], open });
    },
  };
}
const lists = (machine, ...sessions) => ({ machines: { at: 1, here: { name: "x", relay: "127.0.0.1:1", state: "connected" }, list: [{ name: machine, online: true, sessions }], found: [], asking: [] } });
/** Oldest first: who, to whom, the words, and what became of it. */
const said = board => board.talk.toReversed().map(r => {
  const name = key => board.parties.find(p => p.key === key)?.name ?? key;
  return [name(r.from), r.to[0].key ? name(r.to[0].key) : r.to[0].name, r.text, ...r.unsent ? ["unsent"] : []];
});
const lastId = s => /<contact-message id="([^"]+)"/.exec(s.model.findLast(x => x.includes("<contact-message")))[1];

test("a question and its answer show on both boards with their words, and each session elsewhere is one contact in its machine; a refused one is named and no contact", async t => {
  const lan = await lanRelay(t);
  const [mini, studio] = [computer(t), computer(t)];
  const [api, billing] = [await mini.open("api", "shop-api"), await studio.open("bill", "billing")];
  const notes = await studio.open("notes", "notes-app");
  await api.slash("join " + lan.address + " " + lan.firstCode + " " + lan.pin + " mini");
  await billing.slash("join " + lan.address + " " + await lan.newCode() + " " + lan.pin + " studio");
  await studio.m.advance(POLL * 2);
  await mini.m.advance(POLL * 2);
  await api.report(lists("studio", "billing", "notes-app"));
  await billing.report(lists("mini", "shop-api"));
  const ask = async (s, to, text) => (await s.use(TOOL, { to, text })).result;
  assert.match(await ask(api, "billing@studio", "Which port? not-a-real-secret"), /^Sent/);
  await studio.m.advance(POLL * 2);
  assert.equal((await studio.board()).contacts[0].asks > 0, true, "the question waits");
  assert.match((await billing.use(TOOL, { replyTo: lastId(billing), text: "4007" })).result, /^Sent/);
  await billing.complete();
  await mini.m.advance(POLL * 2);

  const onMini = await mini.board();
  const onStudio = await studio.board();
  assert.deepEqual(said(onMini), [["shop-api", "c:relay:billing@studio", "Which port? [REDACTED]"], ["c:relay:billing@studio", "shop-api", "4007"]]);
  assert.deepEqual(said(onStudio), [["c:relay:shop-api@mini", "billing", "Which port? [REDACTED]"], ["billing", "c:relay:shop-api@mini", "4007"]]);
  const places = board => board.contacts.map(c => [c.name, c.in, c.asks]);
  assert.deepEqual(places(onMini), [["billing@studio", { machine: "m:studio", session: "billing" }, undefined]]);
  assert.deepEqual(places(onStudio), [["shop-api@mini", { machine: "m:mini", session: "shop-api" }, undefined]]);

  await api.complete();
  const old = JSON.parse((await api.use(TOOL)).result).find(p => p.name === "notes-app@studio").id;
  await notes.end();
  notes.kill();
  assert.match(await ask(api, old, "Still there?"), /^Not sent: denied/);
  const after = await mini.board();
  assert.deepEqual(said(after).at(-1), ["shop-api", "notes-app@studio", "Still there?", "unsent"]);
  assert.deepEqual(after.contacts.map(c => c.name), ["billing@studio"]);
});

test("of two sessions with one name, the one that was asked is the one contact, also once it answered", async t => {
  const lan = await lanRelay(t);
  const [mini, studio] = [computer(t), computer(t)];
  const api = await mini.open("api", "shop-api");
  const apps = [await studio.open("one", "app"), await studio.open("two", "app")];
  await api.slash("join " + lan.address + " " + lan.firstCode + " " + lan.pin + " mini");
  await apps[0].slash("join " + lan.address + " " + await lan.newCode() + " " + lan.pin + " studio");
  await studio.m.advance(POLL * 3);
  const names = JSON.parse((await api.use(TOOL)).result).map(p => p.name).filter(n => n.endsWith("@studio"));
  assert.equal(names.length, 2);
  await api.report(lists("studio", ...names.map(n => n.slice(0, -"@studio".length))));
  assert.match((await api.use(TOOL, { to: names[1], text: "Which port?" })).result, /^Sent/);
  await studio.m.advance(POLL * 2);
  const asked = apps.find(s => s.model.length);
  assert.match((await asked.use(TOOL, { replyTo: lastId(asked), text: "4009" })).result, /^Sent/);
  await mini.m.advance(POLL * 2);
  const { contacts, talk } = await mini.board();
  assert.deepEqual(contacts.map(c => [c.name, c.in?.session]), [[names[1], names[1].slice(0, -"@studio".length)]]);
  assert.equal(talk.length, 2);
});

const row = (id, more) => ({ id: "00000000-0000-4000-8000-00000000000" + id, at: Date.now() - 1000 + id, ...more });
for (const how of ["closed", "killed"]) test("a conversation opened again after its session was " + how + " has its talk, contacts and lines back, once", async t => {
  const c = computer(t);
  const web = await c.server(), first = await c.server();
  await web.report({ session: { id: "web", name: "web", cwd: "/work/web", address: web.address }, talk: [row(1, { to: first.address, text: "Which port?" })] });
  const api = { id: "api", name: "api", cwd: "/work/api" };
  await first.report({ session: { ...api, address: first.address }, contacts: [{ id: "relay:billing@studio", name: "billing@studio", at: Date.now(), asks: Date.now() }],
    talk: [row(2, { from: "relay:billing@studio", contact: true, name: "billing@studio", text: "ready?" }), row(3, { to: web.address, text: "4008" })], ...lists("studio", "billing") });
  const shown = b => [said(b), b.contacts?.map(x => [x.name, x.sessions.map(key => b.parties.find(p => p.key === key)?.name)])];
  const before = shown(await c.board());
  assert.deepEqual(before, [[["web", "api", "Which port?"], ["c:relay:billing@studio", "api", "ready?"], ["api", "web", "4008"]], [["billing@studio", ["api"]]]]);
  if (how === "killed") process.kill(first.pid, "SIGKILL"); else await first.client.close();
  await wait(WRITTEN_MS);
  assert.deepEqual((await c.board()).parties.map(p => p.name), ["web"], "a closed session is on no board");

  const again = await c.server();
  await again.report({ session: { ...api, address: again.address } });
  const back = await c.board();
  assert.deepEqual(shown(back), before);
  assert.equal(back.contacts[0].asks, undefined, "what it was asked ended with it");
  assert.deepEqual(readdirSync(c.live).filter(f => f.endsWith(".ended")), []);
  const second = await c.server();
  await second.report({ session: { ...api, address: second.address } });
  assert.equal((await c.board()).talk.length, 3, "a second session of the same conversation takes nothing");
});

for (const how of ["closed", "killed"]) test("after /clear the board keeps the old conversation's rows, and once the session was " + how + " the new one has only its own back", async t => {
  const c = computer(t);
  const s = await c.server();
  const met = name => ({ id: "relay:" + name, name, at: Date.now() });
  const heard = (id, name, text) => row(id, { from: "relay:" + name, contact: true, name, text });
  const session = { name: "api", cwd: "/work/api" };
  await s.report({ session: { ...session, id: "before", address: s.address }, contacts: [met("billing@studio")], talk: [heard(1, "billing@studio", "ready?")] });
  await s.report({ session: { ...session, id: "after", address: s.address } });
  await s.report({ contacts: [met("billing@studio"), met("notes@studio")], talk: [heard(2, "notes@studio", "which port?")] });
  const shown = async () => { const b = await c.board(); return [b.talk.toReversed().map(r => r.text), b.contacts?.map(x => x.name)]; };
  assert.deepEqual(await shown(), [["ready?", "which port?"], ["billing@studio", "notes@studio"]]);
  if (how === "killed") process.kill(s.pid, "SIGKILL"); else await s.client.close();
  await wait(WRITTEN_MS);
  const again = await c.server();
  await again.report({ session: { ...session, id: "after", address: again.address } });
  assert.deepEqual(await shown(), [["which port?"], ["notes@studio"]]);
});

test("a contact with a space in its name, such as an app, has its card, its row and its line", async t => {
  const c = computer(t);
  const api = await c.open("api", "shop-api");
  api.mine.here.onContact({ id: "app:Deploy bot", name: "Deploy bot" }, "heard", { text: "Deployed." });
  const b = await c.board();
  assert.deepEqual(b.contacts.map(x => [x.name, x.sessions]), [["Deploy bot", [b.parties[0].key]]]);
  assert.deepEqual(said(b), [["c:app:Deploy bot", "shop-api", "Deployed."]]);
});

test("a session's work shows on its own machine's board, and nothing it gives other machines carries it", async t => {
  const lan = await lanRelay(t);
  const [mini, studio] = [computer(t), computer(t)];
  const [api, billing] = [await mini.open("api", "shop-api"), await studio.open("bill", "billing")];
  await api.slash("join " + lan.address + " " + lan.firstCode + " " + lan.pin + " mini");
  await billing.slash("join " + lan.address + " " + await lan.newCode() + " " + lan.pin + " studio");
  const sent = [];
  const { spawn, run } = api.mine.$.process;
  api.mine.$.process = { spawn: a => { sent.push(JSON.stringify(a)); return spawn(a); }, run: (...a) => { sent.push(JSON.stringify(a)); return run(...a); } };
  const reports = [];
  const { call } = api.mine.$.mcp;
  api.mine.$.mcp = { call: (server, tool, body) => { reports.push(body); return call(server, tool, body); } };
  const work = async () => (await mini.board()).parties.find(p => p.name === "shop-api").work;

  await api.type("Change the zebra invoice");
  const ended = Promise.withResolvers();
  const edit = api.dispatch("tool.call", { tool: "Edit", file_path: "/work/shop-api/src/zebra.ts", new_string: "okapi" }, () => ended.promise);
  await api.dispatch("tool.call", { tool: "Bash", command: "npm test\n# okapi", description: "Run the zebra tests", agentId: "a1" }, async () => ({ result: "ran" }));
  await api.use("Bash", { command: "npm run zebra\n# okapi" });
  await api.use("mcp__plugin_shipgang_shipgang__agent_send", { text: "okapi" });
  await mini.m.advance(1000);
  const during = await work();
  assert.equal(during.asked.text, "Change the zebra invoice");
  assert.deepEqual(during.tools, [{ text: "Edit src/zebra.ts", on: true }, { text: "Bash: npm run zebra" }, { text: "shipgang: agent_send" }]);

  ended.resolve({ result: "ran" });
  await edit;
  await api.dispatch("turn.complete", { turnId: api.turn, reason: "answer", answer: "## Done\n**The zebra invoice** is changed." }, async () => ({}));
  await api.report({ takes: true });
  await mini.board();
  await mini.m.advance(POLL * 2);
  await api.mine.part.watchMachines(api.mine.$, api.mine);
  await studio.m.advance(POLL * 2);
  const after = await work();
  assert.deepEqual([after.tools, after.answer.text], [[], "Done The zebra invoice is changed."]);
  assert.match((await api.use(TOOL, { to: "billing@studio", text: "Which port?" })).result, /^Sent/);
  await studio.m.advance(POLL * 2);

  assert.ok(reports.some(r => r.work) && reports.some(r => r.machines));
  assert.ok(!JSON.stringify(reports).includes("okapi"), "what a call was given stays in the session");
  for (const r of reports) assert.ok(!JSON.stringify({ ...r, work: undefined }).includes("zebra"), "only the part for this board has it");
  assert.ok(sent.length && !sent.some(s => s.includes("zebra")), "no request to the relay");
  assert.ok(!JSON.stringify(await studio.board()).includes("zebra"));
});

test("the machines are back after a newer session told of them and closed before this one looked again", async t => {
  const lan = await lanRelay(t);
  const [mini, studio] = [computer(t), computer(t)];
  const api = await mini.open("api", "shop-api");
  await api.slash("join " + lan.address + " " + lan.firstCode + " " + lan.pin + " mini");
  const billing = await studio.open("bill", "billing");
  await billing.slash("join " + lan.address + " " + await lan.newCode() + " " + lan.pin + " studio");
  const look = s => s.mine.part.watchMachines(s.mine.$, s.mine);
  const names = b => b.machines.map(x => x.name);
  await api.report({ takes: true });
  await mini.board();
  await mini.m.advance(5000);
  await look(api);
  assert.deepEqual(names(await mini.board()), ["mini", "studio"]);

  const short = await mini.open("short", "short");
  await short.report({ takes: true });
  await mini.board();
  mini.m.time += 1000;
  await look(short);
  await mini.board();
  assert.equal(mini.joiner.machineOwner, short.instance);
  await short.end();
  await short.client.close();
  await mini.board();
  for (let i = 0; i < 13; i++) { await mini.m.advance(5000); await look(api); }
  const real = Date.now;
  t.mock.method(Date, "now", () => real() + 11_000);
  assert.deepEqual(names(await mini.board()), ["mini", "studio"]);
  assert.equal(mini.joiner.machineOwner, api.instance);
});
