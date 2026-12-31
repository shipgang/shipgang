#!/usr/bin/env node
// One relay carries messages between the machines of one owner on a LAN or a tailnet.
// Only this machine needs Node; the others join it from Claude Code with /shipgang join.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual, X509Certificate } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:https";
import { homedir, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";

const PORT = 47621;
const CODE_MS = Number(process.env.CONTACTS_RELAY_CODE_MS) || 600_000;
// No look-alikes (0 O 1 I L), and long enough that guessing needs no counter, which anyone could use up to close it.
const CODE_LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LENGTH = 10;
// A terminal that has stopped waiting and does not ask again this long is closed.
const GONE_MS = 20_000;
// A laptop asleep or off the network is silent, not closed: a message for one of its terminals waits this long for it.
const ABSENT_MS = 86_400_000;
// Under curl's 35 s and most NAT idle timeouts; set lower by the specs only.
const HOLD_MS = Number(process.env.CONTACTS_RELAY_HOLD_MS ?? 25_000);
const KEEP_MS = 7 * 86_400_000;
const MAX_BODY = 65_536;
const NOTE_MAX = 2000;
const NOTES_KEPT = 2000;
const FOUND = 5;
const CORRECTIONS_SHOWN = 3;
const ID = /^[\w.:@-]{1,200}$/;
const HOLD = Symbol("hold");
const NAME_MAX = 32;

const usage = `Usage:
  node relay.mjs [--port ${PORT}] [--listen ADDRESS]... [--state FILE]   run the relay
  node relay.mjs code [--state FILE]             a new join code and the line to type on another machine
  node relay.mjs list [--state FILE]             the joined machines
  node relay.mjs remove MACHINE [--state FILE]   its key stops working
  node relay.mjs key [new | off] [--state FILE]  the join file every machine gets a copy of; new replaces its key, off deletes it`;

function parse(argv) {
  const o = { command: "start", rest: [], port: PORT, listen: [], hosted: false, state: join(homedir(), ".shipgang-machines", "relay.json") };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--port") o.port = Number(argv[++i]);
    else if (a === "--listen") o.listen.push(argv[++i]);
    else if (a === "--state") o.state = argv[++i];
    // As ShipGang starts it from a Claude Code session of the machine that chose to host; not for a shell.
    else if (a === "--hosted") o.hosted = true;
    else if (a === "--terminal") o.terminal = argv[++i];
    else if (a === "-h" || a === "--help") o.command = "help";
    else if (i === 0 && ["start", "code", "list", "remove", "key"].includes(a)) o.command = a;
    else o.rest.push(a);
  }
  if (!Number.isInteger(o.port) || o.port < 0 || o.port > 65535) o.command = "help";
  return o;
}

/** Only networks the owner controls: loopback, the LAN's private ranges and the tailnet. */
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

function load(path, fresh = { admin: randomBytes(32).toString("base64url"), machines: {}, messages: [] }) {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  return fresh;
}
function save(path, state) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path + ".tmp", typeof state === "string" ? state : JSON.stringify(state), { mode: 0o600 });
  renameSync(path + ".tmp", path);
}

/** Made once and kept: its key's hash is in every join line and join file, so a new one means joining every machine again. */
function certificate(dir) {
  const files = { key: join(dir, "relay.key"), cert: join(dir, "relay.crt") };
  try {
    const cert = readFileSync(files.cert);
    return { key: readFileSync(files.key), cert, pin: pinOf(cert) };
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  process.umask(0o077);
  try {
    // LibreSSL, macOS's own openssl, writes the curve out in full without ec_param_enc, and curl's handshake then fails.
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-pkeyopt", "ec_param_enc:named_curve",
      "-nodes", "-days", "36500", "-subj", "/CN=shipgang-contacts-relay", "-keyout", files.key + ".tmp", "-out", files.cert + ".tmp"], { stdio: "pipe" });
  } catch (error) {
    throw new Error(error.code === "ENOENT" ? "The relay makes its certificate once with openssl, and this machine has no openssl. Install it, then start the relay again."
      : "openssl could not make the relay's certificate: " + String(error.stderr || error.message).trim());
  }
  for (const f of [files.key, files.cert]) { chmodSync(f + ".tmp", 0o600); renameSync(f + ".tmp", f); }
  return certificate(dir);
}
/** curl's pinnedpubkey form: the sha256 of the key, so the certificate's dates and name never matter. */
const pinOf = cert => createHash("sha256").update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" })).digest("base64");

