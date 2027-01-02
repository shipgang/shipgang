import type { EngineInterface } from "claude-code";
import type { Here } from "./deliver";
import { homeOf } from "./membership";
import { RELAY_NAME, STATE_FILE } from "./relay-file";
import { joinRelay } from "./relay-join";
import { at, denied, failure, HELLO, joined, kick, post, v1, type Failure, type Joined, type Relay } from "./relay-net";
import { PIN, PORT, PROBE_MS, tailscale } from "./relay-where";

// The port is the lock: only one session can host, and the relay watches the shared Stop choice.

const CHOICE = "/.shipgang-machines/host";
const ROUNDS = 4;
// Give the relay’s one-second host-choice poll time to observe Stop.
const ENDS_MS = 300;
const ENDS = 10;
const PAUSE_MS = 4000;
const PAUSE_MAX_MS = 60_000;

export type Hosting =
  | { state: "off"; stopped: boolean; previous: boolean }
  | { state: "starting" }
  | { state: "on"; pin: string }
  | { state: "error"; say: string };
type Said = { ok: true; pin: string } | { ok: false; say: string };
/** nearUntil: when the last open invitation to a machine nearby ends, 0 when none is open. */
type Own = { base: string; pin: string; admin: string; machines: string[]; nearUntil: number };

const NO_HOME = "This session has no home folder to keep the relay's files in.";
const NO_NODE = "ShipGang starts the relay with Node.js, and this session finds no node to run.";
const TAKEN = "Another program has port " + PORT + " of this machine, so the relay cannot start. Stop that program, or stop hosting here.";
const FOREIGN = (where: string) => "Another program answers at " + where + ", with a key that is not this relay's. Nothing was sent to it. Stop that program, or stop hosting here.";

async function choice($: EngineInterface) {
  const home = await homeOf($);
  return home ? (await $.fs.read(home + CHOICE).catch(() => "")).trim() : "";
}

async function own($: EngineInterface): Promise<Own | undefined> {
  const home = await homeOf($);
  if (!home) return undefined;
  let state: { port?: unknown; pin?: unknown; admin?: unknown; machines?: Record<string, unknown>; near?: unknown };
  try { state = JSON.parse(await $.fs.read(home + STATE_FILE)); } catch { return undefined; }
  if (!Number.isInteger(state.port) || typeof state.pin !== "string" || !PIN.test(state.pin) || typeof state.admin !== "string") return undefined;
  const open = Array.isArray(state.near) ? state.near.filter(n => n?.state === "open" && typeof n.until === "number").map(n => n.until as number) : [];
  return { base: "https://127.0.0.1:" + state.port, pin: state.pin, admin: state.admin, machines: Object.keys(state.machines ?? {}), nearUntil: Math.max(0, ...open) };
}

// Only “down” proves the port has no listener; other failures cannot authorize a takeover.
async function ask($: EngineInterface, o: Own, path: string): Promise<{ pin?: string; hosted?: boolean } | Failure> {
  try {
    if (path === "/hello") return (await v1($, o, "", HELLO, PROBE_MS)).error ? "other" : {};
    const r = await post($, o, o.admin, path, {}, PROBE_MS);
    return r.status === 200 ? (r.body ?? {}) as { pin?: string; hosted?: boolean } : "other";
  } catch (error) { return failure(error); }
}

