import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CHANNEL_DIR } from "../plugin/shared/channel.ts";
import { setup, waitFor } from "./channel-fixture.mjs";

const LISTEN = "mcp__shipgang__listen_as";
const listenAs = (f, name) => f.hooks[LISTEN](f.$, { tool: LISTEN, name }).then(r => r.result);
// The first session turns Local on for the account and listens as @desk.
async function localOn(t) {
  const a = await setup(t);
  assert.equal((await a.change(await a.grants(), { kind: "local", alias: "desk", remember: true })).ok, true);
  const app = await a.client("watcher");
  const idOf = async name => (await app.list()).find(c => c.name === name)?.id;
  return { a, app, idOf };
}

test("an automatic name's id stays with its session over /clear and resume, and never goes to another session", async t => {
  const { a, app, idOf } = await localOn(t);
  const b = await setup(t, a);
  await b.start();
  const first = await idOf("project");
  assert.ok(first);
  await b.end("clear");
  const cleared = randomUUID();
  b.$.session.id = async () => cleared;
  await b.start();
  assert.equal(await idOf("project"), first);
  await b.end();
  const resumed = await setup(t, a, { sessionId: cleared, state: b.state });
  await resumed.start();
  assert.equal(await idOf("project"), first);
  await resumed.end();
  const other = await setup(t, a);
  await other.start();
  assert.equal((await other.grants()).alias, "project");
  assert.notEqual(await idOf("project"), first);
  await assert.rejects(app.question(first, "Anyone?"), /not open/);
});

test("an id's lock folder goes with its receiver", async t => {
  const { a } = await localOn(t);
  const dir = join(a.home, CHANNEL_DIR, "receivers");
  const b = await setup(t, a);
  await b.start();
  const live = readdirSync(dir);
  await b.end();
  await waitFor(t, () => readdirSync(dir).length === live.length - 1);
});

test("sessions of one project starting together end with different names and ids", async t => {
  const { a, app } = await localOn(t);
  const sessions = await Promise.all([1, 2, 3].map(() => setup(t, a)));
  await Promise.all(sessions.map(s => s.start()));
  const contacts = (await app.list()).filter(c => c.name !== "desk");
  assert.deepEqual(contacts.map(c => c.name).sort(), ["project", "project-2", "project-3"]);
  assert.equal(new Set(contacts.map(c => c.id)).size, 3);
});

test("the same session open twice, as with --continue in two terminals, gets a second id", async t => {
  const { a, app } = await localOn(t);
  const b = await setup(t, a);
  await b.start();
  const twin = await setup(t, a, { sessionId: b.sessionId, state: b.state });
  await twin.start();
  const contacts = (await app.list()).filter(c => c.name !== "desk");
  assert.deepEqual(contacts.map(c => c.name).sort(), ["project", "project-2"]);
  assert.equal(new Set(contacts.map(c => c.id)).size, 2);
});

test("with Local on, a name taken on purpose keeps its id for whoever takes it, and is never handed out automatically", async t => {
  const { a, app, idOf } = await localOn(t);
  const lead = await setup(t, a);
  await lead.start();
  assert.equal(await listenAs(lead, "lead"), "Listening as @lead. Every app on this account can ask this session now.");
  assert.equal((await lead.grants()).local, true);
  const id = await idOf("lead");
  assert.ok(id);
  assert.equal(await idOf("project"), undefined);
  await lead.end();
  // The Lead's session closed: a new one whose own name would be @lead gets neither that name nor its id.
  const next = await setup(t, a, { projectName: "lead" });
  await next.start();
  assert.equal((await next.grants()).alias, "lead-2");
  await assert.rejects(app.question(id, "Lead?"), /not open/);
  const again = await setup(t, a);
  await again.start();
  assert.match(await listenAs(again, "lead"), /^Listening as @lead\./);
  assert.equal(await idOf("lead"), id);
  assert.match(await listenAs(next, "lead"), /another live session listens as @lead/);
});

