#!/usr/bin/env node
// One relay carries contacts messages between the machines of one owner on a LAN or a tailnet.
// Only this machine needs Node; the others join it from Claude Code with /contacts join.
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";

const PORT = 47621;
const CODE_MS = Number(process.env.CONTACTS_RELAY_CODE_MS) || 600_000;
// No look-alikes (0 O 1 I L), and long enough that guessing needs no counter, which anyone could use up to close it.
const CODE_LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LENGTH = 10;
// A terminal asks every few seconds; one silent this long is closed.
const GONE_MS = 20_000;
const KEEP_MS = 7 * 86_400_000;
const MAX_BODY = 65_536;
const ID = /^[\w.:@-]{1,200}$/;

const usage = `Usage:
  node relay.mjs [--port ${PORT}] [--listen ADDRESS]... [--state FILE]   run the relay
  node relay.mjs code [--state FILE]             a new join code and the line to type on another machine
  node relay.mjs list [--state FILE]             the joined machines
  node relay.mjs remove MACHINE [--state FILE]   its key stops working`;

function parse(argv) {
  const o = { command: "start", rest: [], port: PORT, listen: [], state: join(homedir(), ".shipgang-contacts", "relay.json") };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--port") o.port = Number(argv[++i]);
    else if (a === "--listen") o.listen.push(argv[++i]);
    else if (a === "--state") o.state = argv[++i];
    else if (a === "-h" || a === "--help") o.command = "help";
    else if (i === 0 && ["start", "code", "list", "remove"].includes(a)) o.command = a;
    else o.rest.push(a);
  }
  if (!Number.isInteger(o.port) || o.port < 0 || o.port > 65535) o.command = "help";
  return o;
}

/** Plain http is only for networks the owner controls: loopback, the LAN's private ranges and the tailnet. */
function kindOf(ip) {
  if (ip === "127.0.0.1" || ip === "::1") return "this machine";
  // A leading zero reads as octal to some URL parsers: 010.0.0.5 would be 8.0.0.5.
  const v4 = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})$/.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 100 && b >= 64 && b < 128) return "tailscale";
    return a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) ? "LAN" : undefined;
  }
  const low = ip.toLowerCase();
  if (low.startsWith("fd7a:115c:a1e0:")) return "tailscale";
  return /^f[cd][0-9a-f]{2}:/.test(low) ? "LAN" : undefined;
}

function addresses(wanted) {
  if (wanted.length) {
    const bad = wanted.filter(a => !kindOf(a));
    if (bad.length) throw new Error("Not a private or Tailscale address: " + bad.join(", "));
    return [...new Set(["127.0.0.1", ...wanted])];
  }
  const found = Object.values(networkInterfaces()).flat().filter(n => n && kindOf(n.address)).map(n => n.address);
  return [...new Set(["127.0.0.1", ...found])];
}
const hostPort = (address, port) => (address.includes(":") ? "[" + address + "]" : address) + ":" + port;
const sha = text => createHash("sha256").update(text).digest("hex");
function same(a, b) {
  const [x, y] = [Buffer.from(String(a)), Buffer.from(String(b))];
  return x.length === y.length && timingSafeEqual(x, y);
}

function load(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  return { admin: randomBytes(32).toString("base64url"), machines: {}, messages: [] };
}
function save(path, state) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path + ".tmp", JSON.stringify(state), { mode: 0o600 });
  renameSync(path + ".tmp", path);
}

async function admin(o) {
  const state = load(o.state);
  if (!state.port) throw new Error("No relay has run with " + o.state);
  const path = { code: "/admin/code", list: "/admin/list", remove: "/admin/remove" }[o.command];
  const r = await fetch("http://127.0.0.1:" + state.port + path, {
    method: "POST", headers: { authorization: "Bearer " + state.admin }, body: JSON.stringify({ machine: o.rest[0] }),
  }).catch(() => { throw new Error("The relay is not running on this machine (port " + state.port + ")."); });
  const body = await r.json();
  if (!r.ok) throw new Error(body?.say ?? "Refused: " + r.status);
  if (o.command === "code") return body.say + "\nOn another machine, in Claude Code: " + body.join;
  if (o.command === "list") {
    if (!body.length) return "No machine has joined.";
    return body.map(m => [m.machine.padEnd(20), "joined " + new Date(m.joined).toISOString().slice(0, 16).replace("T", " "),
      m.seen ? "seen " + Math.round((Date.now() - m.seen) / 1000) + " s ago" : "not seen", m.terminals + " open"].join("  ")).join("\n");
  }
  return body.say;
}

