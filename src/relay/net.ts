// Where the relay listens, and the certificate whose key every member pins.
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { createConnection, createServer as createNetServer, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { kindOf } from "../../sdk/src/relay.ts";

export const PORT = 47621;
// Only the owner reads the key and the certificate.
const PRIVATE_UMASK = 0o077;
const PRIVATE_FILE = 0o600;

export function addresses(wanted: string[]): string[] {
  if (wanted.length) {
    const bad = wanted.filter(a => !kindOf(a));
    if (bad.length) throw new Error("Not a private or Tailscale address: " + bad.join(", "));
    return [...new Set(["127.0.0.1", ...wanted])];
  }
  const found = Object.values(networkInterfaces()).flat().flatMap(n => (n && kindOf(n.address) ? [n.address] : []));
  return [...new Set(["127.0.0.1", ...found])];
}

export const hostPort = (address: string, port: number) => (address.includes(":") ? "[" + address + "]" : address) + ":" + port;

/** The pin form: SHA-256 of the key, so the certificate's dates and name never matter. */
export const pinOf = (cert: Buffer) =>
  createHash("sha256").update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" })).digest("base64");

export type Tls = { key: Buffer; cert: Buffer; pin: string };

/** Made once and kept: its pin is in every join line and join file, so a new one means joining every machine again. */
export function certificate(dir: string): Tls {
  const files = { key: join(dir, "relay.key"), cert: join(dir, "relay.crt") };
  try {
    const cert = readFileSync(files.cert);
    return { key: readFileSync(files.key), cert, pin: pinOf(cert) };
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const umask = process.umask(PRIVATE_UMASK);
  try {
    // LibreSSL, macOS's own openssl, writes the curve out in full without ec_param_enc, and curl's handshake then fails.
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-pkeyopt", "ec_param_enc:named_curve",
      "-nodes", "-days", "36500", "-subj", "/CN=shipgang-contacts-relay", "-keyout", files.key + ".tmp", "-out", files.cert + ".tmp"], { stdio: "pipe" });
  } catch (error) {
    const e = error as NodeJS.ErrnoException & { stderr?: Buffer };
    throw new Error(e.code === "ENOENT" ? "The relay makes its certificate once with openssl, and this machine has no openssl. Install it, then start the relay again."
      : "openssl could not make the relay's certificate: " + String(e.stderr ?? e.message).trim());
  } finally { process.umask(umask); }
  for (const f of [files.key, files.cert]) { chmodSync(f + ".tmp", 0o600); renameSync(f + ".tmp", f); }
  return certificate(dir);
}

// macOS takes a socket path of at most 104 bytes with its end, Linux 108.
const SOCKET_MAX = 103;
const PID_RADIX = 36;
const held = (path: string) => new Promise<boolean>(resolve => {
  const c = createConnection(path);
  // Refused: a socket left by a relay that was killed. Anything else, also a stopped process, holds the place.
  c.once("connect", () => { c.destroy(); resolve(true); }).once("error", (e: NodeJS.ErrnoException) => resolve(e.code !== "ECONNREFUSED" && e.code !== "ENOENT"));
});
export type Hold = { ready: () => void };
const bound = (path: string, own: string) => new Promise<Hold>((resolve, reject) => {
  // Until ready, a caller stays connected: a hosted relay that found the folder taken waits on it for this one to answer.
  const waiting = new Set<Socket>();
  let up = false;
  const s = createNetServer(c => {
    if (up) return c.destroy();
    waiting.add(c.on("error", () => {}).on("close", () => waiting.delete(c)));
    c.unref();
  });
  rmSync(own, { force: true });
  s.once("error", reject).listen(own, () => {
    chmodSync(own, PRIVATE_FILE);
    // Named only once it listens: a relay that finds the name refused knows the one before it ended.
    try { linkSync(own, path); } catch (error) { s.close(); return reject(error); } finally { rmSync(own, { force: true }); }
    s.unref();
    resolve({ ready: () => { up = true; for (const c of waiting) c.destroy(); } });
  });
});

/** Settles once the relay that holds the folder answers, ends, or after ms. */
export const answered = (dir: string, ms: number) => new Promise<void>(resolve => {
  const c = createConnection(join(dir, "relay.sock"));
  const done = () => { clearTimeout(timer); c.destroy(); resolve(); };
  const timer = setTimeout(done, ms);
  c.once("close", done).once("error", done);
});

/** One relay per folder for as long as it runs, as tmux finds its server: a second one would offer each message twice. */
export async function holdFolder(dir: string): Promise<Hold> {
  const path = join(dir, "relay.sock");
  const bytes = Buffer.byteLength(path);
  if (bytes > SOCKET_MAX) throw new Error(path + " is " + bytes + " bytes, more than " + SOCKET_MAX + " for the socket that keeps a second relay off this folder. Start the relay with --state in a shorter folder.");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // No longer than relay.sock, and no other running process has this pid.
  const own = join(dir, "s" + process.pid.toString(PID_RADIX) + ".tmp");
  for (let removed = false; ; removed = true) {
    try { return await bound(path, own); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    const was = lstatSync(path, { throwIfNoEntry: false })?.ino;
    if (removed || await held(path)) throw Object.assign(new Error("Another relay runs with " + dir + ". Stop it first, or start this one with --state in another folder."), { code: "ELOCKED" });
    // Only the file found refused: one that another relay put there meanwhile stays.
    if (lstatSync(path, { throwIfNoEntry: false })?.ino === was) rmSync(path, { force: true });
  }
}