/** Over TLS to this machine's own relay, checked against the key in its folder before the admin token goes out. */
function adminCall(port, pin, path, token, body) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "POST", agent: false, rejectUnauthorized: false,
      headers: { authorization: "Bearer " + token, "content-type": "application/json" } }, res => {
      let text = "";
      res.setEncoding("utf8").on("data", c => { text += c; }).on("end", () => resolve({ status: res.statusCode, body: JSON.parse(text || "null") }));
    });
    req.on("error", reject).on("socket", socket => socket.once("secureConnect", () => {
      if (pinOf(socket.getPeerX509Certificate().raw) !== pin) return req.destroy(new Error("Another key answers on port " + port + ": not this folder's relay. Nothing was sent."));
      req.end(body);
    }));
  });
}

async function admin(o) {
  const state = load(o.state);
  if (!state.port) throw new Error("No relay has run with " + o.state);
  const pin = pinOf(readFileSync(join(dirname(o.state), "relay.crt")));
  const path = { code: "/admin/code", list: "/admin/list", remove: "/admin/remove", key: "/admin/key" }[o.command];
  const r = await adminCall(state.port, pin, path, state.admin, JSON.stringify({ machine: o.rest[0], op: o.rest[0] }))
    .catch(error => { throw /Another key/.test(error.message) ? error : new Error("The relay is not running on this machine (port " + state.port + ")."); });
  const body = r.body;
  if (r.status !== 200) throw new Error(body?.say ?? "Refused: " + r.status);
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
  // The hashes of removed machines' keys: else a machine with the join file would be back in seconds.
  state.removed ??= [];
  // A file of their own, so a message moving does not rewrite every note.
  const notesFile = o.state.replace(/(\.json)?$/, "-notes.json");
  let notes = load(notesFile, []);
  // The time the relay was down is no terminal's absence.
  for (const m of state.messages) delete m.absent;
  let tls;
  // "on" while this machine hosts.
  const hosting = () => {
    try { return readFileSync(join(dirname(o.state), "host"), "utf8").trim() === "on"; } catch { return false; }
  };
  // `<address>:<port> <cluster key> <pin>`, the file every machine gets a copy of. Read at each join, so key new or off counts at once.
  const joinFile = join(dirname(o.state), "join");
  const clusterKey = () => {
    try { return /^\S+\s+([\w-]{32,200})\s+\S+\s*$/.exec(readFileSync(joinFile, "utf8"))?.[1]; } catch { return undefined; }
  };
  // presence key → the response of the terminal's ask the relay holds until a message comes for it.
  const waiting = new Map();
  const presence = new Map();
  let code;
  // Written at once: a message the relay said it took survives a kill a moment later.
  let hashes;
  const changed = () => { hashes = undefined; save(o.state, state); };
  const say = text => console.log(new Date().toISOString().slice(11, 19) + "  " + text);

  const shown = letters => letters.slice(0, CODE_LENGTH / 2) + "-" + letters.slice(CODE_LENGTH / 2);
  function newCode() {
    const letters = Array.from({ length: CODE_LENGTH }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join("");
    code = { letters, until: Date.now() + CODE_MS };
    return "Join code: " + shown(letters) + " (one use, " + Math.round(CODE_MS / 60_000) + " min)";
  }
  // Every call of every terminal looks its machine up: a Map, not a walk of all machines.
  const machineOf = key => (hashes ??= new Map(Object.entries(state.machines).map(([n, m]) => [m.hash, n]))).get(sha(key));
  const seenAt = (p, now) => waiting.has(p.machine + "/" + p.terminal) ? now : p.seen;
  const open = now => [...presence.values()].filter(p => now - seenAt(p, now) < GONE_MS);
  // Two projects of one name on a machine get the start of their key's hash, so every address stays one place.
  function namesOf(terms) {
    const byName = new Map();
    for (const p of terms) (byName.get(p.name) ?? byName.set(p.name, new Set()).get(p.name)).add(p.project);
    const names = new Map();
    for (const [name, keys] of byName) for (const k of keys) names.set(k, keys.size === 1 ? name : name + "-" + sha(k).slice(0, 4));
    return names;
  }
  const projectNames = (machine, now) => namesOf(open(now).filter(p => p.machine === machine));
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
  function callsOf(terms, names) {
    const nameOf = q => q.title || (names.get(q.project) ?? q.name);
    const count = new Map();
    for (const q of terms) count.set(nameOf(q).toLowerCase(), (count.get(nameOf(q).toLowerCase()) ?? 0) + 1);
    return p => {
      const n = nameOf(p);
      return (count.get(n.toLowerCase()) > 1 ? n + "~" + p.terminal.slice(0, 4) : n) + "@" + p.machine;
    };
  }
  function callName(p, now) {
    const terms = open(now).filter(q => q.machine === p.machine);
    return callsOf(terms, namesOf(terms))(p);
  }

  function contacts(me, d, now) {
    const list = [];
    const mine = me + "/" + d.terminal;
    // Names and groups once per call: a thousand terminals made this quadratic.
    const byMachine = new Map();
    for (const p of open(now)) (byMachine.get(p.machine) ?? byMachine.set(p.machine, []).get(p.machine)).push(p);
    for (const machine of [...byMachine.keys()].sort()) {
      const terms = byMachine.get(machine);
      const names = namesOf(terms);
      const call = callsOf(terms, names);
      for (const key of new Set(terms.map(p => p.project))) {
        const inside = terms.filter(p => p.project === key).sort((a, b) => a.terminal < b.terminal ? -1 : 1);
        const others = inside.filter(p => p.machine + "/" + p.terminal !== mine);
        if (!others.length) continue;
        list.push({ id: address(inside[0], names), name: label(inside[0], names),
          note: inside.length + (inside.length === 1 ? " terminal" : " terminals") + " open; the machine picks one" });
        for (const p of others) {
          const ago = p.typed ? Math.max(0, Math.round((now - p.typed) / 60_000)) : undefined;
          // The id is the terminal; a name is whichever terminal has it when a message is sent.
          list.push({ id: address(p, names) + "/" + p.terminal, name: call(p),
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
      if (q.from.gone || !state.machines[q.from.machine]) return [404, { say: "The machine that asked is no longer on the relay. Nothing was sent." }];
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
          return [404, { say: "Terminal " + machine + " · " + project + " · " + terminal + " is closed or not shared. "
            + (others.length ? "Open terminals of " + project + ": " + others.join(", ") + "." : "No terminal of " + project + " is open.")
            + " Nothing was sent." }];
        }
      }
      to = { machine, project: key, terminal };
    }
    state.messages.push({ id: d.id, from, to, kind: d.kind, text: d.text, thread, ...(d.kind === "reply" ? { replyTo: d.replyTo } : {}),
      state: "queued", at: now });
    changed();
    wake(to);
    return [200, { status: "sent" }];
  }

  function inbox(me, d, now) {
    const p = seenHere(me, d, now);
    if (!p) return [400, { say: "Say which terminal asks." }];
    const out = pending(me, p);
    return out.length || !HOLD_MS ? [200, out] : HOLD;
  }
  function pending(me, p) {
    const out = [];
    for (const m of state.messages) {
      if (m.state !== "queued" || m.to.machine !== me || m.to.project !== p.project) continue;
      // One terminal's message goes to that terminal alone: another could not show it and would ask again every few seconds.
      if (m.to.terminal && m.to.terminal !== p.terminal) continue;
      const session = m.to.terminal ? p.session : undefined;
      out.push({ id: m.id, kind: m.kind, text: m.text, thread: m.thread, ...(m.replyTo ? { replyTo: m.replyTo } : {}),
        from: "relay:" + m.from.machine + "/" + m.from.name + "/" + m.from.terminal, name: m.from.call, ...(session ? { session } : {}) });
    }
    return out;
  }
  // A newer ask of the same terminal ends the older one: it carries the session id and title the terminal has now.
  function hold(key, res) {
    answer(key, 200, []);
    const timer = setTimeout(() => answer(key, 200, []), HOLD_MS);
    waiting.set(key, { res, timer });
    res.on("close", () => {
      if (waiting.get(key)?.res !== res) return;
      clearTimeout(timer);
      waiting.delete(key);
      const p = presence.get(key);
      if (p) p.seen = Date.now();
    });
  }
  function answer(key, code, out) {
    const w = waiting.get(key);
    if (!w) return;
    clearTimeout(w.timer);
    waiting.delete(key);
    const p = presence.get(key);
    if (p) p.seen = Date.now();
    w.res.writeHead(code, { "content-type": "application/json" });
    w.res.end(JSON.stringify(out));
  }
  /** After a message is queued: the terminals that wait and may take it get it at once. */
  function wake(to) {
    for (const key of to.terminal ? [to.machine + "/" + to.terminal] : [...waiting.keys()]) {
      const p = waiting.has(key) ? presence.get(key) : undefined;
      if (p?.machine !== to.machine || p.project !== to.project) continue;
      const out = pending(to.machine, p);
      if (out.length) answer(key, 200, out);
    }
  }
  /** A Remove, a Leave or a rename: no ask of that machine outlives it. The ones that ask again find out how things are. */
  const release = (machine, code) => { for (const key of waiting.keys()) if (key.startsWith(machine + "/")) answer(key, code, code === 200 ? [] : { say: "This machine has not joined, or was removed." }); };

  // Nothing reads the text of a message that was shown or ended: it is not kept for the week the record stays.
  const end = (m, why) => { m.state = "ended"; m.say = why; delete m.absent; delete m.text; };
  /** A message for one terminal ends with it: it never goes to another. A terminal that only fell silent may come back. */
  function sweep(now) {
    let ended = false;
    for (const m of state.messages) {
      if (m.state !== "queued") continue;
      if (m.to.terminal) {
        // Missing only since the relay started counts as nothing yet: after a restart no terminal has asked.
        const p = presence.get(m.to.machine + "/" + m.to.terminal);
        if (p && now - seenAt(p, now) < GONE_MS) delete m.absent;
        else m.absent ??= now;
      }
      const gone = m.absent !== undefined && now - m.absent >= ABSENT_MS;
      if (gone || now - m.at > KEEP_MS) { end(m, gone ? "Its terminal was gone for a day before it was shown." : "Nobody took it for a week."); ended = true; }
    }
    if (ended) changed();
    const kept = state.messages.filter(m => m.state === "queued" || now - m.at < KEEP_MS);
    if (kept.length !== state.messages.length) { state.messages = kept; changed(); }
    const gone = [];
    for (const [k, p] of presence) if (now - seenAt(p, now) >= GONE_MS) { presence.delete(k); gone.push(p); }
    if (gone.map(p => offline(p.machine, p.seen)).includes(true)) changed();
  }

  function status(me, d, now) {
    sweep(now);
    const m = state.messages.find(x => x.id === d.id && ((x.from.machine === me && !x.from.gone) || x.to.machine === me));
    if (!m) return [200, { state: "unknown" }];
    return [200, { state: m.answered ? "answered" : m.state, ...(m.say ? { say: m.say } : {}) }];
  }

  // Accents go first, so "Máy Của Tôi" is may-cua-toi rather than m-y-c-a-t-i.
  const machineName = raw => String(raw ?? "").normalize("NFD").replace(/\p{M}/gu, "").replace(/[đĐ]/g, "d").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, NAME_MAX) || "machine";
  /** Never another machine's name, even one that is off, nor a name that still leads to one: a suffix, cut to fit. */
  function freeName(raw) {
    const base = machineName(raw);
    const taken = n => !!state.machines[n] || !!state.moved[n];
    if (!taken(base)) return base;
    for (let i = 2; ; i++) {
      const name = base.slice(0, NAME_MAX - String(i).length - 1).replace(/-+$/, "") + "-" + i;
      if (!taken(name)) return name;
    }
  }
  /** The name a message is addressed to, or the one that machine took since. */
  const current = name => state.machines[name] ? name : state.machines[state.moved[name]] ? state.moved[name] : undefined;
  // A name taken by a join or a rename is that machine's now; the old names of a machine that left lead nowhere.
  function drop(machine) {
    for (const [old, now] of Object.entries(state.moved)) if (now === machine) delete state.moved[old];
  }
  /** A machine that was removed, that left, or whose name another took by hand. Nothing waits for that name any more,
   * and what it sent is nobody's: the name may be another machine's tomorrow, and a late answer would go there. */
  function gone(machine, why) {
    release(machine, 401);
    drop(machine);
    for (const [k, p] of presence) if (p.machine === machine) presence.delete(k);
    state.messages = state.messages.filter(m => !(m.state === "queued" && m.from.machine === machine));
    for (const m of state.messages) {
      if (m.from.machine === machine) m.from.gone = true;
      if (m.state === "queued" && m.to.machine === machine) end(m, why);
    }
  }
  /** Online from its terminals; else the last time it was seen, kept when it went offline. */
  function machines(now) {
    return Object.entries(state.machines).map(([machine, m]) => {
      const terms = open(now).filter(p => p.machine === machine);
      return { machine, terminals: terms.length, seen: Math.max(0, ...terms.map(p => seenAt(p, now))) || m.seen };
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
    release(me, 200);
    const moving = [...presence].filter(([, p]) => p.machine === me);
    for (const [k, p] of moving) { presence.delete(k); presence.set(name + "/" + p.terminal, { ...p, machine: name }); }
    // Every message, not only queued ones: a reply finds its question's machine there.
    for (const m of state.messages) {
      if (m.from.machine === me && !m.from.gone) m.from.machine = name;
      if (m.to.machine === me) m.to.machine = name;
    }
    changed();
    say(me + " is now " + name + ".");
    return [200, { machine: name }];
  }

  /** The machine makes its own key, so a join whose answer was lost, sent again, is still one machine. Synchronous, so
   * twenty machines of one host name joining at once each get a name of their own. */
  function clusterJoin(d, now) {
    const cluster = clusterKey();
    if (!cluster || typeof d.cluster !== "string" || !same(d.cluster, cluster)) return [403, { say: "Not this relay's cluster key." }];
    if (typeof d.key !== "string" || !/^[\w-]{32,200}$/.test(d.key)) return [400, { say: "A machine key is needed." }];
    const known = machineOf(d.key);
    if (known) return [200, { machine: known }];
    if (state.removed.includes(sha(d.key))) return [403, { say: "This machine was removed from the relay." }];
    const machine = freeName(d.machine);
    state.machines[machine] = { hash: sha(d.key), joined: now };
    changed();
    say(machine + " joined with the join file.");
    return [200, { machine }];
  }

  const rootOf = n => n.corrects ?? n.id;
  /** Over the number kept, whole notes go with their corrections, the ones nobody touched longest first: a cut by age
   * alone could drop a note and keep the correction just saved under it. */
  function capped(all) {
    if (all.length <= NOTES_KEPT) return all;
    const groups = new Map();
    all.forEach((n, i) => {
      const g = groups.get(rootOf(n)) ?? groups.set(rootOf(n), { size: 0 }).get(rootOf(n));
      g.size++;
      // Its place in the list, not its time: after the clock was set back, the note just saved would be the oldest.
      g.last = i;
    });
    const out = new Set();
    let size = all.length;
    for (const [root, g] of [...groups].sort((a, b) => a[1].last - b[1].last)) {
      // The group just written to never goes, though one note with thousands of corrections then passes the number.
      if (size <= NOTES_KEPT || out.size === groups.size - 1) break;
      out.add(root);
      size -= g.size;
    }
    return all.filter(n => !out.has(rootOf(n)));
  }
  /** A correction keeps the note it corrects as written, so a session with an older view never erases a newer note. */
  function note(me, d, now) {
    if (typeof d.text !== "string" || !d.text.trim() || d.text.length > NOTE_MAX) return [400, { say: "A note is 1 to " + NOTE_MAX + " characters." }];
    const fixed = d.corrects === undefined ? undefined : notes.find(n => n.id === d.corrects);
    if (d.corrects !== undefined && !fixed) return [404, { say: "No note has the id " + String(d.corrects).slice(0, 200) + "." }];
    const who = String(d.who ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || "session";
    const id = randomUUID();
    const next = capped([...notes, { id, at: now, from: who + "@" + me, project: String(d.project ?? "").slice(0, 80), text: d.text,
      ...(fixed && { corrects: rootOf(fixed) }) }]);
    // On disk first: a note the relay said it saved is there after a restart.
    save(notesFile, next);
    notes = next;
    return [200, { id }];
  }
  const lower = n => (n.project + "\n" + n.text).toLowerCase();
  /** The note, its last corrections, and for a word none of those has, the newest correction that has it. */
  function shownOf(group, words) {
    if (group.length <= 1 + CORRECTIONS_SHOWN) return group;
    const show = new Set([group[0], ...group.slice(-CORRECTIONS_SHOWN)]);
    let has = [...show].map(lower).join("\n");
    for (const w of words) {
      const n = has.includes(w) ? undefined : group.findLast(n => lower(n).includes(w));
      if (!n) continue;
      show.add(n);
      has += "\n" + lower(n);
    }
    return group.filter(n => show.has(n));
  }
  /** The best few notes, each with its corrections: rarest words matched, then newest. */
  function findNotes(d) {
    const words = [...new Set(String(d.words ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean))];
    if (!words.length) return [400, { say: "Give words to look for." }];
    const groups = new Map();
    for (const n of notes) (groups.get(rootOf(n)) ?? groups.set(rootOf(n), []).get(rootOf(n))).push(n);
    const found = [...groups.values()].map(group => {
      const text = group.map(lower).join("\n");
      return { group, has: words.filter(w => text.includes(w)), at: Math.max(...group.map(n => n.at)) };
    }).filter(f => f.has.length);
    // A word most notes have says little, so a long note does not win on common words.
    const times = new Map();
    for (const f of found) for (const w of f.has) times.set(w, (times.get(w) ?? 0) + 1);
    const score = f => f.has.reduce((s, w) => s + 1 / times.get(w), 0);
    return [200, found.map(f => ({ ...f, score: score(f) })).sort((a, b) => b.score - a.score || b.at - a.at).slice(0, FOUND)
      .map(f => shownOf(f.group, f.has))];
  }

  function joinWith(d, now, bearer) {
    if (d.cluster !== undefined) return clusterJoin(d, now);
    if (!code || now > code.until) return [403, { say: "No join code is open. " + (o.hosted ? "On the machine that hosts, open /shipgang machines and choose Add a machine." : "On the relay machine run: node relay.mjs code") }];
    if (typeof d.code !== "string" || !same(d.code.toUpperCase().replace(/[^A-Z0-9]/g, ""), code.letters)) return [403, { say: "Wrong code." }];
    code = undefined;
    // A machine that joins again sends the key it has from here and keeps its name. A name another machine has is that
    // machine's: the one that joins gets a free one, as with the join file.
    const machine = (bearer && machineOf(bearer)) || freeName(d.machine);
    const key = randomBytes(32).toString("base64url");
    state.machines[machine] = { hash: sha(key), joined: now };
    changed();
    say(machine + " joined.");
    return [200, { machine, key }];
  }

  const routes = {
    "/contacts": (me, d, now) => [200, contacts(me, d, now)],
    "/send": send,
    "/inbox": inbox,
    "/status": status,
    "/ack": (me, d) => {
      const m = state.messages.find(x => x.id === d.id);
      if (m?.to.machine === me && m.state === "queued") { m.state = "shown"; delete m.absent; delete m.text; changed(); }
      return [200, {}];
    },
    "/leave": (me, d, now) => {
      answer(me + "/" + d.terminal, 200, []);
      const was = presence.delete(me + "/" + d.terminal);
      const mine = state.messages.filter(m => m.state === "queued" && m.to.machine === me && m.to.terminal === d.terminal);
      for (const m of mine) end(m, "The terminal closed before it was shown.");
      if ((was && offline(me, now)) || mine.length) changed();
      return [200, {}];
    },
    // `me`: a rename whose answer was lost still reaches the machine that made it.
    "/machines": (me, d, now) => [200, { me, machines: machines(now) }],
    "/rename": rename,
    "/note": note,
    "/notes": (me, d) => findNotes(d),
    "/forget": me => {
      delete state.machines[me];
      gone(me, "The machine left the relay.");
      changed();
      say(me + " left.");
      return [200, {}];
    },
  };
  const adminRoutes = {
    // The key is only in the file and in this answer to the relay machine's own command, never in the relay's output.
    "/admin/key": (now, d) => {
      if (d.op === "off") {
        rmSync(joinFile, { force: true });
        say("Joining with the join file is off.");
        return [200, { say: "Joining with the join file is off: " + joinFile + " is deleted. Machines that joined keep their own keys." }];
      }
      if (d.op !== undefined && d.op !== "new") return [400, { say: "Usage: node relay.mjs key [new | off]" }];
      const line = hostPort(reach, port) + " " + ((d.op !== "new" && clusterKey()) || randomBytes(32).toString("base64url")) + " " + tls.pin;
      save(joinFile, line + "\n");
      if (d.op === "new") say("A new cluster key is in the join file; the old one no longer joins.");
      const where = joinFile === join(homedir(), ".shipgang-machines", "join") ? " on every other machine; this one reads it where it is. " : " on every machine, this one too. ";
      // Not the key itself: the answer lands in scrollback or a transcript.
      return [200, { say: "The join file for " + hostPort(reach, port) + " is " + joinFile + ".\nCopy it to ~/.shipgang-machines/join" + where
        + "Claude Code there joins by itself the next time it starts." }];
    },
    "/admin/code": () => { const text = newCode(); say(text); return [200, { say: text, join: joinLine() }]; },
    // For the Machines page of the machine that hosts: the same line while its code is open, else one with a new code.
    "/admin/line": now => {
      if (!code || now > code.until) newCode();
      // A relay started by hand or as a service does not end with Stop hosting, so the page must not offer it.
      return [200, { join: joinLine(), hosted: o.hosted }];
    },
    "/admin/list": now => [200, machines(now).map(m => ({ ...m, joined: state.machines[m.machine].joined }))],
    "/admin/remove": (now, d) => {
      if (!state.machines[d.machine]) return [404, { say: "No machine called " + d.machine + " has joined." }];
      state.removed.push(state.machines[d.machine].hash);
      delete state.machines[d.machine];
      gone(d.machine, "The machine was removed from the relay.");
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
        if (req.url === "/hello") out = [200, { relay: "shipgang-contacts", version: 2, pin: tls.pin }];
        else if (req.url === "/join") out = joinWith(d, now, bearer);
        else if (adminRoutes[req.url]) out = same(bearer, state.admin) ? adminRoutes[req.url](now, d) : [403, { say: "Only the relay machine's own commands." }];
        else if (routes[req.url]) {
          const me = bearer && machineOf(bearer);
          out = me ? routes[req.url](me, d, now) : [401, { say: "This machine has not joined, or was removed." }];
        } else out = [404, { say: "No such call." }];
      } catch {
        out = [400, { say: "Not a contacts call." }];
      }
      if (out === HOLD) return hold(bearer && machineOf(bearer) + "/" + d.terminal, res);
      reply(...out);
    });
  }

  const hosts = addresses(o.listen);
  const servers = [];
  let port = o.port;
  const reach = hosts.find(h => kindOf(h) === "tailscale") ?? hosts.find(h => kindOf(h) === "LAN") ?? hosts[0];
  const joinLine = () => "/shipgang join " + hostPort(reach, port) + " " + shown(code.letters) + " " + tls.pin;
  if (o.hosted && !o.listen.length && kindOf(reach) === "this machine") {
    console.error("This machine has neither a Tailscale nor a LAN address now, so no other machine could reach a relay here.");
    process.exit(3);
  }
  const listenAll = async () => {
    for (const host of hosts) {
      const server = createServer(tls ?? {}, handle);
      await new Promise((resolve, reject) => server.once("error", reject).listen(port, host, resolve));
      port = server.address().port;
      // Made by the one process that holds the port: two that start at once would write the key and the certificate
      // over each other.
      if (!tls) {
        tls = certificate(dirname(o.state));
        server.setSecureContext(tls);
      }
      servers.push(server);
    }
  };
  listenAll().then(() => {
    if (o.hosted && !hosting()) process.exit(0);
    state.port = port;
    // For the sessions of this machine: they compare it with what answers on the port before they use it.
    state.pin = tls.pin;
    save(o.state, state);
    const width = Math.max(...hosts.map(h => hostPort(h, port).length));
    const lines = hosts.map(h => "  " + hostPort(h, port).padEnd(width + 3) + kindOf(h));
    const text = newCode();
    console.log("ShipGang relay is listening on:\n" + lines.join("\n") + "\n" + text
      + "\nOn another machine, in Claude Code: " + joinLine()
      + "\nThe relay keeps running until you stop it (Ctrl+C).");
  }, error => {
    console.error("The relay could not listen: " + error.message);
    // 2: another relay holds the port, which a session that hosts takes as the answer to its start.
    process.exit(error.code === "EADDRINUSE" ? 2 : 1);
  });
  // A relay a session started ends once Stop hosting has changed the choice, once that session is gone, killed or
  // not, and once the address in its join line is gone or this machine has one it does not listen on: the next session
  // that asks starts it, on the right ones. Any other that goes, as with a virtual machine's, ends nothing: a restart
  // would void the line someone just copied.
  const parent = process.ppid;
  const moved = () => { const now = addresses([]); return !now.includes(reach) || now.some(a => !hosts.includes(a)); };
  const astray = () => !hosting() || process.ppid !== parent || (!o.listen.length && moved());
  // Claude Code ends a session's processes before its session.end hooks run, so the /leave of the terminal that runs this
  // relay would find nobody: the relay ends that terminal's messages itself. Saved at once, before the exit.
  const closed = () => {
    for (const p of [...presence.values()]) if (p.terminal === o.terminal) routes["/leave"](p.machine, p, Date.now());
    process.exit(0);
  };
  if (o.hosted) for (const s of ["SIGTERM", "SIGHUP"]) process.on(s, closed);
  setInterval(() => {
    if (o.hosted && process.ppid !== parent) closed();
    if (o.hosted && astray()) process.exit(0);
    sweep(Date.now());
  }, 1000).unref();
}

// A session that started the relay may be killed while the relay runs on: nothing reads its output then.
for (const out of [process.stdout, process.stderr]) out.on("error", () => {});
const o = parse(process.argv.slice(2));
if (o.command === "help") console.log(usage);
else if (o.command === "start") {
  try { serve(o); } catch (error) { console.error(error.message); process.exit(1); }
} else admin(o).then(text => console.log(text), error => { console.error(error.message); process.exit(1); });
