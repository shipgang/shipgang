// The invite: one word with every address of the relay. The joiner joins at whichever answers, with the pin checked there first.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inviteWord, parseInvite } from "../src/invite.ts";
import { relayCall } from "../src/relay.ts";
import { dir, gang, machine, ready, startRelay, stderrLines, until } from "./relay-fixture.ts";

const MINUTE = 60_000;

// Its own relay per test, whose clock a file moves on.
async function relayFor(t: TestContext) {
  const folder = mkdtempSync(join(dir, "invite-"));
  const state = join(folder, "relay.json");
  const shift = join(folder, "shift");
  writeFileSync(shift, "0");
  const moved = "data:text/javascript," + encodeURIComponent("import { readFileSync } from 'node:fs'; const now = Date.now; Date.now = () => now() + Number(readFileSync("
    + JSON.stringify(shift) + ", 'utf8'));");
  const proc = startRelay(state, ["--import", moved]);
  t.after(() => proc.kill());
  const [address = "", , pin = ""] = (await ready(proc, state)).split(" ");
  const target = { host: "127.0.0.1", port: Number(address.split(":")[1]), pin };
  const admin = async (path: string, body: object = {}) => {
    const key = (JSON.parse(readFileSync(state, "utf8")) as { admin: string }).admin;
    return relayCall({ ...target, key }, body, { path });
  };
  const invite = async (kind: "one" | "several") => String((await admin("/admin/invite", { kind, host: "studio" })).join);
  return { target, admin, invite, later: (ms: number) => writeFileSync(shift, String(ms)) };
}
const word = (line: string) => line.replace("/shipgang join ", "");
const joins = async (line: string) => (await gang("app", machine(false), line)).list();

test("an invite names the relay's addresses and joins at the one that answers; used, it says which machine it let in", async t => {
  const r = await relayFor(t);
  const line = await r.invite("one");
  const i = parseInvite(word(line));
  assert.deepEqual([i.host, i.addresses, i.port, i.pin], ["studio", ["127.0.0.1"], r.target.port, r.target.pin], "a relay on this machine alone gives that address");
  // ::1 has no relay, as an address of a network this machine is not on.
  const firstDead = "/shipgang join " + inviteWord({ ...i, addresses: ["::1", "127.0.0.1"] });
  await joins(firstDead);
  const asking = await r.admin("/admin/asking");
  assert.deepEqual((asking.invite as { state: string; joined: { machine: string }[] }).state, "used");
  await assert.rejects(joins(firstDead), /This invite already let \S+ in\./);
  await assert.rejects(joins("/shipgang join " + inviteWord({ ...i, addresses: ["::1"] })), /not on the same network as studio: put both on the same Wi-Fi, or turn on Tailscale on both/);
});

test("an invite for several machines lets each in until End now; those already in stay, and one that ended says so", async t => {
  const r = await relayFor(t);
  const line = await r.invite("several");
  assert.match(parseInvite(word(line)).code, /^[2-9A-Z]{20}$/, "a key of its own, not a one-use code");
  const first = await gang("app", machine(false), line);
  await first.list();
  await joins(line);
  const info = (await r.admin("/admin/asking")).invite as { kind: string; state: string; joined: unknown[] };
  assert.deepEqual([info.kind, info.state, info.joined.length], ["several", "open", 2]);
  await r.admin("/admin/invite-end");
  await assert.rejects(joins(line), /This invite has ended\./);
  assert.ok(Array.isArray(await first.list()), "a machine it let in stays");
});

test("asked first, a machine waits with the code both screens show, gets nothing until Accept, and holds a one-machine invite", async t => {
  const r = await relayFor(t);
  await r.admin("/admin/ask", { on: true });
  const line = await r.invite("one");
  const said = stderrLines(t);
  const home = machine(false);
  const waiting = gang("app", home, line);
  await until(() => said.some(l => /waiting for the person at studio to accept this machine; both screens show \d{3} \d{3}/.test(l)));
  const shown = /(\d{3} \d{3})/.exec(said.find(l => l.includes("both screens show"))!)![1];
  const asking = (await r.admin("/admin/asking")).asking as { id: string; code: string; invite?: true }[];
  assert.deepEqual(asking.map(a => [a.code, a.invite]), [[shown, true]]);
  assert.deepEqual((await r.admin("/admin/list")).machines, [], "nothing is granted before Accept");
  await assert.rejects(joins(line), /Another machine asked with this invite first/);
  await r.admin("/admin/answer", { id: asking[0]?.id, yes: true });
  assert.ok(Array.isArray(await (await waiting).list()));
  await r.admin("/admin/ask", { on: false });
  await joins(await r.invite("one"));
});

test("an invite past its ten minutes says it has ended", async t => {
  const r = await relayFor(t);
  const line = await r.invite("one");
  r.later(11 * MINUTE);
  await assert.rejects(joins(line), /This invite has ended\./);
});

test("a word cut short or changed is not an invite, and one of a newer ShipGang says to update", () => {
  const good = inviteWord({ host: "studio", addresses: ["192.168.1.5"], port: 47_621, code: "ABCDE-FGHJK", pin: "A".repeat(43) + "=" });
  assert.deepEqual(parseInvite(good).addresses, ["192.168.1.5"]);
  assert.throws(() => parseInvite(good.slice(0, -6)), (e: { reason?: string }) => e.reason === "invalid");
  const newer = "sg1." + Buffer.from(JSON.stringify({ v: 2 })).toString("base64url");
  assert.throws(() => parseInvite(newer), (e: { reason?: string; message: string }) => e.reason === "version" && /update ShipGang/.test(e.message));
});
