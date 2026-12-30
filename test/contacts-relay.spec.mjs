import assert from "node:assert/strict";
import { test } from "node:test";
import { request } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { connector, contacts, lanRelay, Machine, relay, remote, Session, terminal, TOOL } from "./contacts-fixture.mjs";

const POLL = 4000;
async function joinedMachine(lan, name, code, ids) {
  const m = new Machine();
  const terms = [];
  for (const id of ids) terms.push(await new Session(m, { id, cwd: "/work/" + name + "/" + id, remote }).start());
  return { m, terms, text: await terms[0].slash("join " + lan.address + " " + code + " " + name) };
}
async function people(s) {
  const r = (await s.use(TOOL)).result;
  return r.startsWith("[") ? JSON.parse(r) : [];
}
const count = (s, text) => s.model.filter(x => x.includes(text)).length;
const both = (...ms) => ms.reduce((p, m) => p.then(() => m.advance(POLL)), Promise.resolve());

test("a join code works once and closes after its time, not after wrong tries; only private addresses", async t => {
  const lan = await lanRelay(t, { CONTACTS_RELAY_CODE_MS: "1500" });
  const a = await joinedMachine(lan, "laptop", lan.firstCode, ["a"]);
  assert.match(a.text, /^Joined the relay at 127\.0\.0\.1:\d+ as "laptop"/);
  const b = await joinedMachine(lan, "desk", lan.firstCode, ["b"]);
  assert.match(b.text, /^Not joined: No join code is open/, "the second machine with the same code");
  const late = await lan.newCode();
  await wait(1700);
  assert.match(await b.terms[0].slash("join " + lan.address + " " + late + " desk"), /No join code is open/);
  const code = await lan.newCode();
  for (let i = 0; i < 6; i++) assert.match(await b.terms[0].slash("join " + lan.address + " 22222-2222" + i + " desk"), /Wrong code/);
  assert.match(await b.terms[0].slash("join " + lan.address + " " + code.toLowerCase() + " desk"), /^Joined/);
  const listed = (await lan.cli("list")).text;
  assert.match(listed, /laptop/);
  assert.match(listed, /desk/);
  assert.match(await b.terms[0].slash("join 8.8.8.8:47621 1234-5678"), /^Not an address on this LAN or tailnet/);
  await assert.rejects(fetch("http://" + lan.address + "/hello", { method: "POST", body: "x".repeat(70_000) }), "past 64 KB the connection closes");
  assert.equal((await fetch("http://" + lan.address + "/hello", { method: "POST", body: "{}" })).status, 200);
});

test("/contacts join looks through Tailscale for a relay, and joins one by its name", async t => {
  const lan = await lanRelay(t);
  const m = new Machine();
  const s = await new Session(m, { id: "a", cwd: "/work/laptop/a", remote }).start();
  const peers = {
    p1: { HostName: "Relay-Box", DNSName: "relay-box.example-tailnet.ts.net.", TailscaleIPs: ["100.101.102.103", "fd7a:115c:a1e0::3"], Online: true },
    p2: { HostName: "printer", DNSName: "printer.example-tailnet.ts.net.", TailscaleIPs: ["100.101.102.104"], Online: true },
    p3: { HostName: "phone", DNSName: "phone.example-tailnet.ts.net.", TailscaleIPs: ["100.101.102.105"], Online: false },
  };
  s.processRun = argv => argv[1] === "status" ? { exitCode: 0, stdout: JSON.stringify({ Self: {}, Peer: peers }), stderr: "" } : undefined;
  // The tailnet is make-believe: the relay box is this test's relay, and the printer answers nothing.
  const fetchIt = s.$.http.fetch;
  s.$.http.fetch = (url, init) => fetchIt(url.replace("100.101.102.103:47621", lan.address).replace("100.101.102.104:47621", "127.0.0.1:9"), init);
  const found = await s.slash("join");
  assert.match(found, /relay-box\s+100\.101\.102\.103:47621\s+\/contacts join relay-box <code>/);
  assert.doesNotMatch(found, /printer|phone/);
  assert.match(await s.slash("join Relay-Box.example-tailnet.ts.net " + lan.firstCode + " laptop"), /^Joined the relay at 100\.101\.102\.103:47621 as "laptop"/);
  assert.match(await s.slash(""), /^Joined as "laptop" at 100\.101\.102\.103:47621/);
});

