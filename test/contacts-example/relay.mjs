// A stand-in for a project's message server, for tests and trials: made-up people, memory only, one process.
// node relay.mjs <people.json> <port file>. A token is the person's id.
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

const LEASE_MS = Number(process.env.CONTACTS_LEASE_MS ?? 30_000);
// A little over one poll: a machine that passed a message on would otherwise take it straight back, ahead of the others.
const PASS_MS = Number(process.env.CONTACTS_PASS_MS ?? 6000);
const people = JSON.parse(readFileSync(process.argv[2], "utf8"));
const messages = new Map(); // id -> message as stored
const results = new Map(); // id -> [code, body] of its first send
const answers = new Map(); // question id -> reply id

function send(me, m) {
  if (results.has(m.id)) return results.get(m.id);
  let to = m.to;
  if (m.kind === "reply") {
    const q = messages.get(m.replyTo);
    if (!q || q.kind !== "question" || q.to !== me) return [403];
    if (answers.has(q.id)) return [409];
    answers.set(q.id, m.id);
    to = q.from;
  } else if (!people[me].may.includes(to)) return [403];
  messages.set(m.id, { ...m, to, from: me, name: people[me].name, state: "queued" });
  const result = [200, { status: "sent" }];
  results.set(m.id, result);
  return result;
}

function inbox(me, machine, now) {
  const out = [];
  for (const m of messages.values()) {
    if (m.to !== me || m.state !== "queued" || (m.lease && m.lease.until > now && m.lease.machine !== machine)) continue;
    if (m.passed?.machine === machine && m.passed.until > now) continue;
    m.lease = { machine, until: now + LEASE_MS };
    const { id, from, name, thread, kind, replyTo, text } = m;
    out.push({ id, from, name, thread, kind, replyTo, text });
  }
  return out;
}

function status(me, id) {
  const m = messages.get(id);
  if (!m || (m.to !== me && m.from !== me)) return { state: "unknown" };
  if (answers.has(id)) return { state: "answered" };
  return { state: m.state };
}

const routes = {
  "/people": me => [200, people[me].may.map(id => ({ id, name: people[id].name }))],
  "/send": (me, d) => send(me, d),
  "/inbox": (me, d) => [200, inbox(me, d.machine, Date.now())],
  "/ack": (me, d) => { const m = messages.get(d.id); if (m?.to === me) { m.state = "shown"; delete m.lease; } return [200, {}]; },
  "/release": (me, d) => { const m = messages.get(d.id); if (m?.to === me && m.lease?.machine === d.machine) { delete m.lease; m.passed = { machine: d.machine, until: Date.now() + PASS_MS }; } return [200, {}]; },
  "/status": (me, d) => [200, status(me, d.id)],
  "/debug": () => [200, [...messages.values()]],
};

createServer((req, res) => {
  let body = "";
  req.on("data", chunk => { body += chunk; }).on("end", () => {
    const me = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    const route = routes[req.url];
    const [code, out] = !route ? [404] : !people[me] ? [401] : route(me, JSON.parse(body || "{}"));
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(out ?? null));
  });
}).listen(Number(process.env.CONTACTS_EXAMPLE_PORT ?? 0), process.env.CONTACTS_EXAMPLE_HOST ?? "127.0.0.1", function () { writeFileSync(process.argv[3], String(this.address().port)); });
