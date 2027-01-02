import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import { parseInvite } from "../sdk/src/invite.ts";
import { joinRelay, parseJoinLine, relayCall, type JoinFile, type JoinLine, type RelayTarget } from "../sdk/src/relay.ts";

export const BUNDLE = join(import.meta.dirname, "../plugin/dist/relay.mjs");
const run = promisify(execFile);

export const call = (to: RelayTarget, op: string, fields: Record<string, unknown> = {}) => relayCall(to, { v: 1, op, name: "web", ...fields });
export const reason = (r: Record<string, unknown>) => (r.error as { reason?: string } | undefined)?.reason;
export const receive = (to: RelayTarget, instance: string, fields: Record<string, unknown> = {}) =>
  call(to, "receive", { name: "api", instance, abilities: [], holdMs: 0, ...fields });
export type Contact = { address: string; name: string; scope: string; note?: string };
/** Joins, and gives what that machine's calls go to. */
export const member = async (join: JoinLine | JoinFile, machine: string): Promise<RelayTarget> => ({ ...join, key: (await joinRelay(join, machine)).key });
/** The built relay as a process of its own, with nothing of the test's environment but PATH and a HOME. */
export const spawnRelay = (args: string[], home: string, entry = BUNDLE) => spawn(process.execPath, [entry, ...args], { env: { PATH: process.env.PATH ?? "", HOME: home } });
/** A throwaway HOME, deleted after the test. */
export function tempHome(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "machines-relay-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

// The relay prints an invite; these specs join with the one-address line it still takes.
const INVITE = /\/shipgang join (sg1\.\S+)\n/;
export function oneAddress(printed: string): JoinLine {
  const i = parseInvite(INVITE.exec(printed)?.[1] ?? "");
  return parseJoinLine(i.addresses[0] + ":" + i.port + " " + i.code + " " + i.pin);
}

/** The built relay in a throwaway HOME on loopback, killed and deleted after the test. as: the name of a link it is
 * started through, as npm installs it. */
export async function relay(t: TestContext, as?: string) {
  const home = mkdtempSync(join(tmpdir(), "machines-relay-"));
  const entry = as ? join(home, "bin", as) : BUNDLE;
  if (as) { mkdirSync(join(home, "bin")); symlinkSync(BUNDLE, entry); }
  const state = join(home, ".shipgang-machines", "relay.json");
  let child: ChildProcess | undefined;
  let out = "";
  async function start(port = 0): Promise<JoinLine> {
    const c = spawnRelay(["--listen", "127.0.0.1", "--port", String(port), "--state", state], home, entry);
    child = c;
    out = "";
    c.stderr.on("data", (chunk: Buffer) => { out += chunk; });
    return await new Promise<JoinLine>((resolve, reject) => {
      c.stdout.on("data", (chunk: Buffer) => {
        out += chunk;
        if (INVITE.test(out)) resolve(oneAddress(out));
      });
      c.once("exit", () => reject(new Error("the relay did not start: " + out)));
    });
  }
  async function stop(signal: NodeJS.Signals = "SIGTERM") {
    if (!child || child.exitCode !== null) return;
    const exit = once(child, "exit");
    child.kill(signal);
    await exit;
  }
  t.after(async () => { await stop("SIGKILL"); rmSync(home, { recursive: true, force: true }); });
  const cli = async (...args: string[]) => (await run(process.execPath, [entry, ...args, "--state", state], { env: { PATH: process.env.PATH ?? "", HOME: home } })).stdout;
  const newCode = async () => oneAddress(await cli("code"));
  return { home, start, stop, cli, newCode, line: await start(), printed: () => out, signal: (s: NodeJS.Signals) => child?.kill(s) };
}

/** One POST as it goes on the wire, the relay's key not checked, so a test can send what no client would. */
export function raw(to: RelayTarget, method: string, path: string, body: string, key = "") {
  return new Promise<{ status: number; body: string; close: boolean }>((resolve, reject) => {
    const req = request({ host: to.host, port: to.port, path, method, rejectUnauthorized: false, headers: { authorization: "Bearer " + key } }, res => {
      let text = "";
      res.setEncoding("utf8").on("data", (c: string) => { text += c; }).on("end", () =>
        resolve({ status: res.statusCode ?? 0, body: text, close: res.headers.connection === "close" }));
    });
    req.on("error", reject).end(body);
  });
}

type Caller = { from: string; name: string };

/** The conformance suite's fixture over the relay: app and worker are two machines that joined. */
export async function relayFixture(t: TestContext) {
  const r = await relay(t);
  const keys = new Map([["app", (await joinRelay(r.line, "app")).key], ["worker", (await joinRelay(await r.newCode(), "worker")).key]]);
  let at: RelayTarget = r.line;
  async function wire(caller: Caller, body: string): Promise<object> {
    const out = await raw(at, "POST", "/v1", body, keys.get(caller.from));
    if (out.status !== 200) throw new Error("the relay answered " + out.status + ": " + out.body);
    return JSON.parse(out.body) as object;
  }
  return {
    wire,
    request: (caller: Caller, req: Record<string, unknown>) =>
      wire(caller, JSON.stringify(req.op === "hello" || req.name !== undefined ? req : { ...req, name: caller.name })),
    async restart() {
      await r.stop("SIGKILL");
      at = await r.start(at.port);
    },
  };
}
