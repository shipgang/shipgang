// What a file says this machine hears nearby, read as untrusted as every live file is.
import { isRecord as record } from "../../sdk/src/protocol.ts";
import type { LiveNear, LiveNearby } from "./format.ts";

export const NEAR_MAX = 32;
const INVITED_MAX = 16;
const BLOCKED_MAX = 64;
const NOTE_MAX = 300;
const MAX_PORT = 65_535;
export const HASH = /^[\da-f]{64}$/;
export const PIN = /^[A-Za-z0-9+/]{43}=$/;
const ID_HEX = 16;
const ID = /^[\da-f]{16}$/;
const IP = /^[\da-f.:]{2,45}$/i;
const NAME = /^[a-z0-9-]{1,32}$/;
const INVITED = new Set(["open", "refused", "expired", "ended", "joined"]);

export const idOf = (hash: string) => hash.slice(0, ID_HEX);
const time = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const port = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= MAX_PORT;
const str = (v: unknown, re: RegExp): v is string => typeof v === "string" && re.test(v);
const code = (v: unknown): v is string => typeof v === "string" && /^\d{3} \d{3}$/.test(v);
const CHECK = new Set(["checking", "failed"]);
const card = (x: Record<string, unknown>) => code(x.code) ? { code: x.code } : CHECK.has(x.check as string) ? { check: x.check as "checking" | "failed" } : undefined;
const list = <T>(v: unknown, max: number, each: (x: Record<string, unknown>) => T | undefined) =>
  Array.isArray(v) ? v.slice(0, max).flatMap(x => { const y = record(x) ? each(x) : undefined; return y === undefined ? [] : [y]; }) : [];

function near(x: Record<string, unknown>): LiveNear | undefined {
  if (!str(x.id, ID) || !str(x.key, HASH) || !str(x.name, NAME) || !str(x.address, IP) || !time(x.at)) return;
  const h = record(x.host) && port(x.host.port) && str(x.host.pin, PIN) ? { port: x.host.port, pin: x.host.pin, ...x.host.alone === true && { alone: true as const } } : undefined;
  return { id: x.id, key: x.key, name: x.name, address: x.address, at: x.at, ...h && { host: h } };
}

export function nearbyOf(v: unknown): LiveNearby | undefined {
  if (!record(v) || !time(v.at)) return;
  const note = typeof v.note === "string" ? v.note.replace(/\p{Cc}+/gu, " ").trim().slice(0, NOTE_MAX) : "";
  const m = record(v.member) && str(v.member.pin, PIN) ? { pin: v.member.pin, ...str(v.member.host, NAME) && { host: v.member.host } } : undefined;
  return {
    at: v.at, ...note && { note },
    machines: list(v.machines, NEAR_MAX, near),
    invites: list(v.invites, NEAR_MAX, x => str(x.id, ID) && str(x.key, HASH) && str(x.name, NAME) && str(x.address, IP) && port(x.port) && str(x.pin, PIN) && card(x) && time(x.at)
      ? { id: x.id, key: x.key, name: x.name, address: x.address, port: x.port, pin: x.pin, ...card(x)!, at: x.at } : undefined),
    invited: list(v.invited, INVITED_MAX, x => str(x.id, ID) && str(x.key, HASH) && str(x.machine, NAME) && INVITED.has(x.state as string) && time(x.until)
      ? { id: x.id, key: x.key, machine: x.machine, state: x.state as LiveNearby["invited"][number]["state"], until: x.until, ...card(x),
        ...str(x.as, /^[a-z0-9-]{1,40}$/) && { as: x.as } } : undefined),
    ...m && { member: m },
    ...Array.isArray(v.blocked) && { blocked: list(v.blocked, BLOCKED_MAX, x => str(x.id, ID) && str(x.key, HASH) && str(x.machine, NAME) ? { id: x.id, key: x.key, machine: x.machine } : undefined) },
  };
}
