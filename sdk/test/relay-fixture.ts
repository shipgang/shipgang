// One relay process per test file, and the homes, gangs and lines its specs use.
import { after, before, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openGang, type Gang } from "../src/gang.ts";
import { parseInvite } from "../src/invite.ts";

export const main = fileURLToPath(new URL("../../src/relay/main.ts", import.meta.url));
export const dir = mkdtempSync("/tmp/sg-relay-");
export const state = join(dir, "relay.json");
export const gangs: Gang[] = [];
// node: arguments for node itself, as an --import that moves the relay's clock.
export const startRelay = (stateFile: string, node: string[] = []) =>
  spawn(process.execPath, [...node, main, "--listen", "127.0.0.1", "--port", "0", "--state", stateFile], { stdio: ["ignore", "pipe", "inherit"] });
export const relay = startRelay(state);
// A second relay keeps its key and certificate in a folder of its own.
export const otherState = join(mkdtempSync(join(dir, "other-")), "relay.json");
export const other = { proc: startRelay(otherState), line: "" };
export let line = "";

// The relay prints an invite; these specs join with the one-address line it still takes.
const INVITE = /\/shipgang join (sg1\.\S+)\n/;
function oneAddress(printed: string) {
  const i = parseInvite(INVITE.exec(printed)?.[1] ?? "");
  return i.addresses[0] + ":" + i.port + " " + i.code + " " + i.pin;
}

// The join line of the invite it prints, and the join file of its key command beside its state.
export async function ready(proc: typeof relay, stateFile: string) {
  const found = await new Promise<string>((resolve, reject) => {
    let out = "";
    proc.stdout.on("data", chunk => {
      out += String(chunk);
      if (INVITE.test(out)) resolve(oneAddress(out));
    });
    proc.once("exit", code => reject(new Error("the relay stopped with " + code)));
  });
  execFileSync(process.execPath, [main, "key", "--state", stateFile], { stdio: "ignore" });
  return found;
}

before(async () => {
  [line, other.line] = await Promise.all([ready(relay, state), ready(other.proc, otherState)]);
});
after(async () => {
  await Promise.all(gangs.map(g => g.close()));
  relay.kill();
  other.proc.kill();
  rmSync(dir, { recursive: true, force: true });
});

// A new one-use join line, as the relay's code command gives it.
export function freshLine(stateFile = state) {
  const out = execFileSync(process.execPath, [main, "code", "--state", stateFile], { encoding: "utf8" });
  assert.match(out, INVITE, "the code command prints an invite");
  return oneAddress(out);
}

// A machine of its own: a home with the join file copied in, as a person would.
export function machine(withFile = true) {
  const home = mkdtempSync(join(dir, "m-"));
  if (withFile) joinFile(home, join(dir, "join"));
  return home;
}

export function joinFile(home: string, from: string) {
  mkdirSync(join(home, ".shipgang-machines"), { mode: 0o700, recursive: true });
  copyFileSync(from, join(home, ".shipgang-machines", "join"));
}

// Another machine is reached only by name@machine.
export async function fullName(g: Gang, name: string) {
  const found = (await g.list()).find(c => c.name.startsWith(name + "@"));
  assert.ok(found, "the relay lists " + name + " as name@machine");
  return found.name;
}

// What the SDK prints to stderr during one test.
export function stderrLines(t: TestContext) {
  const lines: string[] = [];
  const original = console.error;
  console.error = (...parts: unknown[]) => void lines.push(parts.map(String).join(" "));
  t.after(() => {
    console.error = original;
  });
  return lines;
}

export async function until(check: () => boolean, ms = 15_000) {
  const end = Date.now() + ms;
  while (!check()) {
    assert.ok(Date.now() < end, "timed out");
    // oxlint-disable-next-line no-await-in-loop -- polling the SDK's output is the point
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

export async function freePort() {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise(resolve => server.close(resolve));
  return typeof address === "object" && address ? address.port : 0;
}

export async function gang(name: string, home: string, joinLine?: string) {
  const g = await openGang({ name, ...joinLine !== undefined && { join: joinLine } }, home);
  gangs.push(g);
  return g;
}