function start($: EngineInterface, relay: Relay) {
  const child = $.process.spawn({ argv: ["node", $.plugin.root + "/dist/relay.mjs", "--hosted", "--instance", relay.terminal] });
  let ready!: (up: boolean) => void, stopped = false;
  relay.child = {
    stop: () => {
      stopped = true;
      void (child as AsyncGenerator<unknown, unknown>).return(undefined).catch(() => undefined);
    },
    ready: new Promise(resolve => { ready = resolve; }),
  };
  void (async () => {
    let said = "", code: number | null = 1, up = false;
    try {
      for (;;) {
        const piece = await child.next();
        if (piece.done) {
          code = piece.value.code;
          break;
        }
        if (piece.value.stream === "stderr") said = piece.value.text;
        // The relay announces its listening addresses on stdout.
        else {
          up = true;
          ready(true);
        }
      }
    } catch { said = NO_NODE; }
    relay.child = undefined;
    // Exit 2 is the relay’s port-in-use signal.
    relay.hostSaid = stopped || code === 0 || code === null ? undefined : code === 2 ? TAKEN : said.trim().split("\n").at(-1) || "The relay stopped by itself.";
    const ms = up || !relay.hostSaid || code === 2 ? 0 : Math.min(PAUSE_MAX_MS, 2 * (relay.hostWait?.ms ?? PAUSE_MS / 2));
    relay.hostWait = ms ? { ms, until: await $.clock.now() + ms } : undefined;
    ready(false);
  })();
}

export async function tend($: EngineInterface, relay: Relay) {
  if (relay.child || await choice($) !== "on") return;
  if (relay.hostWait && await $.clock.now() < relay.hostWait.until) return;
  const o = await own($);
  if (o && await ask($, o, "/hello") !== "down") return;
  start($, relay);
}

export async function hosting($: EngineInterface, _here: Here, relay: Relay): Promise<Hosting> {
  const [mark, o, j] = await Promise.all([choice($), own($), joined($).catch(() => undefined)]);
  const member = !!o && j?.pin === o.pin;
  // After Stop hosting, a relay run by hand or as a service on this folder keeps this machine connected.
  const stopped = mark === "off" && member && typeof await ask($, o!, "/hello") !== "object";
  const off: Hosting = { state: "off", stopped, previous: !!o && o.machines.some(m => !(member && m === j?.machine)) };
  if (mark !== "on") return off;
  const got = o ? await ask($, o, "/admin/hosting") : "down";
  if (typeof got === "object") {
    relay.hostSaid = undefined;
    if (got.pin !== o!.pin) return { state: "error", say: FOREIGN(at(o!.base)) };
    return got.hosted ? { state: "on", pin: got.pin } : off;
  }
  if (got !== "down") return { state: "error", say: got === "other" ? FOREIGN(at(o!.base)) : denied(got, o!.base) };
  if (!relay.child) start($, relay);
  return relay.hostSaid ? { state: "error", say: relay.hostSaid } : { state: "starting" };
}

export async function relayHere($: EngineInterface, j: Joined) {
  const home = await homeOf($);
  if (!home) return false;
  const state = JSON.parse(await $.fs.read(home + STATE_FILE)) as { port?: unknown; machines?: Record<string, { hash?: string }> };
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(j.key)));
  const hash = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
  if (!Object.values(state.machines ?? {}).some(m => m.hash === hash) || !Number.isInteger(state.port)) return false;
  const r = await v1($, { base: "https://127.0.0.1:" + state.port, pin: j.pin }, "", HELLO, PROBE_MS).catch(() => undefined);
  return r?.name === RELAY_NAME && r.pin === j.pin;
}

