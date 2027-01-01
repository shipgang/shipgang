import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lanRelay, Machine, remote, Session } from "./contacts-fixture.mjs";

const POLL = 4000;
const JOIN = "/home/me/.shipgang-machines/join";
// Claude Code as the install needs it: plugin list, marketplace add, install. Each call is written to its home.
const CLAUDE = [
  "#!/bin/sh",
  'echo "$*" >> "$HOME/claude.log"',
  'case "$1 $2" in',
  '  "plugin list") [ ! -f "$HOME/has" ] || printf "  shipgang@shipgang\\n    Version: %s\\n" "$(cat "$HOME/has")";;',
  '  "plugin install") [ ! -f "$HOME/fails" ] || { cat "$HOME/fails"; exit 1; }; touch "$HOME/has";;',
  "esac",
].join("\n") + "\n";

/** A curl that notes each call, on a network where 10.9.9.9 and 10.9.9.7 fail at once and 10.9.9.8 is this machine. */
function network(t) {
  const bin = mkdtempSync(join(tmpdir(), "ssh-net-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(join(bin, "curl"), [
    "#!/bin/sh",
    'echo "$*" >> ' + join(bin, "calls"),
    'case "$*" in *10.9.9.9*|*10.9.9.7*) exit 7;; esac',
    'exec /usr/bin/curl "$@" --connect-to 10.9.9.8::127.0.0.1:',
  ].join("\n") + "\n", { mode: 0o755 });
  return { bin, calls: () => existsSync(join(bin, "calls")) ? readFileSync(join(bin, "calls"), "utf8") : "" };
}

