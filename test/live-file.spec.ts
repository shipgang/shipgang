// The live file the Orca panel reads: how it is written, bounded and cleaned, and what the session and its agents put in it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { processStarts } from "../src/platform/processes.ts";
import { FILE_MAX, type LiveFile } from "../src/live/format.ts";

process.env.SHIPGANG_HOME = mkdtempSync(join(tmpdir(), "sg-live-"));
const { LiveWriter, sweep, WRITE_MS } = await import("../src/live/writer.ts");
const { Live } = await import("../src/mcp/live.ts");
const { Fleet } = await import("../src/mcp/fleet.ts");

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const folder = () => join(mkdtempSync(join(tmpdir(), "sg-live-")), "v1", "live");
const session = { id: "s1", name: "alpha", cwd: "/tmp" };
const read = (path: string) => JSON.parse(readFileSync(path, "utf8")) as LiveFile;
// Live files are named for their instance, a UUID.
const uid = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const talk = (i: number, text = "t" + i) => ({ id: randomUUID(), at: Date.now(), kind: "message" as const, to: { kind: "name" as const, name: "b" }, text });

test("a burst of changes is one write per 250 ms, private and whole", async () => {
  const dir = folder();
  let state = { session, talk: [] as ReturnType<typeof talk>[], agents: [] };
  const w = new LiveWriter(dir, () => state);
  // Each write renames a new file into place; writes are further apart than these looks.
  let writes = 0, ino = 0;
  const look = () => { const now = statSync(w.path, { throwIfNoEntry: false })?.ino ?? 0; if (now && now !== ino) { writes++; ino = now; } };
  for (let i = 0; i < 50; i++) {
    state = { ...state, talk: [...state.talk, talk(i)] };
    w.changed();
    await sleep(2);
    look();
  }
  await sleep(WRITE_MS * 2);
  look();
  assert.ok(writes >= 1 && writes <= 3, "writes: " + writes);
  assert.equal(read(w.path).talk.length, 50);
  assert.equal(statSync(w.path).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(dir), [w.instance + ".json"]);
  w.changed();
  await sleep(WRITE_MS * 2);
  assert.equal(statSync(w.path).ino, ino, "an unchanged state is not written again");
  w.close();
  assert.deepEqual(readdirSync(dir), [w.instance + ".ended"]);
});

test("the file stays within its limits", async () => {
  const dir = folder();
  const old = { ...talk(0), at: Date.now() - 2 * 3_600_000 };
  const many = Array.from({ length: 400 }, (_, i) => talk(i, "x".repeat(900)));
  const w = new LiveWriter(dir, () => ({ session, talk: [old, ...many], agents: [] }));
  w.flush();
  const file = read(w.path);
  assert.ok(readFileSync(w.path).length <= FILE_MAX);
  assert.ok(file.talk.length > 0 && file.talk.length <= 200);
  assert.ok(!file.talk.some(t => t.id === old.id), "older than an hour is dropped");
  assert.equal(file.talk.at(-1)!.id, many.at(-1)!.id, "the newest are kept");
  w.close();
});

test("a folder others can read is never written into", () => {
  const dir = folder();
  mkdirSync(dir, { recursive: true, mode: 0o755 });
  chmodSync(dir, 0o755);
  const w = new LiveWriter(dir, () => ({ session, talk: [], agents: [] }));
  w.flush();
  assert.deepEqual(readdirSync(dir), []);
});

test("no process listing leaves every start unknown; a partial one identifies only the rows it gives", () => {
  assert.equal(processStarts("").get(42), undefined);
  const starts = processStarts("   42 Fri Jan  1 01:02:03 2027\n   43 unavailable\n");
  assert.deepEqual([...starts], [[42, Date.UTC(2027, 0, 1, 1, 2, 3)]]);
});