test("with Local on, /shipgang pair with a name taken on purpose listens as it at once", async t => {
  const { a, idOf } = await localOn(t);
  const lead = await setup(t, a);
  await lead.start();
  assert.match(await listenAs(lead, "lead"), /^Listening as @lead./);
  const id = await idOf("lead");
  const other = await setup(t, a);
  await other.start();
  assert.match(await other.pairHere("lead"), /another live session listens as @lead/);
  await lead.end();
  assert.match(await other.pairHere("lead"), /^Listening as @lead./);
  assert.equal(await idOf("lead"), id);
});

test("with Local on, a title never takes a name taken on purpose; one action does", async t => {
  const { a, idOf } = await localOn(t);
  const lead = await setup(t, a);
  await lead.start();
  assert.match(await listenAs(lead, "review"), /^Listening as @review\./);
  const id = await idOf("review");
  await lead.end();
  const b = await setup(t, a, { title: "review" });
  await b.start();
  assert.equal((await b.grants()).alias, "review-2");
  assert.equal(await idOf("review"), undefined);
  assert.match(await b.pairHere("review"), /^Listening as @review\./);
  assert.equal(await idOf("review"), id);
});

test("Stop here holds for a name taken on purpose until the person listens again", async t => {
  const { a } = await localOn(t);
  const lead = await setup(t, a);
  await lead.start();
  assert.match(await listenAs(lead, "review"), /^Listening as @review\./);
  assert.equal((await lead.change(await lead.grants(), { kind: "off" })).ok, true);
  await lead.end();
  const resumed = await setup(t, a, { sessionId: lead.sessionId, state: lead.state });
  await resumed.start();
  assert.equal((await resumed.grants()).alias, undefined);
  // The model cannot undo the person's Stop here; what the person types can.
  assert.match(await listenAs(resumed, "review"), /^Not done: the person stopped sharing in this session\./);
  assert.equal((await resumed.grants()).alias, undefined);
  assert.match(await resumed.pairHere("review"), /^Listening as @review\./);
  await resumed.end();
  const again = await setup(t, a, { sessionId: lead.sessionId, state: lead.state });
  await again.start();
  assert.equal((await again.grants()).alias, "review");
});

test("a session that cannot take its name keeps an automatic one, and names are per project", async t => {
  const { a, idOf } = await localOn(t);
  const lead = await setup(t, a);
  await lead.start();
  assert.match(await listenAs(lead, "review"), /^Listening as @review\./);
  // The same session open twice: only one listens as the name, the other as itself.
  const twin = await setup(t, a, { sessionId: lead.sessionId, state: lead.state });
  await twin.start();
  assert.equal((await twin.grants()).alias, "project");
  assert.match(await listenAs(twin, "review"), /another live session listens as @review/);
  assert.equal((await twin.grants()).alias, "project");
  // A start that fails after the automatic listener gave way brings that one back, with its id.
  const before = await idOf("project");
  failOnce(twin);
  assert.match(await listenAs(twin, "free"), /^Not done/);
  assert.equal((await twin.grants()).alias, "project");
  assert.equal(await idOf("project"), before);
  const other = await setup(t, a, { projectName: "other" });
  mkdirSync(join(a.home, "other"));
  other.$.session.cwd = async () => join(a.home, "other");
  await other.start();
  assert.match(await listenAs(other, "review"), /^Listening as @review\./);
  assert.ok(await idOf("review"));
});

test("asked for on purpose, a session's own automatic name is taken, and keeps its contact for the sessions after", async t => {
  for (const ask of [b => listenAs(b, "project"), b => b.pairHere("project")]) {
    const { a, idOf } = await localOn(t);
    const b = await setup(t, a);
    await b.start();
    assert.equal((await b.grants()).alias, "project");
    assert.equal(await ask(b), "Listening as @project. Every app on this account can ask this session now.");
    assert.equal((await b.grants()).alias, "project");
    const id = await idOf("project");
    assert.ok(id);
    await b.end();
    const next = await setup(t, a);
    await next.start();
    assert.notEqual((await next.grants()).alias, "project");
    assert.match(await listenAs(next, "project"), /^Listening as @project\./);
    assert.equal(await idOf("project"), id);
  }
});

