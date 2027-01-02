import { randomUUID } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { handlerFor } from "../adapters.ts";
import { SHIPGANG_HOME } from "../config.ts";
import { ANSWERS_MAX, SESSIONS_MAX, STEPS_MAX, TALK_MAX, TALK_MS, TEXT_MAX, WAS_MAX, type LiveAgent, type LiveAnswer, type LiveApp, type LiveAsk, type LiveContact, type LiveHeard, type LiveMachines, type LiveNearby, type LivePair, type LiveSession, type LiveTalk, type LiveTarget, type LiveWork } from "../live/format.ts";
import { alive } from "../platform/processes.ts";
import { APPS_MAX, boardNames, CONTACTS_MAX, current, PAIR_CODE, readLive } from "../live/reader.ts";
import { HASH, PIN } from "../live/nearby.ts";
import { takeRequest } from "../live/requests.ts";
import { LiveWriter, sweep, takeEnded, type LiveState } from "../live/writer.ts";
import { liveInstance } from "../../plugin/shared/live-instance.ts";
import type { Session } from "../session.ts";
import { redact, singleLine } from "../transcript.ts";
import { permissionReview } from "../turns/permission.ts";
import type { Fleet } from "./fleet.ts";
import { Nearby } from "./nearby.ts";
import { text } from "./results.ts";

const LIVE_FOLDER = join(SHIPGANG_HOME, "v1", "live");
const AGENT_ID = /^a[0-9a-f]{16}$/;
const REF = / \[[0-9a-f]{6}\]$/i;
const NAMES_MS = 2000;
const ID_MAX = 200;
const PATH_MAX = 4096;
// SendMessage's own limit for a recipient.
const TO_MAX = 300;
const SUMMARY_MAX = 4000;
const STATES: Record<ReturnType<Session["status"]>, LiveAgent["state"]> = {
  running: "working", needs_input: "waiting", lost: "failed", failed: "failed", done: "idle", closed: "idle",
};

const clip = (s: string) => {
  const line = singleLine(redact(s)).trim();
  return line.length > TEXT_MAX ? line.slice(0, TEXT_MAX - 1) + "…" : line;
};
const uds = (path?: string) => path ? (path.startsWith("uds:") ? path : "uds:" + path) : undefined;