test("a reader in another time zone still knows a running process", () => {
  const reader = fileURLToPath(new URL("../src/live/reader.ts", import.meta.url));
  const files = JSON.stringify([{ pid: process.pid, started: Math.round(performance.timeOrigin) }]);
  const script = "import { current } from " + JSON.stringify(reader) + "; console.log((await current(" + files + ")).length);";
  for (const TZ of ["Asia/Tokyo", "America/Los_Angeles"]) {
    const out = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, TZ }, encoding: "utf8" });
    assert.equal(out.stdout.trim(), "1", TZ + ": " + out.stderr);
  }
});

test("at start, files of gone or reused processes go; live ones stay", async () => {
  const dir = folder();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid!;
  const file = (name: string, pid: number, started: number) => writeFileSync(join(dir, name + ".json"),
    JSON.stringify({ v: 1, instance: name, pid, started, at: Date.now(), session, talk: [talk(1)], agents: [], answers: [{ id: uid(9), at: 1, state: "done", line: "/shipgang join sg1.code" }] }), { mode: 0o600 });
  const [gone, reused, alive, own, left] = [uid(1), uid(2), uid(3), uid(4), uid(5)];
  file(gone, dead, 1);
  file(reused, process.pid, 1);
  file(alive, process.pid, Math.round(performance.timeOrigin));
  file(own, dead, 1);
  const past = new Date(Date.now() - 120_000);
  const { utimesSync } = await import("node:fs");
  for (const name of [".gone.1.tmp", left + ".req", left + ".ping", "." + left + ".x.taken", "." + left + ".x.withdrawn", alive + ".req"]) {
    writeFileSync(join(dir, name), "", { mode: 0o600 });
    utimesSync(join(dir, name), past, past);
  }
  const hour = new Date(Date.now() - 3_700_000);
  writeFileSync(join(dir, left + ".ended"), "", { mode: 0o600 });
  utimesSync(join(dir, left + ".ended"), hour, hour);
  await sweep(dir, own);
  // A request for a running session stays: only that session takes it.
  assert.deepEqual(readdirSync(dir).sort(), [gone + ".ended", reused + ".ended", alive + ".json", alive + ".req", own + ".json"].sort());
  assert.equal(read(join(dir, gone + ".ended")).talk.length, 1, "its talk waits for the conversation to be opened again");
  assert.ok(!readFileSync(join(dir, gone + ".ended"), "utf8").includes("sg1."), "an invite it gave does not");
});

test("a name becomes an address only when one live session holds it", () => {
  const dir = folder();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const other = (n: number, holder: string, address: string) => writeFileSync(join(dir, uid(n) + ".json"), JSON.stringify({
    v: 1, instance: uid(n), pid: process.pid, started: 1, at: Date.now(), session: { id: "s" + n, name: holder, cwd: "/", address }, talk: [], agents: [] }), { mode: 0o600 });
  other(2, "builder", "uds:/tmp/b.sock");
  other(3, "twin", "uds:/tmp/c.sock");
  other(4, "twin", "uds:/tmp/d.sock");
  const live = new Live(new Fleet({}), dir);
  const at = Date.now();
  const sent = (to: string, extra = {}) => ({ id: randomUUID(), at, to, ...extra });
  live.report({ session: { ...session, address: "/tmp/self.sock" }, talk: [
    sent("builder [5cd6ac]", { text: "Review please", delivered: true }), sent("twin"), sent("uds:/tmp/x.sock"),
    sent("abaf8d4c336b0abd2", { by: "a77ecb39916c482b5" }), sent("main"), sent("lead", { contact: true }),
  ] });
  assert.deepEqual(live.state().talk.map(t => "to" in t && t.to), [
    { kind: "address", address: "uds:/tmp/b.sock" }, { kind: "name", name: "twin" }, { kind: "address", address: "uds:/tmp/x.sock" },
    { kind: "subagent", id: "abaf8d4c336b0abd2" }, { kind: "address", address: "uds:/tmp/self.sock" }, { kind: "contact", id: "lead" },
  ]);
  assert.equal(live.state().talk[0]!.text, "Review please");
  live.report({ session: { ...session, name: "eve\u202eftp.exe" } });
  assert.equal(live.state().session.name, "eveftp.exe");
  live.writer.close();
});