/** A machine the person reaches by ssh: its own home, maybe Claude Code or a network, maybe a join file already. */
function reached(t, { claude = false, net, file, conn } = {}) {
  const home = mkdtempSync(join(tmpdir(), "ssh-target-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = claude ? join(home, "bin") : net?.bin;
  if (claude) { mkdirSync(bin); writeFileSync(join(bin, "claude"), CLAUDE, { mode: 0o755 }); }
  if (file) { mkdirSync(join(home, ".shipgang-machines"), { mode: 0o700 }); writeFileSync(join(home, ".shipgang-machines", "join"), file + "\n", { mode: 0o600 }); }
  return { home, bin, conn, file: () => readFileSync(join(home, ".shipgang-machines", "join"), "utf8") };
}
async function lineOf(lan) {
  await lan.cli("key");
  return readFileSync(join(dirname(lan.state), "join"), "utf8").trim();
}
const mode = path => (statSync(path).mode & 0o777).toString(8);
/** Its membership of the relay with this pin, where membership.ts keeps it; with no fields, the path only. */
function membership(target, pin, fields) {
  const dir = join(target.home, ".shipgang", "v1", "relays");
  const path = join(dir, createHash("sha256").update(pin).digest("hex").slice(0, 32) + ".json");
  if (fields) { mkdirSync(dir, { recursive: true, mode: 0o700 }); writeFileSync(path, JSON.stringify({ pin, ...fields }), { mode: 0o600 }); }
  return path;
}

test("Add by ssh writes the join file there and installs ShipGang, one line each; a refusal or a lost login stops no other", async t => {
  const lan = await lanRelay(t);
  const line = await lineOf(lan);
  const [, key, pin] = line.split(" ");
  const m = new Machine();
  m.disk.set(JOIN, { text: line + "\n", mtime: 0, version: 1 });
  const a = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  const studio = reached(t, { claude: true });
  const nas = reached(t);
  const other = "192.168.1.9:7466 " + "o".repeat(43) + " " + "P".repeat(43) + "=";
  const box = reached(t, { file: other });
  membership(box, other.split(" ")[2], { host: "192.168.1.9", port: 7466, key: "k".repeat(64) });
  const old = reached(t, { claude: true, file: line.replace(/:\d+ /, ":1 ") });
  writeFileSync(join(old.home, "has"), "0.6.7");
  Object.assign(m.ssh, { studio, "me@nas": nas, box, old });
  const said = (await a.slash("add studio me@nas box gone old -oProxyCommand=touch a;b")).split("\n");
  assert.equal(said.length, 7);
  const addr = line.split(" ")[0];
  assert.equal(said[0], "studio: wrote ~/.shipgang-machines/join there (only that user can read it), for the relay at " + addr
    + ". Installed ShipGang there with claude plugin install: sessions started there from now on join.");
  assert.match(said[1], /^me@nas: wrote .* No Claude Code there: once it and ShipGang are installed, it joins\.$/);
  assert.equal(said[2], "box: not added; box's ~/.shipgang-machines/join is for the relay at 192.168.1.9:7466. To use this one, run /shipgang leave there first.");
  assert.match(said[3], /^gone: ssh could not log in to gone: ssh: Could not resolve hostname gone: .* Run ssh gone once yourself to see why\.$/);
  assert.match(said[4], /^old: wrote .* ShipGang 0\.6\.7 was there: its open sessions join within a minute, unless it is in another relay by a code\.$/, "the same relay: an old address is repaired");
  assert.deepEqual(said.slice(5), ["-oProxyCommand=touch is not an ssh name ([user@]host of letters, digits, . _ -).", "a;b is not an ssh name ([user@]host of letters, digits, . _ -)."]);
  for (const t of [studio, nas, old]) {
    assert.equal(t.file(), line + "\n");
    assert.deepEqual([mode(join(t.home, ".shipgang-machines")), mode(join(t.home, ".shipgang-machines", "join"))], ["700", "600"]);
  }
  assert.equal(box.file(), other + "\n", "the file of a relay it is in stays");
  assert.equal(readFileSync(join(studio.home, "claude.log"), "utf8"), "plugin list\nplugin marketplace add shipgang/shipgang\nplugin install shipgang@shipgang\n");
  assert.deepEqual(m.sshCalls.map(c => c.at(-2)).sort(), ["box", "gone", "me@nas", "old", "studio"], "a name that is not one never reaches ssh");
  for (const c of m.sshCalls) {
    assert.deepEqual(c.slice(0, 11), ["ssh", "-a", "-x", "-o", "BatchMode=yes", "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=15", "-T", "--"]);
    assert.equal(c.at(-1), "sh -s");
    assert.ok(!c.join(" ").includes(key) && !c.join(" ").includes(pin), "the key goes on stdin, never in argv");
  }
});

test("Add takes over the join file of a relay the machine left or never joined, and undoes a leave of this relay there", async t => {
  const lan = await lanRelay(t);
  const line = await lineOf(lan);
  const pin = line.split(" ")[2];
  const m = new Machine();
  m.disk.set(JOIN, { text: line + "\n", mtime: 0, version: 1 });
  const a = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  const otherPin = "P".repeat(43) + "=";
  const other = "192.168.1.9:7466 " + "o".repeat(43) + " " + otherPin;
  const quit = reached(t, { file: other });
  membership(quit, otherPin, { host: "192.168.1.9", port: 7466, left: true });
  const spare = reached(t, { file: other });
  const back = reached(t);
  membership(back, pin, { host: "127.0.0.1", port: 1, left: true });
  const member = reached(t);
  membership(member, pin, { host: "127.0.0.1", port: 1, key: "k".repeat(64) });
  Object.assign(m.ssh, { quit, spare, back, member });
  const said = (await a.slash("add quit spare back member")).split("\n");
  const wrote = name => name + ": wrote ~/.shipgang-machines/join there (only that user can read it), for the relay at " + line.split(" ")[0] + ".";
  const none = " No Claude Code there: once it and ShipGang are installed, it joins.";
  assert.deepEqual(said, [
    wrote("quit") + " It replaced the one for the relay at 192.168.1.9:7466, which it had left." + none,
    wrote("spare") + " It replaced the one for the relay at 192.168.1.9:7466, which it had not joined." + none,
    wrote("back") + " It had left this relay: that leave is undone there, so it joins again." + none,
    wrote("member") + none,
  ]);
  for (const t of [quit, spare, back, member]) assert.equal(t.file(), line + "\n");
  assert.match(readFileSync(membership(quit, otherPin), "utf8"), /"left":true/, "it stays out of the relay it left");
  assert.equal(existsSync(membership(back, pin)), false);
  assert.match(readFileSync(membership(member, pin), "utf8"), /"key":"k+"/, "a key it has stays");
});

test("Claude Code off the PATH of ssh is found where a login shell or its installer puts it", async t => {
  const lan = await lanRelay(t);
  const line = await lineOf(lan);
  const m = new Machine();
  m.disk.set(JOIN, { text: line + "\n", mtime: 0, version: 1 });
  const a = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  const login = reached(t);
  const installer = reached(t);
  for (const [home, dir] of [[login.home, "opt"], [installer.home, ".local/bin"]]) {
    mkdirSync(join(home, dir), { recursive: true });
    writeFileSync(join(home, dir, "claude"), CLAUDE, { mode: 0o755 });
  }
  // A shell that knows it only as a login shell, as a PATH set in ~/.profile.
  login.shell = join(login.home, "login");
  writeFileSync(login.shell, '#!/bin/sh\n[ "$1" = -lc ] && echo "$HOME/opt/claude"\n', { mode: 0o755 });
  // A folder of that name is no program: the next place is tried.
  const other = reached(t);
  mkdirSync(join(other.home, ".local/bin/claude"), { recursive: true });
  mkdirSync(join(other.home, ".claude/local"), { recursive: true });
  writeFileSync(join(other.home, ".claude/local/claude"), CLAUDE, { mode: 0o755 });
  Object.assign(m.ssh, { login, installer, other });
  const said = (await a.slash("add login installer other")).split("\n");
  assert.equal(said.length, 3);
  for (const one of said) assert.match(one, /Installed ShipGang there/);
});

test("the address written is the first of the relay's that answers from there: the file's, else the one ssh came by; none, no file", async t => {
  const lan = await lanRelay(t);
  const line = await lineOf(lan);
  const net = network(t);
  const moved = line.replace("127.0.0.1:", "10.9.9.9:");
  const m = new Machine();
  m.disk.set(JOIN, { text: moved + "\n", mtime: 0, version: 1 });
  const a = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  const lan2 = reached(t, { net });
  const far = reached(t, { net, conn: "10.9.9.7 50022 10.9.9.7 22" });
  Object.assign(m.ssh, { lan2, far });
  const [near, away] = (await a.slash("add lan2 far")).split("\n");
  assert.match(near, /^lan2: wrote .* for the relay at 127\.0\.0\.1:\d+\./);
  assert.equal(lan2.file(), line + "\n");
  const port = line.split(" ")[0].split(":")[1];
  assert.equal(away, "far: not added; far cannot reach the relay at 10.9.9.9:" + port + " or 10.9.9.7:" + port + ".");
  assert.throws(() => far.file(), /ENOENT/);
  // Only an address the joining side takes: nothing public, no zone; a v4 address in v6 form is the v4 one.
  const pub = reached(t, { net, conn: "0.0.0.3 50022 0.0.0.3 22" });
  const zone = reached(t, { net, conn: "fd00::1%eth0 50022 fd00::2 22" });
  const mapped = reached(t, { net, conn: "::ffff:127.0.0.1 50022 ::ffff:127.0.0.1 22" });
  Object.assign(m.ssh, { pub, zone, mapped });
  assert.deepEqual((await a.slash("add pub zone mapped")).split("\n").map(l => l.replace(/ No Claude Code.*/, "")), [
    "pub: not added; pub cannot reach the relay at 10.9.9.9:" + port + ".",
    "zone: not added; zone cannot reach the relay at 10.9.9.9:" + port + ".",
    "mapped: wrote ~/.shipgang-machines/join there (only that user can read it), for the relay at 127.0.0.1:" + port + ".",
  ]);
  // Both answer: the file's own stays, as a tailnet address outlives a change of network.
  m.disk.set(JOIN, { text: line.replace("127.0.0.1:", "10.9.9.8:") + "\n", mtime: 0, version: 2 });
  m.ssh.both = reached(t, { net });
  assert.match(await a.slash("add both"), /^both: wrote .* for the relay at 10\.9\.9\.8:\d+\./);
  // Only a relay's own kind of address gets a curl: an IP of a private range or Tailscale and a port, nothing else.
  let version = 3;
  for (const address of ["169.254.169.254:443/latest?x", "10.dead.beef.cafe:443", "127.0.0.{1}:" + port, "8.8.8.8:443", "010.0.0.1:443", "172.016.0.1:443", "100.064.0.1:443", "10.0.0.1:99999", "10.0.0.256:443", "fd00::1:443"]) {
    m.disk.set(JOIN, { text: line.replace(/^\S+/, address) + "\n", mtime: 0, version: version++ });
    const none = reached(t, { net });
    m.ssh.none = none;
    const calls = net.calls();
    assert.equal(await a.slash("add none"), "none: not added; ~/.shipgang-machines/join names " + address + ", not a private or Tailscale address of a relay, so nothing was written on none.");
    assert.equal(net.calls(), calls, address + " got no curl");
    assert.equal(existsSync(join(none.home, ".shipgang-machines")), false);
  }
});

/** The machine that adds, with the join file of a running relay. */
async function adder(t) {
  const lan = await lanRelay(t);
  const line = await lineOf(lan);
  const m = new Machine();
  m.disk.set(JOIN, { text: line + "\n", mtime: 0, version: 1 });
  const a = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  const wrote = name => name + ": wrote ~/.shipgang-machines/join there (only that user can read it), for the relay at " + line.split(" ")[0] + ".";
  return { m, a, wrote };
}

test("what the other machine says is shown without control or hidden characters, and bounded", async t => {
  const { m, a, wrote } = await adder(t);
  const otherPin = "P".repeat(43) + "=";
  const evil = reached(t, { file: "\x1b]52;c;SGk=\x07\u202e10.0.0.9:7466 " + "o".repeat(43) + " " + otherPin });
  membership(evil, otherPin, { host: "10.0.0.9", port: 7466, key: "k".repeat(64) });
  const failing = reached(t, { claude: true });
  writeFileSync(join(failing.home, "fails"), "\x1b[2J\u2066no\u200b space\u{E0020}\u{E0041} left\n");
  const refused = Object.assign(reached(t), { refuse: "Permission denied\x1b]52;c;SGk=\x07 " + "x".repeat(1000) + "\n" });
  Object.assign(m.ssh, { evil, failing, refused });
  assert.deepEqual((await a.slash("add evil failing refused")).split("\n"), [
    "evil: not added; evil's ~/.shipgang-machines/join is for the relay at ]52;c;SGk=10.0.0.9:7466. To use this one, run /shipgang leave there first.",
    wrote("failing") + " Installing ShipGang failed: [2Jno space left",
    "refused: ssh could not log in to refused: " + ("Permission denied]52;c;SGk= " + "x".repeat(1000)).slice(0, 400) + " Run ssh refused once yourself to see why.",
  ]);
});

test("Add reads a join file here and there by its first three fields, as a later version may add more", async t => {
  const { m, a, wrote } = await adder(t);
  const line = m.disk.get(JOIN).text.trim();
  m.disk.set(JOIN, { text: line + " later\n", mtime: 1, version: 2 });
  m.ssh.later = reached(t, { file: line + " later" });
  assert.equal(await a.slash("add later"), wrote("later") + " No Claude Code there: once it and ShipGang are installed, it joins.");
  assert.equal(m.ssh.later.file(), line + "\n");
});

test("each way a place refuses or stops partway says what is true of it", async t => {
  const { m, a, wrote } = await adder(t);
  const linked = reached(t);
  mkdirSync(join(linked.home, ".shipgang-machines"), { mode: 0o700 });
  symlinkSync(join(linked.home, "elsewhere"), join(linked.home, ".shipgang-machines", "join"));
  const linkdir = reached(t);
  mkdirSync(join(linkdir.home, "real"));
  symlinkSync(join(linkdir.home, "real"), join(linkdir.home, ".shipgang-machines"));
  const broken = reached(t, { file: "hello" });
  const full = reached(t);
  writeFileSync(join(full.home, ".shipgang-machines"), "");
  const cut = Object.assign(reached(t), { cut: "end\nSHIPGANG_JOIN\n".length });
  const older = reached(t, { claude: true });
  writeFileSync(join(older.home, "has"), "0.6.6");
  Object.assign(m.ssh, { linked, broken, full, cut, older, linkdir });
  const said = (await a.slash("add linked broken full cut older linkdir")).split("\n");
  assert.equal(said[0], "linked: not added; linked's ~/.shipgang-machines/join is a link: ShipGang writes only a folder and file of its own there.");
  assert.equal(lstatSync(join(linked.home, ".shipgang-machines", "join")).isSymbolicLink(), true);
  assert.equal(existsSync(join(linked.home, "elsewhere")), false);
  assert.equal(said[1], wrote("broken") + " It replaced one there that was not a join line. No Claude Code there: once it and ShipGang are installed, it joins.");
  assert.match(said[2], /^full: not added; could not write ~\/\.shipgang-machines\/join on full: mkdir: .*\.$/);
  assert.equal(said[3], "cut: not added; what came to cut was cut short, so nothing was written.");
  assert.throws(() => cut.file(), /ENOENT/);
  assert.equal(said[4], wrote("older") + " ShipGang 0.6.6 was there: its sessions join when they start, unless it is in another relay by a code.");
  assert.equal(said[5], "linkdir: not added; linkdir's ~/.shipgang-machines is a link: ShipGang writes only a folder and file of its own there.");
  assert.equal(existsSync(join(linkdir.home, "real", "join")), false);
  // A version plugin list does not show: when its sessions join is not known, so nothing is said of it.
  for (const version of ["", "dev"]) {
    m.ssh.unread = reached(t, { claude: true });
    writeFileSync(join(m.ssh.unread.home, "has"), version);
    assert.equal(await a.slash("add unread"), wrote("unread") + " ShipGang was there.");
  }
  // One at a time: a call past its timeout moves the machine's one clock.
  m.ssh.slow = Object.assign(reached(t, { claude: true }), { late: "cut" });
  assert.equal(await a.slash("add slow"), wrote("slow") + " Installing ShipGang there did not end within 3 minutes: /shipgang add slow again goes on from there.");
  m.ssh.stuck = Object.assign(reached(t), { late: "throws" });
  assert.equal(await a.slash("add stuck"), "stuck: ssh to stuck did not end within 3 minutes. Run /shipgang add stuck again to see whether its ~/.shipgang-machines/join was written.");
});

test("/shipgang join <ssh name> reads that machine's join file, joins with it and says the file is here now; a code-joined one keeps its relay", async t => {
  const lan = await lanRelay(t);
  const line = await lineOf(lan);
  // A field after the third is for a later version: read past, and not written here.
  const host = reached(t, { file: line.replace("127.0.0.1:", "[::1]:") + " later", conn: "127.0.0.9 50022 127.0.0.1 22" });
  const m = new Machine().ownFolder(t);
  m.ssh.host = host;
  m.ssh.empty = reached(t);
  const a = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  assert.equal(await a.slash("join empty"), "Not joined: empty has no ~/.shipgang-machines/join: the machine that hosts writes it while it hosts, unless its key is off.");
  // What the other machine's file names gets no curl from here unless it is a relay's own kind of address.
  const net = network(t);
  m.shEnv = { ...process.env, PATH: net.bin + ":" + process.env.PATH };
  for (const address of ["169.254.169.254:443/latest?x", "10.dead.beef.cafe:443"]) {
    m.ssh.evil = reached(t, { file: line.replace(/^\S+/, address) });
    assert.equal(await a.slash("join evil"), "Not joined: ~/.shipgang-machines/join names " + address + ", not a private or Tailscale address of a relay, so nothing was written on this machine.");
  }
  assert.equal(net.calls(), "");
  assert.equal(existsSync(join(m.real, "join")), false);
  m.shEnv = undefined;
  // What came short of its end runs not at all.
  m.ssh.cut = { ...host, cut: 2 };
  assert.match(await a.slash("join cut"), /^Not joined: sh did not answer on cut/);
  assert.equal(await m.joined(), undefined);
  const said = await a.slash("join host");
  assert.match(said, /^Joining the relay at 127\.0\.0\.1:\d+ with ~\/\.shipgang-machines\/join\. .*\n~\/\.shipgang-machines\/join from host is on this machine now, readable only by you: it joins any machine it is copied to\.$/);
  const here = join(m.real, "join");
  assert.equal(readFileSync(here, "utf8"), line + "\n", "at the address ssh reached host by, as the file's own does not answer");
  assert.deepEqual([mode(m.real), mode(here)], ["700", "600"]);
  await m.advance(POLL * 2);
  assert.equal((await m.joined())?.machine, "machine");
  assert.match((await lan.cli("list")).text, /^machine +joined .* 1 open\n$/);

  const coded = new Machine();
  const c = await new Session(coded, { id: "c", cwd: "/work/c", remote }).start();
  assert.match(await c.slash("join " + lan.address + " " + (await lan.newCode()) + " " + lan.pin), /^Joined/);
  coded.ssh.host = host;
  assert.match(await c.slash("join host"), /^This machine joined the relay at 127\.0\.0\.1:\d+ with a code and keeps it\. \/shipgang leave first\.$/);
  assert.equal(coded.sshCalls.length, 0);
});

test("/shipgang join <ssh name> over the file of a relay this machine is in asks for a leave first; after it, joins", async t => {
  const was = await lanRelay(t);
  const lan = await lanRelay(t);
  const line = await lineOf(lan);
  const m = new Machine().ownFolder(t);
  writeFileSync(join(m.real, "join"), (await lineOf(was)) + "\n", { mode: 0o600 });
  m.ssh.host = reached(t, { file: line });
  const a = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  await m.advance(POLL * 2);
  assert.equal((await m.joined())?.pin, was.pin);
  assert.equal(await a.slash("join host"), "Not joined: this machine's ~/.shipgang-machines/join is for the relay at " + was.address + ". To use this one, run /shipgang leave here first.");
  assert.match(await a.slash("leave"), /^Left the relay at /);
  const said = await a.slash("join host");
  assert.match(said, /^Joining the relay at 127\.0\.0\.1:\d+ with ~\/\.shipgang-machines\/join\./);
  assert.ok(said.endsWith(" It replaced the one here for the relay at " + was.address + ", which this machine had left."), said);
  assert.equal(readFileSync(join(m.real, "join"), "utf8"), line + "\n");
  await m.advance(POLL * 2);
  assert.equal((await m.joined())?.pin, lan.pin);
  assert.match((await lan.cli("list")).text, /^machine +joined .* 1 open\n$/);
});

test("a host gives only its own relay's join file: one of another relay there is refused, and no ssh runs", async t => {
  const m = await new Machine().hosts(t);
  const a = await new Session(m, { id: "a", cwd: "/work/a", remote }).start();
  assert.match((await a.host()).line, /^\/shipgang join /);
  const own = readFileSync(join(m.real, "join"), "utf8");
  m.ssh.studio = reached(t);
  assert.match(await a.slash("add studio"), /^studio: wrote ~\/\.shipgang-machines\/join there/);
  assert.equal(m.ssh.studio.file(), own);
  writeFileSync(join(m.real, "join"), "192.168.1.9:7466 " + "o".repeat(43) + " " + "P".repeat(43) + "=\n");
  const calls = m.sshCalls.length;
  assert.match(await a.slash("add studio"), /^~\/\.shipgang-machines\/join here is for the relay at 192\.168\.1\.9:7466, not the one this machine hosts, so Add gives it to nobody\. node .+\/dist\/relay\.mjs key puts this one's there\.$/);
  assert.equal(m.sshCalls.length, calls);
});
