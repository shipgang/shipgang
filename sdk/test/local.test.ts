// Two processes on a real socket: what a sender sees when a receiver dies, stops, is replaced or asks the person.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { connect } from "node:net";
import { lstat, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { findReceivers, type LocalReceiver } from "../src/local-client.ts";
import { folderOf } from "../src/local-files.ts";
import { openGang } from "../src/gang.ts";
import { createHost, type Host } from "../src/host.ts";
import { isRecord, PAIR_MS } from "../src/protocol.ts";
import { Collector } from "../src/receive.ts";
import { MachineRoutes } from "../src/routes.ts";
import { error } from "./conformance-assert.ts";
import { freshHome, line, removeHomes, serving, viaHost } from "./support.ts";

interface Message {
  ready?: { receiver: string; path: string };
  op?: string;
  approve?: { name: string; code: string };
  aborted?: boolean;
  saved?: { keys: unknown[] };
}
interface Running { child: ChildProcess; receiver: string; path: string; heard: Message[]; next(key: keyof Message): Promise<Message> }

const children: ChildProcess[] = [];
after(async () => {
  for (const child of children) child.kill("SIGKILL");
  await removeHomes();
});

function start(at: string, name: string, access = "open", store?: string): Promise<Running> {
  const args = [at, name, access, ...store === undefined ? [] : [store]];
  const child = fork(new URL("local-receiver.ts", import.meta.url), args, { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  children.push(child);
  const heard: Message[] = [];
  const waiting: { key: keyof Message; resolve: (m: Message) => void }[] = [];
  child.on("message", (m: Message) => {
    heard.push(m);
    for (const due of waiting.filter(w => m[w.key] !== undefined)) {
      waiting.splice(waiting.indexOf(due), 1);
      due.resolve(m);
    }
  });
  const next = (key: keyof Message) => new Promise<Message>(resolve => waiting.push({ key, resolve }));
  return next("ready").then(m => ({ child, receiver: m.ready?.receiver ?? "", path: m.ready?.path ?? "", heard, next }));
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const exists = (path: string) => lstat(path).then(() => true, () => false);

test("a receiver killed with -9 is dropped and its socket deleted", async () => {
  const at = await freshHome();
  const a = await start(at, "lead");
  assert.equal((await receiversOf({ name: "app", home: at })).length, 1);
  a.child.kill("SIGKILL");
  await new Promise(resolve => a.child.once("exit", resolve));
  assert.ok(await exists(a.path), "the dead socket is still in the folder");
  assert.deepEqual(await receiversOf({ name: "app", home: at }), []);
  assert.equal(await exists(a.path), false);
});

test("a suspended receiver is skipped within the hello time and found again when it resumes", async () => {
  const at = await freshHome();
  const a = await start(at, "lead");
  a.child.kill("SIGSTOP");
  const began = performance.now();
  assert.deepEqual(await receiversOf({ name: "app", home: at }), []);
  assert.ok(performance.now() - began < 1_000);
  // Fill the listen queue: macOS then refuses like a dead socket, and the sender deletes it.
  await Promise.all(Array.from({ length: 600 }, () => new Promise(resolve => {
    const socket = connect(a.path).on("error", resolve).on("connect", resolve);
    setTimeout(() => socket.destroy(), 100);
  })));
  await receiversOf({ name: "app", home: at });
  const deleted = !(await exists(a.path));
  assert.equal(deleted, process.platform === "darwin");
  a.child.kill("SIGCONT");
  await sleep(2_500);
  const found = await receiversOf({ name: "app", home: at });
  assert.deepEqual(found.map(r => r.receiver), [a.receiver]);
  assert.equal(found[0]?.path !== a.path, deleted, "a receiver whose socket was deleted listens again under a new name");
});

test("a socket replaced after hello gets nothing", async () => {
  const at = await freshHome();
  const a = await start(at, "lead");
  const [found] = await receiversOf({ name: "app", home: at });
  assert.ok(found);
  const b = await start(at, "other");
  await rename(b.path, a.path);
  await assert.rejects(found.request({ op: "list" }), { reason: "unavailable", message: /nothing was sent/ });
  assert.equal(b.heard.filter(m => m.op === "list").length, 0);
  await writeFile(join(folderOf(at), "0123456789abcdef.sock"), "not a socket");
  assert.deepEqual((await receiversOf({ name: "app", home: at })).map(r => r.hello.name), ["other"]);
});

const receiversOf = async (options: { name: string; home: string }) => (await findReceivers(options)).receivers;

const names = async (r: LocalReceiver) => {
  const { contacts } = await r.request({ op: "list" });
  return Array.isArray(contacts) ? contacts.map((c: { name?: unknown }) => c.name) : [];
};

test("two receivers with one name are both listed and each gets only its own", async () => {
  const at = await freshHome();
  const [a, b] = await Promise.all([start(at, "lead"), start(at, "lead")]);
  const found = await receiversOf({ name: "app", home: at });
  assert.deepEqual(found.map(r => r.hello.name), ["lead", "lead"]);
  assert.notEqual(found[0]?.receiver, found[1]?.receiver);
  const toA = found.find(r => r.receiver === a.receiver);
  await toA?.request({ op: "status", id: crypto.randomUUID(), receipt: "r".repeat(22) });
  assert.equal(a.heard.filter(m => m.op === "status").length, 1);
  assert.equal(b.heard.filter(m => m.op === "status").length, 0);
});

test("a pairing request nobody answered in time says so, not that the person refused", async t => {
  const at = await freshHome();
  const a = await start(at, "lead", "pair", join(at, "pairings.json"));
  const [r] = await receiversOf({ name: "app", home: at });
  assert.ok(r);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const late = assert.rejects(r.pair(() => {}), { reason: "denied", message: /^Nobody answered the pairing request in time\. .*\/shipgang pair/ });
  await a.next("approve");
  t.mock.timers.tick(PAIR_MS);
  a.child.send({ allow: false });
  await late;
});

test("pairing: refused, abandoned, allowed, and kept over a restart", async () => {
  const at = await freshHome();
  const store = join(at, "pairings.json");
  const a = await start(at, "lead", "pair", store);
  const [r] = await receiversOf({ name: "app", home: at });
  assert.ok(r && !r.paired);
  assert.equal((await r.request({ op: "list" })).error && "denied", "denied");

  let shown = "";
  const refused = assert.rejects(r.pair(code => void (shown = code)), { reason: "denied", message: /^The person did not allow this app\. .*\/shipgang pair/ });
  const asked = await a.next("approve");
  assert.deepEqual(asked.approve, { name: "app", code: shown });
  a.child.send({ allow: false });
  await refused;

  const hangUp = new AbortController();
  const abandoned = assert.rejects(r.pair(() => {}, hangUp.signal), { reason: "unavailable" });
  await a.next("approve");
  hangUp.abort();
  await a.next("aborted");
  a.child.send({ allow: true });
  await abandoned;
  await sleep(100);
  assert.equal(a.heard.filter(m => (m.saved?.keys.length ?? 0) > 0).length, 0);

  const allowed = r.pair(() => {});
  await a.next("approve");
  a.child.send({ allow: true });
  await allowed;
  assert.deepEqual(await names(r), ["lead"]);
  const keys = join(folderOf(at), "keys");
  const [appDir = ""] = await readdir(keys);
  assert.equal((await lstat(join(keys, appDir, a.receiver + ".key"))).mode & 0o777, 0o600);

  a.child.kill("SIGTERM");
  await new Promise(resolve => a.child.once("exit", resolve));
  const again = await start(at, "lead", "pair", store);
  assert.equal(again.receiver, a.receiver);
  const [back] = await receiversOf({ name: "app", home: at });
  assert.ok(back?.paired);
  assert.deepEqual(await names(back), ["lead"]);
  assert.equal((await receiversOf({ name: "another app", home: at }))[0]?.paired, false);
});

test("a paired receiver that stops answering is named; one never paired is only counted", async () => {
  const at = await freshHome();
  const a = await start(at, "lead", "pair", join(at, "pairings.json"));
  const [r] = await receiversOf({ name: "app", home: at });
  assert.ok(r);
  const allowed = r.pair(() => {});
  await a.next("approve");
  a.child.send({ allow: true });
  await allowed;
  const b = await start(at, "other");
  const gang = await openGang({ name: "app", join: false, onPair: () => {} }, at);
  a.child.kill("SIGSTOP");
  b.child.kill("SIGSTOP");
  try {
    await assert.rejects(gang.ask("lead", "hi"), {
      reason: "unavailable", message: /^"lead" is open but does not answer \(it may be suspended\); nothing was sent\./,
    });
    await assert.rejects(gang.ask("nobody", "hi"), { reason: "unavailable", message: /2 other programs did not answer\./ });
  } finally {
    a.child.kill("SIGCONT");
    b.child.kill("SIGCONT");
    await gang.close();
  }
});

test("a receiver that answers hello late is reached; one that stays silent fails after one longer wait", async () => {
  const at = await freshHome();
  const a = await start(at, "lead");
  const gang = await openGang({ name: "app", join: false, onPair: () => {} }, at);
  try {
    a.child.kill("SIGSTOP");
    setTimeout(() => a.child.kill("SIGCONT"), 600);
    await gang.notify("lead", "hi");
    a.child.kill("SIGSTOP");
    const began = performance.now();
    await assert.rejects(gang.notify("lead", "hi"), { reason: "unavailable", message: /^Nobody named "lead" is open\..* 1 other program did not answer\./ });
    assert.ok(performance.now() - began >= 2_000);
    const stopped = performance.now();
    assert.deepEqual(await gang.ask("lead", "hi", { signal: AbortSignal.timeout(500) }), { state: "ended", reason: "cancelled", shown: "no" });
    assert.ok(performance.now() - stopped < 1_500, "the caller's abort ends the longer wait");
  } finally {
    a.child.kill("SIGCONT");
    await gang.close();
  }
});

test("a second look starts from what the first one heard, also when a list beside it found the receiver meanwhile", async () => {
  const at = await freshHome();
  const real = await createHost({ name: "lead", access: "open" });
  const held: (() => void)[] = [];
  let hold = true;
  const handle: Host["handle"] = async (...args) => {
    if (hold && isRecord(args[1]) && args[1].op === "hello") await new Promise<void>(resolve => held.push(resolve));
    return real.handle(...args);
  };
  const host = new Proxy(real, { get: (target, key) => (key === "handle" ? handle : Reflect.get(target, key, target)) });
  const { stop } = await serving(host, at);
  const collector = new Collector(viaHost(real, { from: "self", name: "lead" }), "lead", () => "yes");
  await collector.start();
  try {
    const routes = new MachineRoutes("app", at, () => {});
    const first = await routes.look();
    assert.deepEqual(first.listed, []);
    const second = routes.again(first);
    while (held.length < 2) await sleep(10); // oxlint-disable-line no-await-in-loop -- waiting for the second hello to arrive
    hold = false;
    assert.equal((await routes.list()).length, 1);
    for (const release of held) release();
    assert.deepEqual((await second).listed.map(c => c.name), ["lead"]);
  } finally {
    for (const release of held) release();
    await collector.close();
    await stop();
  }
});

test("the second look asks to list only what answered it, and the caller's stop ends a list it holds", async () => {
  const at = await freshHome();
  const held: (() => void)[] = [];
  const gate = (name: string, wait: (op: unknown) => boolean) => {
    const real = createHost({ name, access: "open" });
    return real.then(async host => {
      const counts = { list: 0 };
      const handle: Host["handle"] = async (...args) => {
        const op = isRecord(args[1]) ? args[1].op : undefined;
        if (op === "list") counts.list++;
        if (wait(op)) await new Promise<void>(resolve => held.push(resolve));
        return host.handle(...args);
      };
      const served = await serving(new Proxy(host, { get: (target, key) => (key === "handle" ? handle : Reflect.get(target, key, target)) }), at);
      const collector = new Collector(viaHost(host, { from: "self", name }), name, () => "yes");
      await collector.start();
      return { counts, stop: async () => { await collector.close(); await served.stop(); } };
    });
  };
  let late = true;
  const [early, slow] = await Promise.all([gate("early", () => false), gate("slow", op => (op === "hello" && late) || op === "list")]);
  try {
    const routes = new MachineRoutes("app", at, () => {});
    const first = await routes.look();
    assert.deepEqual(first.listed.map(c => c.name), ["early"]);
    late = false;
    const began = performance.now();
    await assert.rejects(routes.again(first, AbortSignal.timeout(300)), { message: /stopped|no answer/ });
    assert.ok(performance.now() - began < 1_500, "the caller's stop ended the list it held");
    assert.equal(early.counts.list, 1, "a receiver that listed in the first look is not asked again");
  } finally {
    late = false;
    for (const release of held) release();
    await Promise.all([early.stop(), slow.stop()]);
  }
});

test("a second look keeps a pairing another caller made after the first", async () => {
  const at = await freshHome();
  const a = await start(at, "lead", "pair", join(at, "pairings.json"));
  const routes = new MachineRoutes("app", at, () => {});
  const first = await routes.look();
  const [fresh] = await routes.refresh();
  assert.ok(fresh);
  void a.next("approve").then(() => a.child.send({ allow: true }));
  await routes.pair(fresh);
  await routes.again(first);
  const sent = await routes.route(a.receiver).call({ op: "send", id: crypto.randomUUID(), receipt: "a".repeat(22), to: "self", kind: "question", text: "hi" }, { signal: AbortSignal.timeout(2_000) });
  assert.equal(sent.state, "open");
  assert.equal(a.heard.filter(m => m.approve).length, 1, "the person is asked to pair once");
});

test("a home too long for a socket path is refused with the limit", () => {
  const limit = process.platform === "linux" ? 72 : 68;
  assert.doesNotThrow(() => folderOf("/" + "h".repeat(limit - 1)));
  assert.throws(() => folderOf("/" + "h".repeat(limit)), new RegExp("at most " + limit + " bytes"));
});

test("receiver operations are not offered over the socket", async () => {
  const a = await start(await freshHome(), "lead");
  error(await line(a.path, JSON.stringify({ v: 1, op: "receive", name: "app", instance: "i", abilities: [] })), "unsupported");
});