test("apps and contacts a session reports reach its file, each replacing the last, and a reader keeps only well-formed ones", async () => {
  const dir = folder();
  const live = new Live(new Fleet({}), dir);
  const pending = { name: "notes", alias: "review", state: "asking" as const, asked: 7, id: randomUUID(), code: "0123-4567-89AB" };
  live.report({ session, apps: [{ name: "dashboard", alias: "review", state: "paired", connected: true, asked: 5 }, pending],
    contacts: [{ id: "team:lead", name: "Lead\u202e", at: 9, asks: 8 }] });
  live.writer.flush();
  const { readLive } = await import("../src/live/reader.ts");
  assert.deepEqual(readLive(live.writer.path)?.apps?.[1], pending);
  live.report({ apps: [{ name: "dashboard", alias: "review", state: "paired", asked: 6 }] });
  live.writer.flush();
  const raw = read(live.writer.path);
  assert.deepEqual(raw.apps, [{ name: "dashboard", alias: "review", state: "paired", asked: 6 }]);
  assert.deepEqual(raw.contacts, [{ id: "team:lead", name: "Lead", at: 9, asks: 8 }]);
  writeFileSync(live.writer.path, JSON.stringify({ ...raw, apps: [...raw.apps!, { name: "x", alias: "y", state: "owner" }, { name: "", alias: "y", state: "paired" }],
    contacts: [...raw.contacts!, { id: "two\nlines", name: "n", at: 1 }, { id: "team:b", name: "B" }] }), { mode: 0o600 });
  const back = readLive(live.writer.path)!;
  assert.deepEqual(back.apps, raw.apps);
  assert.deepEqual(back.contacts, raw.contacts);
  live.writer.close();
});

test("what a session works on is masked and cut, goes with its conversation, and an ended one keeps none of it", async () => {
  const dir = folder();
  const live = new Live(new Fleet({}), dir);
  const at = Date.now();
  const secret = "ghp_" + "a1B2".repeat(9);
  live.report({ session, work: { asked: { text: "Use " + secret + "\nto " + "x".repeat(900), at }, tools: [{ text: "Bash: curl -H 'Authorization: Bearer " + secret + "'" }, { text: "Edit src/cart.ts", on: true }] } });
  live.writer.flush();
  const { readLive } = await import("../src/live/reader.ts");
  const { work } = readLive(live.writer.path)!;
  assert.ok(!readFileSync(live.writer.path, "utf8").includes(secret.slice(0, 12)));
  assert.equal(work!.asked!.text.length, 200);
  assert.deepEqual(work!.tools[1], { text: "Edit src/cart.ts", on: true });
  live.report({ session: { ...session, id: "s2" } });
  assert.equal(live.state().work, undefined, "another conversation in the same terminal");
  live.report({ work: { tools: [], answer: { text: "Done.", at } } });
  live.writer.close();
  assert.ok(!readFileSync(join(dir, live.writer.instance + ".ended"), "utf8").includes("Done."));
});

test("what a session waits for reaches its file, a question with its words, and goes when the waiting ends", async () => {
  const { workCalled, workNow } = await import("../plugin/hooks/live-work.ts");
  const { readLive } = await import("../src/live/reader.ts");
  const live = new Live(new Fleet({}), folder());
  const kept = () => { live.writer.flush(); return readLive(live.writer.path)!; };
  const secret = "ghp_" + "a1B2".repeat(9);
  workCalled({ tool: "AskUserQuestion", questions: [{ question: "Use " + secret + " or a new key?", header: "Key" }, { question: "And then?" }] }, "/work");
  live.report({ session, work: workNow(), activity: { status: "waiting", at: 5 }, waitingFor: "input needed" });
  const asked = kept();
  assert.deepEqual(asked.session.activity, { status: "waiting", at: 5, waitingFor: "input needed" });
  const words = asked.work!.tools.at(-1)!.text;
  assert.match(words, /^AskUserQuestion: Use .* or a new key\? \(and 1 more\)$/);
  assert.ok(!words.includes(secret));
  live.report({ session, activity: { status: "busy", at: 9 } });
  assert.deepEqual(kept().session.activity, { status: "busy", at: 9 });
  live.writer.close();
});