test("a terminal is called by its session name at its machine and picked with @; a rename or a double name never misdirects", async t => {
  const lan = await lanRelay(t);
  const m = new Machine();
  const titled = (id, title) => new Session(m, { id, cwd: "/work/laptop/" + id, remote, title }).start();
  const [a1, a2, a3] = [await titled("a1", "api dev"), await titled("a2", "Api  dev"), await titled("a3")];
  assert.match(await a1.slash("join " + lan.address + " " + lan.firstCode + " laptop"), /^Joined/);
  const b = await joinedMachine(lan, "desk", await lan.newCode(), ["b"]);
  const tb = b.terms[0];
  await both(m, b.m);
  const names = async () => (await people(tb)).filter(p => p.id.startsWith("relay:laptop/shop/")).map(p => p.name).sort();
  const doubled = await names();
  assert.equal(doubled.length, 3);
  assert.match(doubled[0], /^Api-dev~[0-9a-f]{4}@laptop$/);
  assert.match(doubled[1], /^api-dev~[0-9a-f]{4}@laptop$/);
  assert.equal(doubled[2], "shop@laptop", "no title: the project's name");
  await a2.rename("sửa lỗi");
  await both(m, b.m);
  assert.deepEqual(await names(), ["api-dev@laptop", "shop@laptop", "sửa-lỗi@laptop"]);
  assert.deepEqual(await tb.mention("@sửa"), [], "typing never waits for the list");
  await b.m.quiet();
  const rows = await tb.mention("@sửa");
  assert.deepEqual(rows.map(r => r.text), ["@sửa-lỗi@laptop "], "a space after it closes the list");
  assert.match(rows[0].description, /^message session · on laptop · shop/);
  assert.equal((await tb.mention("@laptop")).length, 0, "the project entry has no name to write");
  await tb.rename("lead desk");
  // Between the pick and Enter, the name moves to another terminal: the row still means the one it showed.
  await a2.rename("other");
  await a1.rename("sửa lỗi");
  await both(m, b.m);
  assert.match((await tb.use(TOOL, { to: rows[0].text.trim(), text: "Which branch has the fix?" })).result, /^Sent/);
  await m.advance(POLL * 2);
  assert.deepEqual([a1, a2, a3].map(s => count(s, "Which branch has the fix?")), [0, 1, 0]);
  assert.equal(count(a2, 'name="lead-desk@desk"'), 1, "the sender as it is called everywhere");
  await a2.complete();
  await a2.end();
  assert.match((await tb.use(TOOL, { to: rows[0].text.trim(), text: "Still there?" })).result, /^Not sent: denied\. Terminal laptop · shop · [0-9a-f]{6} is closed/);
  assert.equal(count(a1, "Still there?"), 0);
  await a3.rename("sửa lỗi".normalize("NFD"));
  await both(m, b.m);
  assert.equal((await names()).filter(n => n.startsWith("sửa-lỗi~")).length, 2, "one title in two Unicode forms is one name");
});

test("a removed machine can no longer send or take messages, and the others stop seeing it", async t => {
  const lan = await lanRelay(t);
  const a = await joinedMachine(lan, "laptop", lan.firstCode, ["a"]);
  const b = await joinedMachine(lan, "desk", await lan.newCode(), ["b"]);
  await both(a.m, b.m);
  const [ta, tb] = [a.terms[0], b.terms[0]];
  assert.ok((await people(tb)).some(p => p.id === "relay:laptop/shop"));
  assert.match((await tb.use(TOOL, { to: "relay:laptop/shop", text: "Which branch has the fix?" })).result,
    /^Sent \(id [\w-]+, thread [\w-]+\)\. The answer comes to this terminal by itself/);
  await a.m.advance(POLL * 2);
  assert.equal(count(ta, "Which branch has the fix?"), 1);
  const asked = /<contact-message id="([^"]+)"/.exec(ta.model.find(x => x.includes("Which branch has the fix?")))[1];
  assert.match((await lan.cli("remove", "desk")).text, /desk is removed/);
  assert.match((await ta.use(TOOL, { replyTo: asked, text: "main" })).result, /^Not sent: denied\. The machine that asked was removed/);
  await ta.complete();
  assert.match((await tb.use(TOOL, { to: "relay:laptop/shop", text: "Still there?" })).result, /^Not sent: signin/);
  await b.m.advance(POLL);
  assert.match(await tb.slash(""), /no longer knows "desk"/);
  assert.equal((await people(ta)).some(p => p.id.startsWith("relay:desk")), false);
  await a.m.advance(POLL * 2);
  assert.equal(count(ta, "Still there?"), 0);
});

