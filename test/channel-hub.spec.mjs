import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { answer, crash, gone, hubPid, root, setup, shared, waitFor } from "./channel-fixture.mjs";

const local = { kind: "local", alias: "review" };
const names = async gang => (await gang.list()).map(c => c.name).sort();
const listening = (t, f) => waitFor(t, async () => (await f.grants()).listening);
const start = (bin, home) => promisify(execFile)(process.execPath, [bin, "start"], { env: { HOME: home }, timeout: 30_000 });
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function newer(home) {
  const dir = join(home, "newer");
  cpSync(join(root, "plugin/dist"), dir, { recursive: true });
  writeFileSync(join(dir, "build.json"), JSON.stringify({ built: JSON.parse(readFileSync(join(dir, "build.json"), "utf8")).built + 1 }));
  return start(join(dir, "hub.mjs"), home);
}
// Another request for a session's events, as when Claude Code's ten minutes for one are over.
const renew = async ({ $, host }, signal) => {
  const { socket, key } = host();
  return JSON.parse((await $.http.fetch("http://hub/listen/next", { method: "POST", body: JSON.stringify({ key, after: 0 }), socketPath: socket, timeoutMs: 5000, signal })).text);
};

test("sessions share one background process, and each ends alone, also two terminals on one session", async t => {
  const a = await shared(t), twin = await setup(t, a, { sessionId: a.sessionId, state: a.state }), c = await setup(t, a);
  for (const [f, alias] of [[twin, "twin"], [c, "c"]]) assert.equal((await f.change(await f.grants(), { kind: "local", alias })).ok, true);
  const pid = hubPid(a.home);
  assert.deepEqual(await names(a.app), ["c", "review", "twin"]);
  const { ticket, q } = await twin.question(a.app, { to: "twin" });
  await a.end();
  assert.deepEqual(await names(a.app), ["c", "twin"]);
  assert.equal((await twin.hooks[answer](twin.$, { ticket, answer: "Still here" })).result, "Reply sent.");
  assert.equal((await q.wait()).text, "Still here");
  assert.equal(hubPid(a.home), pid);
});

test("a session that is killed leaves its name within two seconds, with nothing said", async t => {
  const a = await shared(t), b = await setup(t, a);
  a.die();
  const since = Date.now();
  await waitFor(t, async () => !(await names(a.app)).length);
  assert.equal((await b.change(await b.grants(), local)).ok, true);
  assert.ok(Date.now() - since < 2000, "took " + (Date.now() - since) + " ms");
});

test("the next request takes the place of the one before in the middle of an answer, and nothing is lost or told twice", async t => {
  const f = await shared(t);
  const { ticket, q } = await f.ask();
  assert.deepEqual((await renew(f)).events, [], "the session asked again at once, and this one is let go");
  const { fetch } = f.$.http;
  let renewed;
  f.$.http.fetch = (url, init) => {
    if (init.body.includes('"op":"answer"')) { f.$.http.fetch = fetch; renewed = renew(f); }
    return fetch(url, init);
  };
  assert.equal((await f.hooks[answer](f.$, { ticket, answer: "Once" })).result, "Reply sent.");
  await renewed;
  assert.equal((await q.wait()).text, "Once");
  const again = await f.ask();
  assert.equal((await f.hooks[answer](f.$, { ticket: again.ticket, answer: "Twice" })).result, "Reply sent.");
});

test("a request that breaks off alone costs nothing: the session asks again and the open question stays", async t => {
  const f = await shared(t);
  const { ticket, q } = await f.ask();
  const { key } = f.host();
  f.breakOff();
  // Longer than the background process waits for the next request.
  await wait(1500);
  assert.equal(f.host().key, key);
  assert.equal((await f.hooks[answer](f.$, { ticket, answer: "Kept" })).result, "Reply sent.");
  assert.equal((await q.wait()).text, "Kept");
});

test("a crash in the middle of a question ends it unknown, never sent again, and the session listens again", async t => {
  const f = await shared(t);
  const { ticket, q } = await f.ask();
  let wakes = 0;
  const { run } = f.$.process;
  f.$.process.run = (argv, options) => { if (argv.at(-1) === "wake") wakes++; return run(argv, options); };
  await crash(t, f.home);
  await listening(t, f);
  assert.ok((await f.hooks[answer](f.$, { ticket, answer: "Too late" })).deny);
  assert.equal((await q.wait()).state, "unknown");
  assert.equal(wakes, 0);
  const next = await f.ask();
  await f.hooks[answer](f.$, { ticket: next.ticket, answer: "Back" });
  assert.equal((await next.q.wait()).text, "Back");
});