test("the last answer stays while the next one is worked on, also when that one is broken off", async () => {
  const { workAsked, workAnswered, workBegan, workNow } = await import("../plugin/hooks/live-work.ts");
  workAsked("Add the tests", 1);
  workBegan();
  workAnswered("Added.", 2);
  workAsked("Run them", 3);
  workBegan();
  assert.deepEqual(workNow()?.answer, { text: "Added.", at: 2 });
  workAnswered(undefined, 4);
  assert.deepEqual(workNow(), { asked: { text: "Run them", at: 3 }, answer: { text: "Added.", at: 2 }, tools: [] });
});

test("no credential reaches the live file cut in half, where its words begin far past what shows, and no invite does", async () => {
  const { workAsked, workAnswered, workCalled, workNow } = await import("../plugin/hooks/live-work.ts");
  const live = new Live(new Fleet({}), folder());
  const kept = () => {
    live.report({ session, work: workNow() });
    live.writer.flush();
    return readFileSync(live.writer.path, "utf8");
  };
  // The 4000 characters a hook sends end inside the password.
  const long = "Fix" + " ".repeat(3970) + "postgres://shop:hunter2hunter2@db/shop";
  workAsked(long, 1);
  workCalled({ tool: "Bash", command: long }, "/work");
  workAsked("Run /shipgang join sg1.eyJ2IjoxfQ on the other one", 2);
  const asked = kept();
  workAsked(long, 3);
  const again = kept();
  workAnswered(long, 4);
  for (const text of [asked, again, kept()]) assert.ok(text.includes('"Fix"') || text.includes("Bash: Fix"), text);
  for (const text of [asked, again, kept()]) assert.doesNotMatch(text, /hunter|eyJ2/);
  live.writer.close();
});

const fake = fileURLToPath(new URL("./fake-agent.mjs", import.meta.url));
const fleets: InstanceType<typeof Fleet>[] = [];
after(() => Promise.allSettled(fleets.map(f => f.shutdown())));

test("an agent's question shows and goes without the pane, and the pane still sees it as new", async () => {
  const fleet = new Fleet({ fake: { command: process.execPath, args: [fake], env: { FAKE_MODE: "question" } } });
  fleets.push(fleet);
  const live = new Live(fleet, folder());
  fleet.onChange = () => live.changed();
  live.report({ session });
  const s = await fleet.create({ agent: "fake", cwd: mkdtempSync(join(tmpdir(), "sg-cwd-")) }, "claude");
  await fleet.send(s.id, "go");
  live.handoff(s, "Pick a colour");
  for (let i = 0; i < 100 && !s.pending; i++) await sleep(20);
  await sleep(WRITE_MS * 2);
  const { agents: [asked], talk: [handed] } = read(live.writer.path);
  assert.deepEqual({ kind: handed!.kind, to: "to" in handed! && handed.to, text: handed!.text }, { kind: "handoff", to: { kind: "agent", instance: asked!.instance }, text: "Pick a colour" });
  assert.equal(asked!.state, "waiting");
  assert.deepEqual({ kind: asked!.ask?.kind, by: asked!.ask?.by }, { kind: "question", by: "claude" });
  assert.ok(!asked!.ask!.text.includes("abcdefghi"), "secrets are masked");
  assert.throws(() => s.reply("blue"), /agent_wait before replying/, "the live file must not mark the question shown");
  s.replyDirect(s.pending!.id, "blue");
  await s.wait(3000);
  await sleep(WRITE_MS * 2);
  assert.equal(read(live.writer.path).agents[0]!.ask, undefined);
  live.writer.close();
});