test("an exact terminal id reaches that terminal only; closed, the sender hears which ones are open", async t => {
  const lan = await lanRelay(t);
  const a = await joinedMachine(lan, "laptop", lan.firstCode, ["a1", "a2", "a3"]);
  const b = await joinedMachine(lan, "desk", await lan.newCode(), ["b"]);
  const [a1, a2, a3] = a.terms;
  const tb = b.terms[0];
  await a2.type("a2 is typed in last");
  await a2.complete();
  await both(a.m, b.m);
  const terminals = (await people(tb)).filter(p => p.id.startsWith("relay:laptop/shop/"));
  assert.equal(terminals.length, 3);
  // A terminal never lists itself, so the one id it does not list is its own.
  const listedBy = async s => new Set((await people(s)).map(p => p.id));
  const [by1, by2] = [await listedBy(a1), await listedBy(a2)];
  const id1 = terminals.find(p => !by1.has(p.id)).id;
  const id2 = terminals.find(p => !by2.has(p.id)).id;
  assert.match((await tb.use(TOOL, { to: id1, text: "For a1 only" })).result, /^Sent/);
  await a.m.advance(POLL * 2);
  assert.deepEqual([count(a1, "For a1 only"), count(a2, "For a1 only"), count(a3, "For a1 only")], [1, 0, 0]);
  const asked = /<contact-message id="([^"]+)"/.exec(a1.model.find(x => x.includes("For a1 only")))[1];
  assert.match((await a1.use(TOOL, { replyTo: asked, text: "Yes, main." })).result, /^Sent/);
  await a1.complete();
  await b.m.advance(POLL * 2);
  assert.equal(count(tb, "Yes, main."), 1, "the answer goes back to the machine that asked");
  await tb.complete();
  assert.match((await tb.use(TOOL, { to: "relay:laptop/shop", text: "For the project" })).result, /^Sent/);
  await a.m.advance(POLL * 2);
  assert.deepEqual([count(a1, "For the project"), count(a2, "For the project"), count(a3, "For the project")], [0, 1, 0]);
  await a2.complete();
  await a1.end();
  a1.kill();
  const closed = (await tb.use(TOOL, { to: id1, text: "Still there?" })).result;
  assert.match(closed, /^Not sent: denied\. Terminal laptop · shop · [0-9a-f]{6} is closed\. Open terminals of shop: /);
  assert.ok(closed.includes(id2));
  // Queued for a busy terminal that then closes: it ends, and no other terminal shows it.
  await a2.type("a long task");
  const lastId = /id ([\w-]+)/.exec((await tb.use(TOOL, { to: id2, text: "Only for a2" })).result)[1];
  await a.m.advance(POLL * 2);
  assert.equal(count(a2, "Only for a2"), 0);
  await a2.end();
  a2.kill();
  await wait(1200);
  await a.m.advance(POLL * 3);
  assert.equal(count(a3, "Only for a2"), 0);
  assert.match((await tb.use(TOOL, { status: lastId })).result, /"state":"ended".*closed before it was shown/);
});