test("a newer one takes the place only once no question is open; the older one works on until then", async t => {
  const f = await shared(t), other = await setup(t, f);
  const pid = hubPid(f.home);
  const { ticket, q } = await f.ask();
  await newer(f.home);
  assert.equal(hubPid(f.home), pid);
  assert.equal((await other.change(await other.grants(), { kind: "local", alias: "other" })).ok, true);
  const second = await other.question(f.app, { to: "other" });
  assert.equal((await f.hooks[answer](f.$, { ticket, answer: "First" })).result, "Reply sent.");
  assert.equal((await q.wait()).text, "First");
  assert.ok(!gone(pid));
  assert.equal((await other.hooks[answer](other.$, { ticket: second.ticket, answer: "Second" })).result, "Reply sent.");
  assert.equal((await second.q.wait()).text, "Second");
  await waitFor(t, () => gone(pid));
  await listening(t, f);
  await listening(t, other);
  assert.notEqual(hubPid(f.home), pid);
  assert.deepEqual(await names(f.app), ["other", "review"]);
});

test("an app that is suspended while it waits keeps neither the name nor the background process", async t => {
  const f = await shared(t), pid = hubPid(f.home);
  const app = spawn(process.execPath, ["--input-type=module", "-e", `import { openGang } from ${JSON.stringify(join(root, "sdk/src/gang.ts"))};
    const gang = await openGang({ name: "stuck", join: false }, ${JSON.stringify(f.home)});
    const q = await gang.question("review", "Anyone?", { waitMs: 600_000 });
    await q.send();
    setTimeout(() => console.log("waits"), 500);
    await q.wait();`], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => { app.kill("SIGKILL"); });
  await once(app.stdout, "data");
  process.kill(app.pid, "SIGSTOP");
  const since = Date.now();
  await f.end();
  const next = await setup(t, f);
  assert.equal((await next.change(await next.grants(), local)).ok, true);
  assert.ok(Date.now() - since < 5000, "took " + (Date.now() - since) + " ms");
  await newer(f.home);
  await waitFor(t, () => gone(pid));
  await listening(t, next);
});

test("asked to leave, it stays until the app has its answer", async t => {
  const f = await shared(t), pid = hubPid(f.home);
  const { ticket, q } = await f.ask();
  await newer(f.home);
  assert.equal((await f.hooks[answer](f.$, { ticket, answer: "42" })).result, "Reply sent.");
  await wait(1000);
  assert.ok(!gone(pid));
  const { state, text } = await q.status();
  assert.deepEqual({ state, text }, { state: "answered", text: "42" });
  await waitFor(t, () => gone(pid));
});

test("a session whose next request comes late listens again by itself", async t => {
  const f = await shared(t);
  const { fetch } = f.$.http, { key } = f.host();
  let late = 2000;
  f.$.http.fetch = async (url, init) => {
    if (url.endsWith("/listen/next")) { const ms = late; late = 0; await wait(ms); }
    return fetch(url, init);
  };
  f.breakOff();
  await waitFor(t, () => f.host()?.key !== key);
  await listening(t, f);
  assert.deepEqual(await names(f.app), ["review"]);
  assert.ok(!f.$.ui.toasts.includes("Interactive sharing stopped"));
});

test("after a crash a name goes back to the session that had it, not to the one that waits for it", async t => {
  const f = await setup(t), waits = await setup(t, f);
  assert.equal((await f.pair(await f.client("demo"), "lead")).ok, true);
  assert.equal((await waits.change(await waits.grants(), { kind: "listen", alias: "lead" })).ok, true);
  for (let i = 0; i < 4; i++) {
    await waitFor(t, () => waits.grants().then(g => g.waiting, () => false));
    await crash(t, f.home);
    await waitFor(t, async () => (await f.grants()).listening || (await waits.grants()).listening);
    assert.equal((await f.grants()).listening, true, "crash " + i);
  }
});