function serve(o) {
  const state = load(o.state);
  state.machines ??= {};
  state.messages ??= [];
  // Old name → new name after a rename, so a message to an address another machine still lists arrives.
  state.moved ??= {};
  // The time the relay was down is no terminal's absence.
  for (const m of state.messages) delete m.absent;
  const presence = new Map();
  let code;
  // Written at once: a message the relay said it took survives a kill a moment later.
  const changed = () => save(o.state, state);
  const say = text => console.log(new Date().toISOString().slice(11, 19) + "  " + text);

  const shown = letters => letters.slice(0, CODE_LENGTH / 2) + "-" + letters.slice(CODE_LENGTH / 2);
  function newCode() {
    const letters = Array.from({ length: CODE_LENGTH }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join("");
    code = { letters, until: Date.now() + CODE_MS };
    return "Join code: " + shown(letters) + " (one use, " + Math.round(CODE_MS / 60_000) + " min)";
  }
  const machineOf = key => Object.entries(state.machines).find(([, m]) => same(m.hash, sha(key)))?.[0];
  const open = now => [...presence.values()].filter(p => now - p.seen < GONE_MS);
  // Two projects of one name on a machine get the start of their key's hash, so every address stays one place.
  function projectNames(machine, now) {
    const byName = new Map();
    for (const p of open(now)) if (p.machine === machine) (byName.get(p.name) ?? byName.set(p.name, new Set()).get(p.name)).add(p.project);
    const names = new Map();
    for (const [name, keys] of byName) for (const k of keys) names.set(k, keys.size === 1 ? name : name + "-" + sha(k).slice(0, 4));
    return names;
  }
  const address = (p, names) => "relay:" + p.machine + "/" + (names.get(p.project) ?? p.name);
  const label = (p, names) => p.machine + " · " + (names.get(p.project) ?? p.name);
  // Letters of any language stay; "@" and "~" belong to the name around it.
  const titleOf = t => typeof t === "string" ? t.normalize("NFC").trim().replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) : "";
  function seenHere(me, d, now) {
    if (typeof d.terminal !== "string" || !/^[0-9a-f]{6}$/.test(d.terminal) || typeof d.session !== "string" || typeof d.project !== "string") return;
    const p = { machine: me, terminal: d.terminal, session: d.session, project: d.project.slice(0, 300),
      name: String(d.name ?? "project").replace(/[^\w.-]/g, "-").slice(0, 60) || "project", typed: Number(d.typed) || 0, title: titleOf(d.title), seen: now };
    presence.set(me + "/" + d.terminal, p);
    return p;
  }

  /** title@machine, or the project's name without a title; two that read the same get the start of their terminal id. */
  function callName(p, now) {
    const names = projectNames(p.machine, now);
    const nameOf = q => q.title || (names.get(q.project) ?? q.name);
    const n = nameOf(p);
    const twice = open(now).filter(q => q.machine === p.machine && nameOf(q).toLowerCase() === n.toLowerCase()).length > 1;
    return (twice ? n + "~" + p.terminal.slice(0, 4) : n) + "@" + p.machine;
  }

  function contacts(me, d, now) {
    const list = [];
    const mine = me + "/" + d.terminal;
    for (const machine of [...new Set(open(now).map(p => p.machine))].sort()) {
      const names = projectNames(machine, now);
      const terms = open(now).filter(p => p.machine === machine);
      for (const key of new Set(terms.map(p => p.project))) {
        const inside = terms.filter(p => p.project === key).sort((a, b) => a.terminal < b.terminal ? -1 : 1);
        const others = inside.filter(p => p.machine + "/" + p.terminal !== mine);
        if (!others.length) continue;
        list.push({ id: address(inside[0], names), name: label(inside[0], names),
          note: inside.length + (inside.length === 1 ? " terminal" : " terminals") + " open; the machine picks one" });
        for (const p of others) {
          const ago = p.typed ? Math.max(0, Math.round((now - p.typed) / 60_000)) : undefined;
          // The id is the terminal; a name is whichever terminal has it when a message is sent.
          list.push({ id: address(p, names) + "/" + p.terminal, name: callName(p, now),
            note: "on " + machine + " · " + (names.get(p.project) ?? p.name) + (ago === undefined ? "" : " · typed " + (ago ? ago + "m ago" : "just now")) });
        }
      }
    }
    return list;
  }

  function send(me, d, now) {
    const valid = ID.test(d.id ?? "") && typeof d.text === "string" && ID.test(d.thread ?? "")
      && ["question", "notice", "reply"].includes(d.kind);
    if (!valid) return [400, { say: "Not a contacts message." }];
    const before = state.messages.find(m => m.id === d.id);
    if (before) return before.from.machine === me ? [200, { status: "sent" }] : [409, { say: "That id is taken." }];
    const sender = seenHere(me, d, now);
    if (!sender) return [400, { say: "Say which terminal sends it." }];
    const from = { machine: me, terminal: sender.terminal, project: sender.project, name: projectNames(me, now).get(sender.project) ?? sender.name,
      call: callName(sender, now) };
    let to;
    let thread = d.thread;
    if (d.kind === "reply") {
      const q = state.messages.find(m => m.id === d.replyTo);
      if (!q || q.kind !== "question" || q.to.machine !== me) return [403, { say: "No question with that id came to this machine." }];
      if (q.answered) return [409, { say: "That question already has its answer." }];
      if (!state.machines[q.from.machine]) return [404, { say: "The machine that asked was removed. Nothing was sent." }];
      q.answered = true;
      // To the project that asked: the terminal that owns the thread there takes it, also after a /clear.
      to = { machine: q.from.machine, project: q.from.project };
      thread = q.thread;
    } else {
      const m = /^relay:([a-z0-9-]{1,32})\/([\w.-]{1,70})(?:\/([0-9a-f]{6}))?$/.exec(String(d.to));
      if (!m) return [404, { say: "Not a relay address." }];
      const [, named, project, terminal] = m;
      const machine = current(named);
      if (!machine) return [404, { say: "No machine called " + named + " has joined this relay." }];
      const names = projectNames(machine, now);
      const key = [...names].find(([, n]) => n === project)?.[0];
      const projects = [...new Set(names.values())].map(n => machine + " · " + n);
      if (key === undefined) return [404, { say: "Nothing of " + project + " is open on " + machine + "."
        + (projects.length ? " Open there: " + projects.join(", ") + "." : "") + " Nothing was sent." }];
      if (terminal !== undefined) {
        const inside = open(now).filter(p => p.machine === machine && p.project === key);
        if (!inside.some(p => p.terminal === terminal)) {
          const others = inside.map(p => "relay:" + machine + "/" + project + "/" + p.terminal);
          return [404, { say: "Terminal " + machine + " · " + project + " · " + terminal + " is closed. "
            + (others.length ? "Open terminals of " + project + ": " + others.join(", ") + "." : "No terminal of " + project + " is open.")
            + " Nothing was sent." }];
        }
      }
      to = { machine, project: key, terminal };
    }
    state.messages.push({ id: d.id, from, to, kind: d.kind, text: d.text, thread, ...(d.kind === "reply" ? { replyTo: d.replyTo } : {}),
      state: "queued", at: now });
    changed();
    return [200, { status: "sent" }];
  }

  function inbox(me, d, now) {
    const p = seenHere(me, d, now);
    if (!p) return [400, { say: "Say which terminal asks." }];
    sweep(now);
    const out = [];
    for (const m of state.messages) {
      if (m.state !== "queued" || m.to.machine !== me || m.to.project !== p.project) continue;
      const session = m.to.terminal ? presence.get(me + "/" + m.to.terminal)?.session : undefined;
      if (m.to.terminal && !session) continue;
      // A message queued before names came has none.
      const fromName = m.from.call ?? m.from.machine + " · " + m.from.name + " · " + m.from.terminal;
      out.push({ id: m.id, kind: m.kind, text: m.text, thread: m.thread, ...(m.replyTo ? { replyTo: m.replyTo } : {}),
        from: "relay:" + m.from.machine + "/" + m.from.name + "/" + m.from.terminal, name: fromName, ...(session ? { session } : {}) });
    }
    return [200, out];
  }

  const end = (m, why) => { m.state = "ended"; m.say = why; delete m.absent; };
  /** A message for one terminal ends with it: it never goes to another. */
  function sweep(now) {
    let ended = false;
    for (const m of state.messages) {
      if (m.state !== "queued") continue;
      if (m.to.terminal) {
        // Missing only since the relay started counts as nothing yet: after a restart no terminal has asked.
        if (open(now).some(p => p.machine === m.to.machine && p.terminal === m.to.terminal)) delete m.absent;
        else m.absent ??= now;
      }
      const gone = m.absent !== undefined && now - m.absent >= GONE_MS;
      if (gone || now - m.at > KEEP_MS) { end(m, gone ? "The terminal closed before it was shown." : "Nobody took it for a week."); ended = true; }
    }
    if (ended) changed();
    const kept = state.messages.filter(m => m.state === "queued" || now - m.at < KEEP_MS);
    if (kept.length !== state.messages.length) { state.messages = kept; changed(); }
    const gone = [];
    for (const [k, p] of presence) if (now - p.seen >= GONE_MS) { presence.delete(k); gone.push(p); }
    if (gone.map(p => offline(p.machine, p.seen)).includes(true)) changed();
  }

  function status(me, d, now) {
    sweep(now);
    const m = state.messages.find(x => x.id === d.id && (x.from.machine === me || x.to.machine === me));
    if (!m) return [200, { state: "unknown" }];
    return [200, { state: m.answered ? "answered" : m.state, ...(m.say ? { say: m.say } : {}) }];
  }

  // Accents go first, so "Máy Của Tôi" is may-cua-toi rather than m-y-c-a-t-i.
  const machineName = raw => String(raw ?? "").normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/g, "d").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "machine";
  /** The name a message is addressed to, or the one that machine took since. */
  const current = name => state.machines[name] ? name : state.machines[state.moved[name]] ? state.moved[name] : undefined;
  // A name taken by a join or a rename is that machine's now; the old names of a machine that left lead nowhere.
  function drop(machine) {
    for (const [old, now] of Object.entries(state.moved)) if (now === machine) delete state.moved[old];
  }
  /** Online from its terminals; else the last time it was seen, kept when it went offline. */
  function machines(now) {
    return Object.entries(state.machines).map(([machine, m]) => {
      const terms = open(now).filter(p => p.machine === machine);
      return { machine, terminals: terms.length, seen: Math.max(0, ...terms.map(p => p.seen)) || m.seen };
    });
  }
  /** Written once, when its last terminal goes, so a poll every few seconds never writes the disk. */
  function offline(machine, seen) {
    const m = state.machines[machine];
    if (!m || [...presence.values()].some(p => p.machine === machine)) return false;
    m.seen = Math.max(m.seen ?? 0, seen);
    return true;
  }

  function rename(me, d) {
    const name = machineName(d.name);
    if (name === me) return [200, { machine: me }];
    if (state.machines[name]) return [409, { say: name + " is taken." }];
    state.machines[name] = state.machines[me];
    delete state.machines[me];
    delete state.moved[name];
    for (const [old, now] of Object.entries(state.moved)) if (now === me) state.moved[old] = name;
    state.moved[me] = name;
    const moving = [...presence].filter(([, p]) => p.machine === me);
    for (const [k, p] of moving) { presence.delete(k); presence.set(name + "/" + p.terminal, { ...p, machine: name }); }
    // Every message, not only queued ones: a reply finds its question's machine there.
    for (const m of state.messages) {
      if (m.from.machine === me) m.from.machine = name;
      if (m.to.machine === me) m.to.machine = name;
    }
    changed();
    say(me + " is now " + name + ".");
    return [200, { machine: name }];
  }

  function joinWith(d, now) {
    if (!code || now > code.until) return [403, { say: "No join code is open. On the relay machine run: node relay.mjs code" }];
    if (typeof d.code !== "string" || !same(d.code.toUpperCase().replace(/[^A-Z0-9]/g, ""), code.letters)) return [403, { say: "Wrong code." }];
    code = undefined;
    const machine = machineName(d.machine);
    const key = randomBytes(32).toString("base64url");
    const again = !!state.machines[machine];
    state.machines[machine] = { hash: sha(key), joined: now };
    delete state.moved[machine];
    // Names that led to the machine this name was are not the joining one's.
    drop(machine);
    for (const [k, p] of presence) if (p.machine === machine) presence.delete(k);
    changed();
    say(machine + (again ? " joined again; its old key no longer works." : " joined."));
    return [200, { machine, key, ...(again ? { say: "A machine called " + machine + " had joined before, and its key no longer works. "
      + "If that was another machine, join again with a name of its own: /contacts join <address> <code> <name>." } : {}) }];
  }

  const routes = {
    "/contacts": (me, d, now) => [200, contacts(me, d, now)],
    "/send": send,
    "/inbox": inbox,
    "/status": status,
    "/ack": (me, d) => {
      const m = state.messages.find(x => x.id === d.id);
      if (m?.to.machine === me && m.state === "queued") { m.state = "shown"; delete m.absent; changed(); }
      return [200, {}];
    },
    "/leave": (me, d, now) => {
      const was = presence.delete(me + "/" + d.terminal);
      const mine = state.messages.filter(m => m.state === "queued" && m.to.machine === me && m.to.terminal === d.terminal);
      for (const m of mine) end(m, "The terminal closed before it was shown.");
      if ((was && offline(me, now)) || mine.length) changed();
      return [200, {}];
    },
    // `me`: a rename whose answer was lost still reaches the machine that made it.
    "/machines": (me, d, now) => [200, { me, machines: machines(now) }],
    "/rename": rename,
    "/forget": me => {
      delete state.machines[me];
      drop(me);
      for (const [k, p] of presence) if (p.machine === me) presence.delete(k);
      changed();
      say(me + " left.");
      return [200, {}];
    },
  };
  const adminRoutes = {
    "/admin/code": () => { const text = newCode(); say(text); return [200, { say: text, join: joinLine() }]; },
    "/admin/list": now => [200, machines(now).map(m => ({ ...m, joined: state.machines[m.machine].joined }))],
    "/admin/remove": (now, d) => {
      if (!state.machines[d.machine]) return [404, { say: "No machine called " + d.machine + " has joined." }];
      delete state.machines[d.machine];
      drop(d.machine);
      for (const [k, p] of presence) if (p.machine === d.machine) presence.delete(k);
      state.messages = state.messages.filter(m => !(m.state === "queued" && m.from.machine === d.machine));
      for (const m of state.messages) if (m.state === "queued" && m.to.machine === d.machine) end(m, "The machine was removed from the relay.");
      changed();
      say(d.machine + " removed.");
      return [200, { say: d.machine + " is removed: its key no longer works." }];
    },
  };

  function handle(req, res) {
    let body = "";
    let size = 0;
    // Else a letter split between two packets arrives as two broken ones.
    req.setEncoding("utf8");
    const reply = (code, out) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(out ?? null)); };
    req.on("data", chunk => {
      size += chunk.length;
      // Anyone on the network may call before joining: without this one request could fill the relay's memory.
      if (size > MAX_BODY) return req.destroy();
      body += chunk;
    });
    req.on("end", () => {
      if (req.method !== "POST") return reply(405, { say: "POST only." });
      let d;
      try { d = JSON.parse(body || "{}"); } catch { return reply(400, { say: "Not JSON." }); }
      if (!d || typeof d !== "object") return reply(400, { say: "Not JSON." });
      const now = Date.now();
      const bearer = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      let out;
      // A field of the wrong type, even before joining, must not end the process.
      try {
        if (req.url === "/hello") out = [200, { relay: "shipgang-contacts", version: 1 }];
        else if (req.url === "/join") out = joinWith(d, now);
        else if (adminRoutes[req.url]) out = same(bearer, state.admin) ? adminRoutes[req.url](now, d) : [403, { say: "Only the relay machine's own commands." }];
        else if (routes[req.url]) {
          const me = bearer && machineOf(bearer);
          out = me ? routes[req.url](me, d, now) : [401, { say: "This machine has not joined, or was removed." }];
        } else out = [404, { say: "No such call." }];
      } catch {
        out = [400, { say: "Not a contacts call." }];
      }
      reply(...out);
    });
  }

  const hosts = addresses(o.listen);
  const servers = [];
  let port = o.port;
  const reach = hosts.find(h => kindOf(h) === "tailscale") ?? hosts.find(h => kindOf(h) === "LAN") ?? hosts[0];
  const joinLine = () => "/contacts join " + hostPort(reach, port) + " " + shown(code.letters);
  const listenAll = async () => {
    for (const host of hosts) {
      const server = createServer(handle);
      await new Promise((resolve, reject) => server.once("error", reject).listen(port, host, resolve));
      port = server.address().port;
      servers.push(server);
    }
  };
  listenAll().then(() => {
    state.port = port;
    save(o.state, state);
    const width = Math.max(...hosts.map(h => hostPort(h, port).length));
    const lines = hosts.map(h => "  " + hostPort(h, port).padEnd(width + 3) + kindOf(h));
    const text = newCode();
    console.log("Contacts relay is listening on:\n" + lines.join("\n") + "\n" + text
      + "\nOn another machine, in Claude Code: " + joinLine()
      + "\nThe relay keeps running until you stop it (Ctrl+C).");
  }, error => {
    console.error("The relay could not listen: " + error.message);
    process.exit(1);
  });
  setInterval(() => sweep(Date.now()), 1000).unref();
}

const o = parse(process.argv.slice(2));
if (o.command === "help") console.log(usage);
else if (o.command === "start") {
  try { serve(o); } catch (error) { console.error(error.message); process.exit(1); }
} else admin(o).then(text => console.log(text), error => { console.error(error.message); process.exit(1); });