const sessionSchema = z.strictObject({
  id: z.string().min(1).max(ID_MAX), name: z.string().max(ID_MAX).optional(), cwd: z.string().min(1).max(PATH_MAX), address: z.string().max(PATH_MAX).optional(),
});
const talkSchema = z.strictObject({
  id: z.uuid(), at: z.number().int().nonnegative(), by: z.string().min(1).max(ID_MAX).optional(), to: z.string().min(1).max(TO_MAX).optional(), from: z.string().min(1).max(ID_MAX).optional(),
  contact: z.literal(true).optional(), name: z.string().max(ID_MAX).optional(), text: z.string().max(SUMMARY_MAX).optional(), delivered: z.boolean().optional(), unsent: z.literal(true).optional(),
});
const NAME_MAX = 80;
const LIST_MAX = 50;
const name = z.string().min(1).max(NAME_MAX);
const short = z.string().regex(/^\d{3} \d{3}$/);
const left = z.number().int().nonnegative();
export const machinesSchema = z.strictObject({
  at: z.number().int().positive(),
  name: name.optional(),
  note: z.strictObject({ what: z.enum(["removed", "refused", "ended"]), relay: z.string().min(1).max(ID_MAX), host: name.optional() }).optional(),
  shares: z.strictObject({ rows: z.array(z.strictObject({ id: z.string().min(1).max(ID_MAX), name: z.string().min(1).max(ID_MAX), on: z.boolean(), as: name.optional() })).max(SESSIONS_MAX), fresh: z.boolean(),
    more: z.strictObject({ on: left, off: left }).optional() }).optional(),
  here: z.strictObject({ name, relay: z.string().min(1).max(ID_MAX), state: z.enum(["connected", "down", "removed", "asking"]), code: short.optional() }).optional(),
  list: z.array(z.strictObject({ name, online: z.boolean(), sessions: z.array(name).max(SESSIONS_MAX), more: left.optional(), route: z.enum(["lan", "tailscale"]).optional() })).max(LIST_MAX),
  found: z.array(z.strictObject({ name, address: z.string().min(1).max(ID_MAX), owner: z.string().min(1).max(ID_MAX).optional(), mine: z.literal(true).optional(), pin: z.string().regex(PIN).optional() })).max(LIST_MAX),
  asking: z.array(z.strictObject({
    id: z.uuid(), machine: name, from: z.string().min(1).max(ID_MAX), at: z.number().int().positive(),
    tailnet: z.strictObject({ name: z.string().min(1).max(ID_MAX), owner: z.string().min(1).max(ID_MAX).optional() }).optional(),
    code: short.optional(), invite: z.literal(true).optional(), near: z.string().regex(HASH).optional(),
  })).max(LIST_MAX),
  hosts: z.literal(true).optional(),
  invite: z.strictObject({
    kind: z.enum(["one", "several"]), state: z.enum(["open", "used", "expired", "ended"]), until: z.number().int().positive(), ask: z.boolean(),
    joined: z.array(z.strictObject({ machine: name, at: z.number().int().positive() })).max(LIST_MAX),
    addresses: z.array(z.strictObject({ address: z.string().min(1).max(ID_MAX), route: z.enum(["lan", "tailscale"]).optional() })).max(LIST_MAX),
  }).optional(),
});
const answerSchema = z.strictObject({ id: z.uuid(), state: z.enum(["queued", "done", "refused"]), say: z.string().max(SUMMARY_MAX).optional(), line: z.string().max(SUMMARY_MAX).optional() });
const pairSchema = z.strictObject({
  cli: z.string().min(1).max(ID_MAX), conversation: z.uuid(), name: z.string().max(ID_MAX),
  state: z.enum(["waiting", "joined", "refused", "timed-out", "ended"]), since: z.number().int().positive(),
});
const PAIRS_MAX = 8;
const stamp = z.number().int().positive();
const appSchema = z.strictObject({
  name: z.string().min(1).max(ID_MAX), alias: z.string().min(1).max(ID_MAX), state: z.enum(["paired", "open", "asking"]),
  connected: z.literal(true).optional(), asked: stamp.optional(), id: z.uuid().optional(), code: z.string().regex(PAIR_CODE).optional(),
});
const contactSchema = z.strictObject({ id: z.string().min(1).max(ID_MAX), name: z.string().min(1).max(ID_MAX), at: stamp, asks: stamp.optional() });
const saidSchema = z.strictObject({ text: z.string().max(SUMMARY_MAX), at: stamp });
// Not strict: hooks loaded before an update also send how many calls there were.
const workSchema = z.object({
  asked: saidSchema.optional(), answer: saidSchema.optional(),
  tools: z.array(z.strictObject({ text: z.string().max(SUMMARY_MAX + ID_MAX), on: z.literal(true).optional() })).max(STEPS_MAX),
});
type Whole<T> = T extends readonly (infer U)[] ? Whole<U>[] : T extends object ? { [K in keyof T]-?: Whole<T[K]> } : T;
/** T, or never once a field is on one side only: the schemas are strict, so a field one misses would silence the whole report. */
type Both<T, S extends z.ZodType> = [Whole<T>, Whole<z.infer<S>>] extends [Whole<z.infer<S>>, Whole<T>] ? T : never;
type Report = {
  activity?: LiveSession["activity"]; waitingFor?: string; session?: z.infer<typeof sessionSchema>; talk?: z.infer<typeof talkSchema>[]; machines?: Both<LiveMachines, typeof machinesSchema> | null;
  answers?: Both<Omit<LiveAnswer, "at">, typeof answerSchema>[]; takes?: boolean; pairs?: Both<LivePair, typeof pairSchema>[];
  apps?: Both<LiveApp, typeof appSchema>[]; contacts?: Both<LiveContact, typeof contactSchema>[]; work?: Both<LiveWork, typeof workSchema>;
};
type Known = { mtime: number; session: string; name: string; address?: string; pid: number; started: number };

export class Live {
  readonly writer: LiveWriter;
  readonly folder: string;
  private session: LiveSession;
  private talk: (LiveTalk | LiveHeard)[] = [];
  private machines?: LiveMachines;
  private answers: LiveAnswer[] = [];
  private pairs: LivePair[] = [];
  private apps: LiveApp[] = [];
  private contacts: LiveContact[] = [];
  private work?: LiveWork;
  /** From before this conversation was resumed: its contacts and the addresses it had. */
  private earlier: LiveContact[] = [];
  private was: string[] = [];
  /** A killed server's file becomes an ended one only in the sweep. */
  swept: Promise<unknown> = Promise.resolve();
  private nearby?: LiveNearby;
  private takes = false;
  private readonly fleet: Fleet;
  private readonly states = new Map<string, { state: LiveAgent["state"]; since: number }>();
  private readonly asked = new Map<string, number>();
  private readonly known = new Map<string, Known>();
  private knownAt = 0;
  private names = new Map<string, string>();