// A session with an app paired as @review, gone; review is now a name with a paired app, not open to every app.
async function pairedReview(t) {
  const { a, app, idOf } = await localOn(t);
  const owner = await setup(t, a);
  assert.equal((await owner.pair(app, "review")).ok, true);
  await owner.end();
  return { a, idOf };
}
const onOpen = (f, act) => {
  const { fetch } = f.$.http;
  f.$.http.fetch = async (url, init) => {
    if (url.endsWith("/listen/open")) { f.$.http.fetch = fetch; act(); }
    return fetch(url, init);
  };
};
const failOnce = f => onOpen(f, () => { throw new Error("open failed"); });

test("an automatic listener that cannot come back after a failed start says so", async t => {
  const { a } = await localOn(t);
  const b = await setup(t, a);
  await b.start();
  const { id } = b.$.session;
  onOpen(b, () => {
    b.$.session.id = async () => { b.$.session.id = id; throw new Error("session unavailable"); };
    throw new Error("open failed");
  });
  assert.match(await listenAs(b, "free"), /^Not done/);
  assert.equal((await b.grants()).alias, undefined);
  assert.ok(b.$.ui.toasts.includes("Local not started again · open Settings → App access"));
});

test("a failed start of a name with a paired app leaves the session its automatic listener", async t => {
  const { a, idOf } = await pairedReview(t);
  const b = await setup(t, a);
  await b.start();
  const before = await idOf("project");
  assert.ok(before);
  failOnce(b);
  assert.match(await listenAs(b, "review"), /^Not done/);
  assert.equal((await b.grants()).alias, "project");
  failOnce(b);
  assert.doesNotMatch(await b.pairHere("review"), /^Listening/);
  assert.equal((await b.grants()).alias, "project");
  assert.equal(await idOf("project"), before);
  assert.match(await b.pairHere("review"), /^Listening as @review\./);
});

test("of two sessions taking one paired name, the one that lost keeps its automatic listener", async t => {
  const { a } = await pairedReview(t);
  const [b, c] = await Promise.all([setup(t, a), setup(t, a)]);
  await Promise.all([b.start(), c.start()]);
  const automatic = [(await b.grants()).alias, (await c.grants()).alias];
  const results = await Promise.all([listenAs(b, "review"), listenAs(c, "review")]);
  assert.equal(results.filter(r => r.startsWith("Listening as @review")).length, 1);
  const lost = results[0].startsWith("Listening") ? 1 : 0;
  assert.match(results[lost], /^Not done/);
  assert.equal((await [b, c][lost].grants()).alias, automatic[lost]);
  assert.equal((await [b, c][1 - lost].grants()).alias, "review");
});

test("a name meant to be open to every app is not listened as once Local went off meanwhile", async t => {
  const { a } = await localOn(t);
  const b = await setup(t, a);
  assert.equal((await a.change(await a.grants(), { kind: "all-off" })).ok, true);
  const result = await b.change(await b.grants(), { kind: "listen", alias: "fresh", open: true });
  assert.equal(result.ok, false);
  assert.match(result.message, /Local is off now/);
  assert.equal((await b.grants()).alias, undefined);
});

test("a contact on this machine carries its project folder; a path the SDK cannot carry is left out", async t => {
  const { a, app } = await localOn(t);
  const b = await setup(t, a);
  await b.start();
  assert.equal((await app.list()).find(c => c.name === "project")?.folder, join(b.home, "project"));
  const deep = await setup(t, a, { projectName: "deep" });
  deep.$.session.cwd = async () => "/" + "x".repeat(1100);
  await deep.start();
  const contact = (await app.list()).find(c => c.name === "deep");
  assert.ok(contact);
  assert.equal(contact.folder, undefined);
});
