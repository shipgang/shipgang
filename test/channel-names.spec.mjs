import { test } from "node:test";
import assert from "node:assert/strict";
import { answer, setup, waitFor } from "./channel-fixture.mjs";

const LISTEN = "mcp__shipgang__listen_as";
const listenAs = (f, name) => f.hooks[LISTEN](f.$, { tool: LISTEN, ...name !== undefined && { name } }).then(r => r.result);

test("/shipgang pair listens under the person's title, else the project's name, numbered when a live session has it", async t => {
  const a = await setup(t, undefined, { title: "review desk" });
  assert.equal(await a.pairHere(), "Listening as @review-desk for 5 minutes. Pair from the app now, then press Allow above the prompt.");
  const b = await setup(t, a, { title: "review desk" });
  assert.match(await b.pairHere(), /^Listening as @review-desk-2 /);
  const c = await setup(t, a);
  assert.match(await c.pairHere(), /^Listening as @project /);
  // A Local session holds no name of the project; apps still find it by its name.
  const local = await setup(t, a);
  assert.equal((await local.change(await local.grants(), { kind: "local", alias: "solo" })).ok, true);
  const d = await setup(t, a, { title: "solo" });
  assert.match(await d.pairHere(), /^Listening as @solo-2 /);
  const e = await setup(t, a);
  assert.equal(await e.pairHere("bench@laptop"), "Not a name. No @ in a name: other machines see it as name@machine.");
  assert.equal(await e.pairHere("b".repeat(101)), "Not a name: use one line of text.", "at most 100, as the protocol's names");
  assert.equal((await e.change(await e.grants(), { kind: "local", alias: "so@lo" })).message, "No @ in a name: other machines see it as name@machine.");
  assert.match(await e.pairHere("bench"), /^Listening as @bench /);
  assert.match(await e.pairHere("other"), /^Already listening as @bench\./);
  assert.match(await local.pairHere(), /^Local sharing is on here/);
});

test("the name is read once: a later /rename keeps the name and contact the app knows", async t => {
  const a = await setup(t, undefined, { title: "desk" });
  const app = await a.client("demo");
  assert.equal((await a.pair(app, "desk")).ok, true);
  const before = (await app.list()).find(c => c.name === "desk")?.id;
  a.named.alive.title = "renamed";
  assert.match(await a.pairHere(), /^Listening as @desk /);
  assert.equal((await a.grants()).alias, "desk");
  assert.equal((await app.list()).find(c => c.name === "desk")?.id, before);
  const { q, ticket } = await a.question(app, { to: "desk" });
  assert.equal((await a.hooks[answer](a.$, { ticket, answer: "Still here" })).result, "Reply sent.");
  assert.equal((await q.wait()).text, "Still here");
});

test("listen_as without a name or with the session's own opens the window; another name must be paired", async t => {
  const a = await setup(t, undefined, { title: "desk" });
  assert.equal(await listenAs(a, "lead@laptop"), "Not done. No @ in a name: other machines see it as name@machine.");
  assert.match(await listenAs(a, "lead"), /no app is paired with @lead in this project/);
  assert.match(await listenAs(a), /^Listening as @desk for 5 minutes/);
  assert.match(await listenAs(a, "desk"), /^Listening as @desk for 5 minutes/);
  assert.equal((await a.grants()).alias, "desk");
});

test("a new session with another title still takes an old paired name with listen_as", async t => {
  const a = await setup(t, undefined, { title: "lead" });
  const app = await a.client("demo");
  assert.equal((await a.pair(app, "lead")).ok, true);
  await a.end();
  const b = await setup(t, a, { title: "something else" });
  await b.start();
  assert.equal((await b.grants()).alias, undefined);
  assert.match(await listenAs(b, "lead"), /^Listening as @lead\./);
  const { q, ticket } = await b.question(app, { to: "lead" });
  assert.equal((await b.hooks[answer](b.$, { ticket, answer: "Here" })).result, "Reply sent.");
  assert.equal((await q.wait()).text, "Here");
});

test("/shipgang pair with a name the project took listens as it at once, never over a live holder", async t => {
  const a = await setup(t, undefined, { title: "lead" });
  const app = await a.client("demo");
  assert.equal((await a.pair(app, "lead")).ok, true);
  const b = await setup(t, a, { title: "something else" });
  await b.start();
  assert.match(await b.pairHere("lead"), /another live session listens as @lead/);
  await a.end();
  assert.equal(await b.pairHere("lead"), "Listening as @lead. Its paired apps can ask this session now. New apps can ask to pair too: press Allow above the prompt.");
  const newcomer = await b.client("newcomer");
  newcomer.question("lead", "Pairing check").catch(() => {});
  await waitFor(t, async () => (await b.grants()).requests.some(r => r.app === "newcomer"));
  const { q, ticket } = await b.question(app, { to: "lead" });
  assert.equal((await b.hooks[answer](b.$, { ticket, answer: "Here" })).result, "Reply sent.");
  assert.equal((await q.wait()).text, "Here");
});