test("a machine renames itself; what is at the relay and what is sent to its old name still arrives", async t => {
  const lan = await lanRelay(t);
  const a = await joinedMachine(lan, "laptop", lan.firstCode, ["a"]);
  const b = await joinedMachine(lan, "desk", await lan.newCode(), ["b"]);
  await both(a.m, b.m);
  const [ta, tb] = [a.terms[0], b.terms[0]];
  await ta.type("a long task");
  await tb.type("a long task");
  assert.match((await tb.use(TOOL, { to: "relay:laptop/shop", text: "Which branch has the fix?" })).result, /^Sent/);
  assert.match((await ta.use(TOOL, { to: "relay:desk/shop", text: "Sent before the rename" })).result, /^Sent/);
  assert.match(await ta.slash("rename desk"), /^Not renamed: desk is taken\./);
  assert.match(await ta.slash("rename Studio"), /^This machine is now "studio"/);
  assert.match(await ta.slash(""), /^Joined as "studio"/);
  await ta.complete();
  await tb.complete();
  await both(a.m, b.m, a.m, b.m);
  assert.equal(count(ta, "Which branch has the fix?"), 1, "queued before the rename");
  const before = tb.model.find(x => x.includes("Sent before the rename"));
  assert.match(before, /name="shop@laptop"/, "its sender's name as it was sent");
  await tb.complete();
  const asked = /<contact-message id="([^"]+)"/.exec(ta.model.find(x => x.includes("Which branch has the fix?")))[1];
  assert.match((await ta.use(TOOL, { replyTo: asked, text: "main" })).result, /^Sent/);
  await ta.complete();
  await b.m.advance(POLL * 2);
  assert.equal(count(tb, "main"), 1);
  await tb.complete();
  assert.match((await tb.use(TOOL, { to: "relay:laptop/shop", text: "To the old name" })).result, /^Sent/);
  await a.m.advance(POLL * 2);
  assert.equal(count(ta, "To the old name"), 1);
  assert.ok((await people(tb)).some(p => p.id === "relay:studio/shop"));
  assert.match(await ta.slash("rename Máy Của Tôi"), /^This machine is now "may-cua-toi"/);
  // Another machine taking the name leaves the old names leading nowhere, not to it.
  await joinedMachine(lan, "may-cua-toi", await lan.newCode(), ["c"]);
  assert.match((await tb.use(TOOL, { to: "relay:laptop/shop", text: "To a name that moved twice" })).result, /No machine called laptop has joined/);
});

test("joined machines see every machine and when it was last seen; a code comes with the line to type", async t => {
  const lan = await lanRelay(t);
  const a = await joinedMachine(lan, "laptop", lan.firstCode, ["a"]);
  const b = await joinedMachine(lan, "desk", await lan.newCode(), ["b"]);
  await both(a.m, b.m);
  const { key } = await b.m.store.get("relay");
  const machines = async () => {
    const got = await (await fetch("http://" + lan.address + "/machines", { method: "POST", headers: { authorization: "Bearer " + key }, body: "{}" })).json();
    assert.equal(got.me, "desk");
    return got.machines.sort((x, y) => x.machine < y.machine ? -1 : 1);
  };
  const online = await machines();
  assert.deepEqual(online.map(m => [m.machine, m.terminals]), [["desk", 1], ["laptop", 1]]);
  assert.ok(online.every(m => m.seen > 0));
  await a.terms[0].end();
  const left = (await machines()).find(m => m.machine === "laptop");
  assert.equal(left.terminals, 0);
  assert.ok(left.seen >= online[1].seen, "kept after its last terminal left");
  await lan.restart();
  assert.equal((await machines()).find(m => m.machine === "laptop").seen, left.seen, "kept on disk");
  assert.match((await lan.cli("list")).text, /laptop .*seen \d+ s ago {2}0 open/);
  const code = await lan.cli("code");
  assert.match(code.text, /^Join code: ([A-Z0-9]{5}-[A-Z0-9]{5}) \(one use, 10 min\)\nOn another machine, in Claude Code: \/contacts join 127\.0\.0\.1:\d+ \1\n$/);
});

