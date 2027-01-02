// A machine joined at one address of the relay moves to another when that one goes, as a laptop that leaves home.
import assert from "node:assert/strict";
import { connect, createServer } from "node:net";
import { test } from "node:test";
import { lanRelay, Machine, remote, Session, TOOL } from "./contacts-fixture.mjs";

const POLL = 4000;

// The relay's home address: cut, it refuses and drops what it carried, as a network that is gone.
async function home(t, port) {
  const sockets = new Set();
  const server = createServer(inbound => {
    const out = connect(port, "127.0.0.1");
    for (const [s, other] of [[inbound, out], [out, inbound]]) { sockets.add(s); s.on("error", () => s.destroy()).on("close", () => { sockets.delete(s); other.destroy(); }); }
    inbound.pipe(out).pipe(inbound);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const cut = () => { server.close(); for (const s of sockets) s.destroy(); };
  t.after(cut);
  return { address: "127.0.0.1:" + server.address().port, cut };
}
async function people(s) {
  const r = (await s.use(TOOL)).result;
  return r.startsWith("[") ? JSON.parse(r) : [];
}
const ones = (list, machine) => list.filter(p => p.id.startsWith("relay:one:") && p.name.endsWith("@" + machine));
const count = (s, text) => s.model.filter(x => x.includes(text)).length;

test("a laptop joined at the relay's home address keeps every message when that address goes, and stays on the one that answers", async t => {
  const lan = await lanRelay(t);
  const wifi = await home(t, Number(lan.address.split(":")[1]));
  const laptop = new Machine();
  const a = await new Session(laptop, { id: "a", cwd: "/work/laptop/a", remote }).start();
  assert.match(await a.slash("join " + wifi.address + " " + lan.firstCode + " " + lan.pin + " laptop"), /Joined the relay at 127\.0\.0\.1:\d+ as "laptop"/);
  assert.deepEqual([laptop.membership(lan.pin).port, laptop.membership(lan.pin).routes], [Number(wifi.address.split(":")[1]), [lan.address]], "the relay told where else it is");
  const desk = new Machine();
  const b = await new Session(desk, { id: "b", cwd: "/work/desk/b", remote }).start();
  await b.slash("join " + lan.address + " " + await lan.newCode() + " " + lan.pin + " desk");
  await laptop.advance(POLL);
  await desk.advance(POLL);
  const to = ones(await people(b), "laptop")[0].id;
  for (let i = 0; i < 12; i++) {
    if (i === 4) wifi.cut();
    // oxlint-disable-next-line no-await-in-loop -- a steady stream, one after another
    assert.match((await b.use(TOOL, { to, text: "Note " + i })).result, /id /);
    // oxlint-disable-next-line no-await-in-loop -- each is shown before the next is sent
    await laptop.advance(POLL);
    // oxlint-disable-next-line no-await-in-loop -- its turn ends, as the person's model would end it
    await a.complete();
  }
  await laptop.advance(POLL * 3);
  for (let i = 0; i < 12; i++) assert.equal(count(a, "\nNote " + i + "\n"), 1, "Note " + i + " shown once");
  assert.equal(laptop.membership(lan.pin).port, Number(lan.address.split(":")[1]), "the address that answered is tried first from now on");
  const back = ones(await people(a), "desk")[0].id;
  assert.match((await a.use(TOOL, { to: back, text: "From the other address" })).result, /id /, "sending goes there too");
  await desk.advance(POLL);
  assert.equal(count(b, "From the other address"), 1);
});