export async function hostHere($: EngineInterface, here: Here, relay: Relay): Promise<Said> {
  const home = await homeOf($);
  if (!home) return { ok: false, say: NO_HOME };
  const before = await choice($);
  try { await $.fs.write(home + CHOICE, "on\n"); } catch { return { ok: false, say: "Not hosting: the choice could not be saved in ~/.shipgang-machines." }; }
  // Restore the choice if startup never worked; otherwise all sessions would keep retrying.
  let up = false;
  const no = async (say: string): Promise<Said> => {
    if (before !== "on" && !up) await $.fs.write(home + CHOICE, "off\n").catch(() => undefined);
    return { ok: false, say };
  };
  relay.hostSaid = undefined;
  let h = await hosting($, here, relay);
  for (let i = 0; i < ROUNDS && (h.state === "starting" || (h.state === "error" && h.say === TAKEN)); i++) {
    await relay.child?.ready;
    h = await hosting($, here, relay);
  }
  const o = await own($);
  if (h.state === "off" && o) return no("The relay at " + at(o.base) + " was started by hand or as a service, so ShipGang does not run it. Join it with the line its code command prints: npm exec --package=@shipgang/sdk -- shipgang-relay code.");
  if (h.state !== "on") return no(h.state === "error" ? h.say : "The relay did not answer after its start. Press Host here again.");
  up = true;
  const member = async () => {
    const j = await joined($).catch(() => undefined);
    return !!j && j.pin === o?.pin && await relayHere($, j).catch(() => false);
  };
  if (o && !await member()) {
    const mine = (await admin($, o, "/admin/here"))?.body.code;
    if (typeof mine !== "string") return no("The relay did not give this machine a code. Press Host here again.");
    const done = await joinRelay($, here, relay, at(o.base), mine, o.pin);
    // Another session of this machine may have joined it with the same code meanwhile.
    if (!done.ok && !await member()) return no(done.say);
  }
  kick(relay);
  return { ok: true, pin: h.pin };
}

/** What the card of the machine that hosts shows; the line itself only comes with an act, so no file holds its code. */
export type InviteInfo = {
  kind: "one" | "several"; state: "open" | "used" | "expired" | "ended"; until: number; ask: boolean;
  joined: { machine: string; at: number }[]; addresses: { address: string; route?: "lan" | "tailscale" }[];
};
const KINDS = ["one", "several"], STATES = ["open", "used", "expired", "ended"];

export function inviteOf(v: unknown): InviteInfo | undefined {
  const i = v as Partial<InviteInfo> | undefined;
  if (typeof i !== "object" || !i || !KINDS.includes(i.kind as string) || !STATES.includes(i.state as string) || typeof i.until !== "number"
    || typeof i.ask !== "boolean" || !Array.isArray(i.joined) || !Array.isArray(i.addresses)) return undefined;
  return {
    kind: i.kind!, state: i.state!, until: i.until, ask: i.ask,
    joined: i.joined.filter(x => typeof x?.machine === "string" && typeof x.at === "number").map(({ machine, at }) => ({ machine, at })),
    addresses: i.addresses.filter(x => typeof x?.address === "string").map(({ address, route }) => ({ address, ...(route === "lan" || route === "tailscale") && { route } })),
  };
}

/** tailnet: what Tailscale says of the address it came from, when it is a peer of this tailnet. code: the six digits its screen shows;
 * invite: it came with one while the person wants to be asked first. */
export type Asking = { id: string; machine: string; from: string; at: number; tailnet?: { name: string; owner?: string }; code?: string; invite?: true; near?: string };

async function admin($: EngineInterface, o: Own, path: string, body: object = {}) {
  const r = await post($, o, o.admin, path, body, PROBE_MS).catch(() => undefined);
  return r && { status: r.status, body: (r.body ?? {}) as Record<string, unknown> };
}
/** One of the relay owner's calls, to the relay this machine hosts; undefined when none answers. */
export async function hostAdmin($: EngineInterface, path: string, body: object = {}) {
  const o = await own($);
  return o ? admin($, o, path, body) : undefined;
}

