import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { isRecord, type Contact } from "../src/protocol.ts";
import { createHost, type Caller, type Clock, type Host, type HostOptions, type Saved, type Store } from "../src/host.ts";
import { serve, type ServeOptions } from "../src/local-server.ts";
import type { Body } from "../src/routes.ts";const settle = () => new Promise(resolve => setImmediate(resolve));

export function fakeClock(start = 1_800_000_000_000) {
  let now = start;
  const timers = new Set<{ at: number; fire: () => void }>();
  const clock: Clock = {
    now: () => now,
    timer(ms, fire) {
      const timer = { at: now + ms, fire };
      timers.add(timer);
      return () => timers.delete(timer);
    },
  };
  return {
    clock,
    // Runs every timer that comes due, in order, as the time goes by.
    async advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = [...timers].filter(t => t.at <= until).toSorted((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.delete(due);
        now = Math.max(now, due.at);
        due.fire();
        await settle();
      }
      now = until;
      await settle();
    },
    // A machine that sleeps: the wall clock jumps and no timer runs meanwhile.
    sleep(ms: number) {
      now += ms;
    },
  };
}

export function memoryStore(): Store {
  let saved: Saved | undefined;
  return {
    async load() {
      return saved && structuredClone(saved);
    },
    async save(change) {
      const records = new Map((saved?.records ?? []).map(r => [r.id, r]));
      for (const r of change.put) records.set(r.id, structuredClone(r));
      for (const id of change.drop) records.delete(id);
      saved = { epoch: change.epoch ?? saved?.epoch ?? "", records: [...records.values()] };
    },
  };
}

export const app: Caller = { from: "app", name: "Build bot" };
export const lead: Caller = { from: "lead", name: "lead" };
export const other: Caller = { from: "other", name: "someone else" };

type Reply = Record<string, unknown> & { error?: { reason: string } };

export const ask = (to: string, ids: { id: string; receipt: string }, more: Record<string, unknown> = {}) =>
  ({ ...ids, to, kind: "question", text: "Ready to deploy?", ...more });

export async function setup(options: Partial<HostOptions> = {}) {
  const fake = fakeClock();
  const host = await createHost({ name: "test host", access: "open", clock: fake.clock, ...options });
  const call = async (caller: Caller, op: string, fields: Record<string, unknown> = {}) =>
    (await host.handle(caller, { v: 1, op, ...fields })) as Reply;
  let n = 0;
  const ids = () => ({ id: crypto.randomUUID(), receipt: "r".repeat(20) + String(++n).padStart(4, "0") });
  return { host, fake, call, ids };
}

export async function contacts(host: Host, caller: Caller) {
  const result = await host.handle(caller, { v: 1, op: "list" });
  return (result as { contacts: Contact[] }).contacts;
}

// Puts a receiver on the list and returns its own address, and its group's when it has one.
export async function join(host: Host, caller: Caller, instance: string, fields: Record<string, unknown> = {}) {
  await collect(host, caller, instance, fields);
  const listed = await contacts(host, caller);
  const one = listed.find(c => c.scope === "one" && c.name === instance);
  const group = listed.find(c => c.scope === "group" && c.name === fields.group);
  if (!one) throw new Error("not listed: " + instance);
  return { one: one.address, group: group?.address ?? "" };
}

// Runs a host as a Collector's call, as the SDK does.
export const viaHost = (host: Host, caller: Caller) => async (body: Body, signal?: AbortSignal) => {
  const result = await host.handle(caller, { v: 1, ...body }, signal);
  return isRecord(result) ? result : {};
};

export const collect = (host: Host, caller: Caller, instance: string, fields: Record<string, unknown> = {}) =>
  host.handle(caller, { v: 1, op: "receive", name: instance, instance, abilities: [], holdMs: 0, ...fields }) as Promise<{
    messages: { offer: string; kind: string; text: string; replyTo?: string; [k: string]: unknown }[];
    ended: string[];
    groupAddress?: string;
  }>;

// Under /tmp: Darwin's socket paths are short, and tmpdir() can already take most of the space.
const homes: string[] = [];
export async function freshHome() {
  const home = await mkdtemp("/tmp/sg-");
  homes.push(home);
  return home;
}
export async function removeHomes() {
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
}

export async function serving(host: Host, home: string, options: Omit<ServeOptions, "host" | "home"> = {}) {
  const server = await serve({ host, home, ...options });
  return { server, stop: async () => { host.stop(); await server.close(); } };
}

// One request line over a socket, and its one reply line.
export async function line(path: string, body: string) {
  const socket = connect(path);
  socket.setTimeout(5000, () => socket.destroy(new Error("socket did not close")));
  socket.setEncoding("utf8");
  socket.write(body + "\n");
  let reply = "";
  for await (const chunk of socket) reply += chunk;
  assert.match(reply, /^[^\n]+\n$/);
  assert.ok(Buffer.byteLength(reply) <= 65_536);
  return JSON.parse(reply) as object;
}