test("a title equal to a remembered name never takes it, as a hook can set titles too", async t => {
  const a = await setup(t);
  assert.equal((await a.pair(await a.client("demo"), "lead")).ok, true);
  await a.end();
  const b = await setup(t, a, { title: "lead" });
  await b.start();
  assert.equal((await b.grants()).alias, undefined);
  assert.equal(await b.pairHere("lead"), "Listening as @lead. Its paired apps can ask this session now. New apps can ask to pair too: press Allow above the prompt.");
});

test("a Kept name an app paired with since the row was drawn is not forgotten", async t => {
  const a = await setup(t);
  const app = await a.client("demo");
  assert.equal((await a.pair(app, "lead")).ok, true);
  assert.equal((await a.change(await a.grants(), { kind: "revoke", app: "demo", alias: "lead" })).ok, true);
  await a.end();
  const b = await setup(t, a);
  const drawn = await b.grants();
  assert.deepEqual(drawn.kept, ["lead"]);
  const c = await setup(t, a);
  assert.equal((await c.pair(app, "lead")).ok, true);
  await c.end();
  const result = await b.change(drawn, { kind: "forget", app: "", alias: "lead" });
  assert.equal(result.ok, false);
  assert.match(result.message, /has a paired app now/);
  assert.ok((await b.grants()).remembered.some(r => r.name === "lead" && r.apps.includes("demo")));
});

test("a slower, older read of pairing requests never brings back one that ended", async t => {
  const f = await setup(t);
  assert.match(await f.pairHere("desk"), /^Listening as @desk /);
  const [one, two] = await Promise.all([f.client("one"), f.client("two")]);
  one.question("desk", "Pairing check").catch(() => {});
  await waitFor(t, () => f.requests().length === 1);
  // The next read of the requests answers only once let go, after a newer one.
  const run = f.$.process.run;
  let letGo;
  const held = new Promise(resolve => { letGo = resolve; });
  f.$.process.run = async (argv, options) => {
    const result = await run(argv, options);
    if (argv.at(-1) === "control" && JSON.parse(options.stdin).data.op === "state") {
      f.$.process.run = run;
      await held;
    }
    return result;
  };
  two.question("desk", "Pairing check").catch(() => {});
  await waitFor(t, () => f.$.process.run === run);
  assert.equal((await f.answer(f.requests().find(r => r.app === "one").id, false)).ok, true);
  await waitFor(t, () => f.requests().map(r => r.app).join() === "two");
  letGo();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual(f.requests().map(r => r.app), ["two"]);
});

test("the board and pane resolve the same pending SDK request only once, in its own session", async t => {
  const a = await setup(t);
  const b = await setup(t, a);
  await a.pairHere("first");
  await b.pairHere("second");
  const app = await a.client("notes");
  const asked = app.question("first", "Pairing check");
  await waitFor(t, () => a.requests().length === 1);
  const { id, code } = a.requests()[0];
  assert.equal(code, app.pairs.at(-1).code);
  assert.equal((await b.boardAnswer(id, false)).state, "refused");
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal((await a.boardAnswer(id, true)).state, "done");
  assert.equal((await a.answer(id, false)).ok, false);
  assert.ok(await asked);
  assert.deepEqual((await a.grants()).apps, ["notes"]);
  assert.deepEqual((await b.grants()).apps, []);
});

test("an app asking to pair is answered with one press, and the typed form needs no code", async t => {
  const f = await setup(t);
  assert.match(await f.pairHere("desk"), /^Listening as @desk /);
  const app = await f.client("demo");
  const refused = app.question("desk", "Pairing check");
  await waitFor(t, () => f.requests().length === 1);
  assert.equal(f.requests()[0].app, "demo");
  assert.equal((await f.answer(f.requests()[0].id, false)).ok, true);
  await assert.rejects(refused);
  await waitFor(t, () => f.requests().length === 0);
  const allowed = app.question("desk", "Pairing check");
  await waitFor(t, () => f.requests().length === 1);
  assert.match(await f.run("share desk --interactive --app demo"), /^Paired demo with @desk/);
  assert.ok(await allowed);
});