test("a field of the wrong type does not stop the relay, and a letter split between packets arrives whole", async t => {
  const lan = await lanRelay(t);
  const a = await joinedMachine(lan, "laptop", lan.firstCode, ["a"]);
  const b = await joinedMachine(lan, "desk", await lan.newCode(), ["b"]);
  await both(a.m, b.m);
  const { key } = await a.m.store.get("relay");
  const call = (path, body) => fetch("http://" + lan.address + path, { method: "POST", headers: { authorization: "Bearer " + key }, body: JSON.stringify(body) });
  const message = { thread: "t-1", kind: "question", terminal: "abcdef", session: "s", project: "p", name: "shop" };
  await lan.newCode();
  assert.equal((await call("/join", { code: { toString: 1 } })).status, 403);
  assert.equal((await call("/send", { ...message, id: "q-bad", to: { toString: 1 }, text: "x" })).status, 400);
  assert.equal((await call("/hello", {})).status, 200);
  const body = Buffer.from(JSON.stringify({ ...message, id: "q-utf", to: "relay:desk/shop", text: "Lỗi ở đâu?" }));
  const cut = body.indexOf(Buffer.from("ỗ")) + 1;
  const status = await new Promise((resolve, reject) => {
    const req = request("http://" + lan.address + "/send", { method: "POST", headers: { authorization: "Bearer " + key, "content-length": body.length } },
      res => { res.resume(); resolve(res.statusCode); }).on("error", reject);
    req.setNoDelay(true);
    req.write(body.subarray(0, cut));
    setTimeout(() => req.end(body.subarray(cut)), 50);
  });
  assert.equal(status, 200);
  await b.m.advance(POLL * 2);
  assert.equal(count(b.terms[0], "Lỗi ở đâu?"), 1);
});

test("a message for a busy terminal outlives a relay restart and shows there", async t => {
  const lan = await lanRelay(t);
  const a = await joinedMachine(lan, "laptop", lan.firstCode, ["a1"]);
  const b = await joinedMachine(lan, "desk", await lan.newCode(), ["b"]);
  await both(a.m, b.m);
  const [a1, tb] = [a.terms[0], b.terms[0]];
  const exact = (await people(tb)).find(p => p.id.startsWith("relay:laptop/shop/")).id;
  await a1.type("a long task");
  assert.match((await tb.use(TOOL, { to: exact, text: "Wait for me" })).result, /^Sent/);
  await a.m.advance(POLL * 2);
  assert.equal(count(a1, "Wait for me"), 0);
  await lan.restart();
  await wait(1500);
  await a1.complete();
  await a.m.advance(POLL * 2);
  assert.equal(count(a1, "Wait for me"), 1);
});

// Which plugin's hooks sit on top depends on the host's load order.
for (const [order, plugins] of [["above", [contacts.register, connector.register]], ["below", [connector.register, contacts.register]]])
test("beside another connector " + order + " it, each keeps its own contacts and messages", async t => {
  const r = await relay(t);
  const lan = await lanRelay(t);
  const m = new Machine();
  const a = await terminal(m, r, "a", { plugins }).start();
  assert.match(await a.slash("join " + lan.address + " " + lan.firstCode + " laptop"), /^Joined/);
  const b = await joinedMachine(lan, "desk", await lan.newCode(), ["b"]);
  const tb = b.terms[0];
  await both(m, b.m);
  const list = await people(a);
  assert.ok(list.some(p => p.id === "example:lead"));
  assert.ok(list.some(p => p.id === "relay:desk/shop"));
  assert.match((await a.use(TOOL, { to: "example:lead", text: "Via the example" })).result, /^Sent/);
  assert.match((await a.use(TOOL, { to: "relay:desk/shop", text: "Via the relay" })).result, /^Sent/);
  await b.m.advance(POLL * 2);
  assert.equal(count(tb, "Via the relay"), 1);
  assert.equal(count(tb, "Via the example"), 0);
  const atExample = (await r.debug()).map(x => x.text);
  assert.ok(atExample.includes("Via the example"));
  assert.equal(atExample.includes("Via the relay"), false);
  await tb.complete();
  assert.equal((await r.post("example:lead", "/send", { id: "q-ex", to: "example:dev", thread: "t-ex", kind: "notice", text: "From the example" })).status, 200);
  await m.advance(POLL * 2);
  assert.equal(count(a, "From the example"), 1);
  await a.complete();
  assert.match((await tb.use(TOOL, { to: "relay:laptop/shop", text: "From the relay" })).result, /^Sent/);
  await m.advance(POLL * 2);
  assert.equal(count(a, "From the relay"), 1);
  assert.match((await a.use(TOOL, { status: "q-ex" })).result, /"state":"shown"/);
});
