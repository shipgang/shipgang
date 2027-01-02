// The join file: a line with this relay's address, a cluster key and its pin, that joins any machine that has it.
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, readFileSync, rmSync, statSync } from "node:fs";
import { write } from "./store.ts";

const CLUSTER = /^[\w-]{32,200}$/;
const KEY_BYTES = 32;
const OTHERS = 0o077;
const existsOf = (path: string) => { try { lstatSync(path); return true; } catch { return false; } };
const isLoopback = (address: string) => /^(?:127\.0\.0\.1|\[::1\]):\d+$/.test(address);

export class JoinFile {
  readonly path: string;
  private readonly pin: () => string | undefined;
  private readonly state: { keyOff?: boolean };
  private readonly save: () => void;
  constructor(path: string, pin: () => string | undefined, state: { keyOff?: boolean }, save: () => void) {
    this.path = path;
    this.pin = pin;
    this.state = state;
    this.save = save;
  }
  /** Read at each join, so a new key or none counts at once. */
  cluster(): string | undefined {
    const parts = this.parts();
    return parts && parts[2] === this.pin() ? parts[1] : undefined;
  }
  private parts(): string[] | undefined {
    let parts: string[];
    try { parts = readFileSync(this.path, "utf8").trim().split(/\s+/); } catch { return undefined; }
    return parts.length >= 3 && CLUSTER.test(parts[1]!) ? parts : undefined;
  }
  private linked() {
    try { return lstatSync(this.path).isSymbolicLink(); } catch { return false; }
  }
  /** Stays off across restarts. */
  off() { rmSync(this.path, { force: true }); this.state.keyOff = true; this.save(); }
  /** Written as the person asks; renew: with a new key, so the old one no longer joins. Else why it was left as it is. */
  ensure(line: (cluster: string) => string, renew: boolean): string | undefined {
    // Writing through a link would replace the link and leave its target old.
    if (this.linked()) return this.path + " is a link, so the relay leaves it as it is. Put a file of its own there to change it.";
    const cluster = (!renew && this.cluster()) || randomBytes(KEY_BYTES).toString("base64url");
    write(this.path, line(cluster) + "\n", true);
    if (this.state.keyOff) { delete this.state.keyOff; this.save(); }
  }
  /** At a start, as k3s writes its token: made when missing, and moved to this start's address when it is this relay's
   * own, but never to this machine's own over another. Else why it was left as it is. */
  start(line: (cluster: string) => string, loopback: boolean): string | undefined {
    if (!existsOf(this.path)) return this.ensure(line, false);
    if (this.linked()) return this.path + " is a link, so the relay leaves it as it is.";
    const parts = this.parts();
    if (!parts) return this.path + " is not a join line, so the relay leaves it as it is.";
    if (parts[2] !== this.pin()) return this.path + " is for another relay, so the relay leaves it as it is: key writes this relay's there.";
    const next = line(parts[1]!);
    // Started by hand while offline: this machine's own address would hide the one the others reach it at.
    if (next !== parts.join(" ") && !(loopback && !isLoopback(parts[0]!))) write(this.path, next + "\n", true);
    // Kept as it is, it is still closed to others, as a start that writes it leaves it.
    else if (statSync(this.path).mode & OTHERS) chmodSync(this.path, 0o600);
  }
}