test("crashes more than a minute apart do not add up: each time the session is back at once", async t => {
  const f = await shared(t), { now } = f.$.clock;
  for (let i = 1; i <= 6; i++) {
    f.$.clock.now = () => now() + i * 61_000;
    await crash(t, f.home);
    await listening(t, f);
  }
});

test("revoking an app that is not there says so, and the others stay", async t => {
  const f = await setup(t);
  assert.equal((await f.pair(await f.client("demo"), "lead")).ok, true);
  assert.deepEqual(await f.change(await f.grants(), { kind: "revoke", app: "dmeo", alias: "lead" }), { ok: false, message: "No matching app. Refresh App access." });
  await crash(t, f.home);
  await listening(t, f);
  assert.deepEqual((await f.grants()).apps, ["demo"]);
});

test("an app whose revoke lost its answer stays out once it is revoked again, also after a crash", async t => {
  const f = await setup(t);
  for (const name of ["demo", "kept"]) assert.equal((await f.pair(await f.client(name), "lead")).ok, true);
  const { fetch } = f.$.http;
  const revoke = async () => f.change(await f.grants(), { kind: "revoke", app: "demo", alias: "lead" }).catch(() => ({}));
  f.$.http.fetch = async (url, init) => {
    const result = await fetch(url, init);
    if (init.body.includes('"op":"revoke"')) throw new Error("Timed out");
    return result;
  };
  assert.notEqual((await revoke()).ok, true);
  f.$.http.fetch = fetch;
  assert.deepEqual(await revoke(), { ok: true, message: "Revoked demo." });
  await crash(t, f.home);
  await listening(t, f);
  assert.deepEqual((await f.grants()).apps, ["kept"]);
});

test("a crash around a revoke never lets the app in again", async t => {
  for (const at of ["before it is known", "before it is saved"]) {
    const f = await setup(t);
    const [app, kept] = [await f.client("demo"), await f.client("kept")];
    for (const gang of [app, kept]) assert.equal((await f.pair(gang, "lead")).ok, true);
    const { fetch } = f.$.http, { set } = f.$.store;
    if (at === "before it is known") f.$.http.fetch = async (url, init) => {
      const result = await fetch(url, init);
      if (init.body.includes('"op":"revoke"')) { await crash(t, f.home); throw new Error("Connection lost"); }
      return result;
    };
    else f.$.store.set = async (...args) => { f.$.store.set = set; await crash(t, f.home); return set(...args); };
    const { ok } = await f.change(await f.grants(), { kind: "revoke", app: "demo", alias: "lead" });
    f.$.http.fetch = fetch;
    if (ok) {
      await listening(t, f);
      assert.deepEqual((await f.grants()).apps, ["kept"]);
    } else {
      await waitFor(t, () => f.$.ui.toasts.includes("Interactive sharing stopped"));
      assert.equal(f.host(), undefined, "the person is told, and decides again");
    }
    assert.equal(ok, at === "before it is saved");
  }
});

test("where a request is refused on its way, sharing says what it cannot reach and why", async t => {
  const f = await setup(t);
  const { fetch } = f.$.http;
  const said = async answers => {
    f.$.http.fetch = answers;
    return (await f.change(await f.grants(), local)).message;
  };
  const why = "This session cannot reach ShipGang's background process: Network access is off for plugins";
  assert.equal(await said(async () => { throw new Error("Network access is off for plugins\n  at fetch"); }), why);
  assert.equal(await said(async () => ({ ok: false, status: 403, text: "Network access is off for plugins" })), why);
  // Not a refusal: that one was leaving, and the next one is asked.
  let left = 0;
  assert.match(await said(async (url, init) => left++ ? fetch(url, init) : { ok: false, status: 503, text: '{"error":"It is leaving"}' }), /^Sharing @review/);
});

test("a home whose path is too long for a socket is told so, and nothing starts", async t => {
  const { home } = await setup(t);
  const { stdout } = await start(join(root, "plugin/dist/hub.mjs"), join(home, "x".repeat(100)));
  assert.deepEqual(JSON.parse(stdout), { error: "Private socket path exceeds 100 bytes. Use a shorter home directory." });
  assert.equal(hubPid(join(home, "x".repeat(100))), undefined);
});