  constructor(fleet: Fleet, folder = LIVE_FOLDER) {
    this.fleet = fleet;
    this.folder = folder;
    this.session = { id: "", name: "", cwd: process.cwd(), ...(process.env.CLAUDE_CODE_MESSAGING_SOCKET && { address: uds(process.env.CLAUDE_CODE_MESSAGING_SOCKET) }) };
    const socket = process.env.CLAUDE_CODE_MESSAGING_SOCKET;
    this.writer = new LiveWriter(folder, () => this.state(), socket ? liveInstance(socket) : undefined);
  }

  // Without the session's id a viewer cannot place the file.
  changed() { if (this.session.id) this.writer.changed(); }

  report({ session, activity, waitingFor, talk, machines, answers, takes, pairs, apps, contacts, work }: Report) {
    const before = this.session.id;
    // null: the session is no longer the one a board chose.
    if (machines !== undefined) this.machines = machines ?? undefined;
    for (const a of answers ?? []) this.answer(a);
    if (takes !== undefined) this.takes = takes;
    if (pairs) this.pairs = pairs.slice(0, PAIRS_MAX).map(p => ({ ...p, name: clip(p.name) || p.cli }));
    if (apps) this.apps = apps.slice(0, APPS_MAX).flatMap(a => clip(a.name) && clip(a.alias) ? [{ ...a, name: clip(a.name), alias: clip(a.alias) }] : []);
    if (contacts) this.contacts = contacts.slice(-CONTACTS_MAX).flatMap(c => clip(c.name) ? [{ ...c, name: clip(c.name) }] : []);
    if (session) this.session = { id: session.id, ...(activity && { activity: { ...activity, ...(waitingFor && { waitingFor }) } }), name: (session.name && clip(session.name)) || this.session.name || basename(session.cwd) || session.cwd, cwd: session.cwd, ...((uds(session.address) ?? this.session.address) && { address: uds(session.address) ?? this.session.address }) };
    if (session && session.id !== before) { this.work = undefined; void this.comeBack(session.id); }
    if (work) {
      const said = (s: LiveWork["asked"]) => s && clip(s.text) ? { text: clip(s.text), at: s.at } : undefined;
      const [asked, answer] = [said(work.asked), said(work.answer)];
      this.work = { ...(asked && { asked }), ...(answer && { answer }), tools: work.tools.map(t => ({ ...t, text: clip(t.text) })) };
    }
    const seen = new Set(this.talk.map(t => t.id));
    for (const t of talk ?? []) {
      if (seen.has(t.id)) continue;
      const words = t.text && clip(t.text);
      const said = { id: t.id, at: t.at, ...(words && { text: words }) };
      const called = t.name && clip(t.name);
      if (t.from) this.add({ ...said, kind: "heard", from: { kind: "contact", id: t.from, ...(called && { name: called }) } });
      else if (t.to) this.add({ ...said, kind: "message", ...(t.by && { by: t.by }), to: t.contact ? { kind: "contact", id: t.to, ...(called && { name: called }) } : this.target(t.to),
        ...(t.delivered !== undefined && { delivered: t.delivered }), ...(t.unsent && { unsent: t.unsent }) });
    }
    this.changed();
  }

  private async comeBack(conversation: string) {
    this.was = [];
    await this.swept;
    if (this.session.id !== conversation) return;
    for (const f of takeEnded(this.folder, conversation)) {
      const have = new Set(this.talk.map(t => t.id));
      this.talk = [...f.talk.filter(t => !have.has(t.id)).map(t => ({ ...t, conversation })), ...this.talk].sort((a, b) => a.at - b.at).slice(-TALK_MAX);
      // Its question ended with the session that was asked.
      this.earlier.push(...(f.contacts ?? []).map(({ id, name, at }) => ({ id, name, at })));
      this.was.push(...f.session.was ?? [], ...f.session.address ? [f.session.address] : []);
    }
    this.changed();
  }