/** Who asks to join the relay this machine hosts, and the invite its card shows; undefined when it hosts none. */
/** pin: the hosted relay's, to tell it from the one this machine joined. near: an invitation to a machine nearby is open. */
export async function askingHere($: EngineInterface): Promise<{ asking: Asking[]; invite?: InviteInfo; pin: string; near: boolean } | undefined> {
  const o = await own($);
  if (!o) return undefined;
  const r = await admin($, o, "/admin/asking");
  if (r?.status !== 200) return undefined;
  const asking = r.body.asking;
  const list = Array.isArray(asking) ? asking.filter((a): a is Asking => typeof a?.id === "string" && typeof a.machine === "string" && typeof a.from === "string" && typeof a.at === "number") : [];
  const peers = list.length ? await tailscale($).catch(() => undefined) : undefined;
  const invite = inviteOf(r.body.invite);
  return { asking: list.map(({ id, machine, from, at, code, invite: came, near }) => {
    const p = peers?.find(x => x.ip === from);
    return { id, machine, from, at, ...(p && { tailnet: { name: p.name, ...(p.owner && { owner: p.owner }) } }),
      ...(typeof code === "string" && /^\d{3} \d{3}$/.test(code) && { code }), ...(came === true && { invite: true as const }),
      ...(typeof near === "string" && /^[\da-f]{64}$/.test(near) && { near }) };
  }), ...(invite && { invite }), pin: o.pin, near: await $.clock.now() <= o.nearUntil };
}

export async function answerAsk($: EngineInterface, id: string, yes: boolean): Promise<{ ok: boolean; say: string }> {
  const o = await own($);
  if (!o) return { ok: false, say: "This machine hosts no relay now." };
  const r = await post($, o, o.admin, "/admin/answer", { id, yes }, PROBE_MS).catch(() => undefined);
  const machine = r?.status === 200 ? (r.body as { machine?: unknown })?.machine : undefined;
  if (typeof machine !== "string") return { ok: false, say: "That machine no longer asks to join." };
  return { ok: true, say: yes ? machine + " joined." : machine + " stays out." };
}

/** This machine leaves the relay j it hosts, and with no host there is no group: the others are taken out, and the relay waits a
 * minute for them to hear it. What became of them, or undefined when Claude Code does not host that relay here. */
export async function endGroup($: EngineInterface, here: Here, relay: Relay, j: Joined): Promise<string | undefined> {
  const [o, mark] = await Promise.all([own($), choice($)]);
  if (o?.pin !== j.pin) return undefined;
  // After Stop hosting it runs once more: the others keep their keys, and would be back with the next Invite here.
  const state = mark === "on" ? (await hosting($, here, relay)).state : undefined;
  if (state ? state === "off" : mark !== "off" || await ask($, o, "/hello") !== "down") return undefined;
  // Host here joins this machine to it again, so never once this machine is in another.
  const up = state === "on" || ((await joined($))?.pin === o.pin && (await hostHere($, here, relay)).ok);
  const r = up ? await admin($, o, "/admin/end", { me: j.machine }) : undefined;
  const out = r?.status === 200 && Array.isArray(r.body.machines) ? r.body.machines.length : undefined;
  return out === undefined ? "The other machines could not be told: each leaves by itself there."
    : "Hosting stopped" + (out ? ", and " + (out === 1 ? "the other machine is on its own again." : "the " + out + " other machines are on their own again.") : ".");
}
export async function hostNoMore($: EngineInterface) {
  const home = await homeOf($);
  if (home) await $.fs.write(home + CHOICE, "off\n").catch(() => undefined);
}

export async function stopHosting($: EngineInterface, _here: Here, _relay: Relay): Promise<{ ok: boolean; say: string }> {
  const home = await homeOf($);
  if (!home) return { ok: false, say: NO_HOME };
  try { await $.fs.write(home + CHOICE, "off\n"); } catch { return { ok: false, say: "Still hosting: the choice could not be saved in ~/.shipgang-machines." }; }
  const o = await own($);
  // Another process may reuse the port; only the pinned relay must exit.
  for (let i = 0; o && typeof await ask($, o, "/hello") === "object"; i++) {
    if (i === ENDS) return { ok: false, say: "Hosting is off, but the relay at " + at(o.base) + " has not ended yet. It ends by itself as soon as it runs on." };
    await $.clock.sleep(ENDS_MS);
  }
  return { ok: true, say: "Hosting stopped. The machines that joined keep their keys, and Host here brings the same relay back." };
}