  /** From this process's own announcer; undefined once another process finds machines, or none does. */
  setNearby(n: LiveNearby | undefined) {
    if (JSON.stringify(n) === JSON.stringify(this.nearby)) return;
    this.nearby = n;
    this.changed();
  }

  answer(a: Omit<LiveAnswer, "at">) {
    this.answers = [...this.answers.filter(x => x.id !== a.id), { id: a.id, at: Date.now(), state: a.state, ...(a.say && { say: clip(a.say) }), ...(a.line && { line: a.line }) }].slice(-ANSWERS_MAX);
    this.changed();
  }

  /** The request in this session's slot, if any; a refusal is answered here, the rest by the hook once done. */
  async take() {
    const taken = takeRequest(this.folder, this.writer.instance);
    if (!taken) return {};
    if ("refused" in taken) {
      if (taken.id) this.answer({ id: taken.id, state: "refused", say: taken.refused });
      return { refused: taken.refused };
    }
    const r = taken.request;
    if (this.answers.some(a => a.id === r.id)) return { refused: "already taken" };
    if (r.act !== "introduce") return { request: r };
    const peer = r.with === this.writer.instance ? undefined : await this.peer(r.with);
    if (!peer?.address) {
      this.answer({ id: r.id, state: "refused", say: "that session is not running" });
      return { refused: "that session is not running" };
    }
    return { request: r, peer };
  }

  private async peer(instance: string) {
    this.refresh();
    const known = this.known.get(instance + ".json");
    if (!known || !(await current([known])).length) return;
    return { name: this.names.get(known.session) || known.name, address: known.address };
  }

  handoff(s: Session, label?: string) {
    const meta = this.fleet.live(s);
    if (!meta) return;
    const words = label && clip(label);
    this.add({ id: randomUUID(), at: Date.now(), kind: "handoff", to: { kind: "agent", instance: meta.instance }, ...(words && { text: words }), delivered: true });
    this.changed();
  }

  private add(t: LiveTalk | LiveHeard) {
    this.talk.push({ ...t, conversation: this.session.id });
    if (this.talk.length > TALK_MAX) this.talk.splice(0, this.talk.length - TALK_MAX);
  }

  private target(to: string): LiveTarget {
    if (to.startsWith("uds:")) return { kind: "address", address: to };
    if (AGENT_ID.test(to)) return { kind: "subagent", id: to };
    if (to === "main" && this.session.address) return { kind: "address", address: this.session.address };
    const name = to.replace(REF, "");
    const address = this.addressOf(name);
    return address ? { kind: "address", address } : { kind: "name", name };
  }

  // The name as it stands now, while the sender still knows whom it meant; only a single live holder counts.
  private addressOf(name: string) {
    if (Date.now() - this.knownAt > NAMES_MS) this.refresh();
    const holders = [...this.known.values()].filter(k => (this.names.get(k.session) || k.name) === name && alive(k.pid));
    return holders.length === 1 ? holders[0]!.address : undefined;
  }

  private refresh() {
    this.knownAt = Date.now();
    this.names = boardNames(join(dirname(this.folder), "board.open"));
    let names: string[];
    try { names = readdirSync(this.folder).filter(n => n.endsWith(".json") && n !== this.writer.instance + ".json"); } catch { return; }
    for (const key of this.known.keys()) if (!names.includes(key)) this.known.delete(key);
    for (const n of names) {
      const path = join(this.folder, n);
      const mtime = lstatSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;
      if (this.known.get(n)?.mtime === mtime) continue;
      const file = readLive(path);
      if (file) this.known.set(n, { mtime, session: file.session.id, name: file.session.name, pid: file.pid, started: file.started, ...(file.session.address && { address: file.session.address }) });
      else this.known.delete(n);
    }
  }

  // Reads Fleet directly: overview(), snapshot() and describe() would change what the pane shows.
  private agents(): LiveAgent[] {
    const now = Date.now();
    const agents: LiveAgent[] = [];
    const instances = new Set<string>(), asks = new Set<string>();
    for (const s of this.fleet.sessions.values()) {
      const meta = this.fleet.live(s);
      if (!meta) continue;
      instances.add(meta.instance);
      const state = STATES[s.status()];
      const before = this.states.get(meta.instance);
      if (before?.state !== state) this.states.set(meta.instance, { state, since: now });
      const label = meta.alias ?? s.turn?.label;
      const ask = this.ask(s, now);
      if (ask) asks.add(s.pending!.id);
      agents.push({ instance: meta.instance, agent: s.agent, ...(label && { label: clip(label) }), state, since: this.states.get(meta.instance)!.since, ...(ask && { ask }) });
    }
    for (const key of this.states.keys()) if (!instances.has(key)) this.states.delete(key);
    for (const key of this.asked.keys()) if (!asks.has(key)) this.asked.delete(key);
    return agents;
  }

  private ask(s: Session, now: number): LiveAsk | undefined {
    const p = s.pending as (NonNullable<Session["pending"]> & { origin?: string }) | null;
    if (!p) return;
    const handler = handlerFor(p.method);
    const kind = handler.direct;
    if (!kind) return;
    if (!this.asked.has(p.id)) this.asked.set(p.id, now);
    const words = kind === "permission" ? permissionReview(p.params).title : handler.describe(p.params);
    return { kind, since: this.asked.get(p.id)!, by: p.origin === "claude" ? "claude" : "person", text: clip(words) };
  }

  state(): LiveState {
    const now = Date.now();
    const contacts = [...this.earlier.filter(c => now - c.at < TALK_MS && !this.contacts.some(x => x.id === c.id)), ...this.contacts].slice(-CONTACTS_MAX);
    const was = [...new Set(this.was)].filter(a => a !== this.session.address).slice(-WAS_MAX);
    const extra = { ...(this.machines && { machines: this.machines }), ...(this.takes && { takes: true as const }), ...(this.answers.length && { answers: this.answers }), ...(this.pairs.length && { pairs: this.pairs }),
      ...(this.apps.length && { apps: this.apps }), ...(contacts.length && { contacts }), ...(this.nearby && { nearby: this.nearby }), ...(this.work && { work: this.work }) };
    return { session: { ...this.session, ...(was.length && { was }) }, talk: this.talk, agents: this.agents(), ...extra };
  }
}

// A part the schema does not take is dropped alone, as the reader does: the report's other parts must still reach the board.
// Without ctx zod only asks for the default it lists the tool with.
const part = <T extends z.ZodType>(name: string, schema: T) => schema.optional().catch((ctx?: { error?: z.core.$ZodError | { issues: unknown } }) => {
  if (ctx?.error) console.error("live_report: " + name + " refused: " + JSON.stringify(ctx.error.issues).slice(0, TEXT_MAX));
  return undefined as never;
});

export function startLive(server: McpServer, fleet: Fleet, folder = LIVE_FOLDER) {
  const live = new Live(fleet, folder);
  // The one that holds the port finds machines for all, and another takes over when it ends. Without a session it could tell no board,
  // so a server whose Claude Code is too old for the hooks never starts.
  const nearby = new Nearby({ home: dirname(folder), relayState: join(homedir(), ".shipgang-machines", "relay.json"), publish: n => live.setNearby(n) });
  let finding = false;
  fleet.onChange = () => live.changed();
  server.registerTool("live_report", {
    description: "Internal: what this Claude Code session sent, for viewers outside it. Never call it.",
    inputSchema: {
      activity: part("activity", z.strictObject({ status: z.enum(["busy", "waiting", "idle"]), at: stamp })),
      // Beside activity, not in it: a server from before takes only its two fields, and would drop it whole.
      waitingFor: part("waitingFor", z.string().max(ID_MAX)),
      session: sessionSchema.optional(), talk: part("talk", z.array(talkSchema).max(TALK_MAX)), machines: part("machines", machinesSchema.nullable()),
      answers: part("answers", z.array(answerSchema).max(ANSWERS_MAX)), takes: z.boolean().optional(), pairs: part("pairs", z.array(pairSchema).max(PAIRS_MAX)),
      apps: part("apps", z.array(appSchema).max(APPS_MAX)), contacts: part("contacts", z.array(contactSchema).max(CONTACTS_MAX)), work: part("work", workSchema),
    },
  }, async input => {
    live.report(input);
    if (input.session && !finding) { finding = true; void nearby.start(); }
    return text("ok");
  });
  server.registerTool("live_take", {
    description: "Internal: takes a viewer's request for this session. Never call it.",
    inputSchema: {},
  }, async () => text(JSON.stringify(await live.take())));
  process.on("exit", () => { nearby.stop(); live.writer.close(); });
  live.swept = sweep(folder, live.writer.instance);
  return live;
}
