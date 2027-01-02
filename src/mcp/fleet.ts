import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { access, Defaults } from "./defaults.ts";
import type { LaunchAccess, Manager } from "../../plugin/types/index.d.ts";
import { resolveSandbox, specialistProfile, type AgentSpec } from "../config.ts";
import { reportDigest, SpecialistReport } from "../report-acp.ts";
import { Session, SessionIdentityError } from "../session.ts";
import { errText } from "../acp/link.ts";
import { Refusal } from "../acp/startup.ts";
import { display, redact, type Origin } from "../transcript.ts";

const MIN_SESSION_KEY = 6;
const HISTORY_LIMIT = 20;
const CLOSED_LIMIT = 4096;
const MAX_CLOSED_ID = 1024;
const RESERVE_MS = 900_000;
const PREFIX = "shipgang:";
const UNKNOWN_SESSION = "unknown session; agent_list shows the live ones";

type RecordState = {
  instance: string; owner: Origin; alias?: string; version: number; created: number;
  reservation?: { from: string; handle: string; revision: string; expires: number };
  delivered?: { from: string; handle: string; promptId: string };
};

export class WorkspaceIssue extends Refusal {}

export function validateProject(cwd: string) {
  if (!cwd.startsWith("/")) throw new WorkspaceIssue("cwd must be an absolute path");
  const work = statSync(cwd, { throwIfNoEntry: false, bigint: true });
  if (!work?.isDirectory()) throw new WorkspaceIssue("cwd is not an existing directory");
  for (let path = realpathSync(homedir()); ; path = dirname(path)) {
    const broad = statSync(path, { bigint: true });
    if (work.dev === broad.dev && work.ino === broad.ino) throw new WorkspaceIssue("Choose a project directory, not root, home or a parent of home");
    if (path === dirname(path)) break;
  }
}

function revision(s: Session, meta: RecordState) {
  return [meta.instance, meta.version, s.epoch, s.configEpoch, s.status(), s.turn?.promptId, s.pending?.id, s.turn?.undrained].join(":");
}

type Launch = LaunchAccess & { agent: string; cwd: string; specialist?: true; report?: string };

export class Fleet {
  readonly defaults = new Defaults();
  readonly sessions = new Map<string, Session>();
  readonly history: Manager["history"] = [];
  readonly agents: Record<string, AgentSpec>;
  private readonly dedicated = new Map<string, Session>();
  private readonly starting = new Set<Session>();
  private readonly metadata = new WeakMap<Session, RecordState>();
  private closedIds: { id: string; key: string; shortId: string }[] | undefined = [];
  private stopping = false;
  onChange?: () => void;

  readonly configIssues: string[];
  constructor(agents: Record<string, AgentSpec>, configIssues: string[] = []) { this.agents = agents; this.configIssues = configIssues; }

  private prepare({ agent, cwd, sandbox, permission, specialist }: Launch) {
    try {
      const spec = Object.hasOwn(this.agents, agent) && this.agents[agent];
      if (!spec) throw new Error('unknown agent "' + agent + '"; configured: ' + (Object.keys(this.agents).join(", ") || "none") + this.configIssues.map(i => "\n" + i).join(""));
      validateProject(cwd);
      if (this.stopping) throw new Error("ShipGang shutting down");
      if (specialist && (sandbox !== undefined || permission !== undefined)) throw new Error("Specialist access cannot be overridden");
      const profile = specialist ? specialistProfile(agent, spec) : access(agent, spec, this.defaults.snapshot, { permission, sandbox }).spec;
      return new Session(agent, profile, cwd, resolveSandbox(agent, profile, sandbox));
    } catch (e) {
      throw e instanceof Refusal ? e : new Refusal(errText(e));
    }
  }

  private async start(s: Session, manager?: Pick<RecordState, "instance" | "owner" | "alias">, servers?: Parameters<Session["start"]>[0]) {
    this.starting.add(s);
    try { await s.start(servers); }
    finally { this.starting.delete(s); }
    if (this.stopping || s.closed) throw new Error("Session closed during start");
    if (this.sessions.has(s.id) || this.dedicated.has(s.id) || s.id.startsWith(PREFIX) || redact(s.id) !== s.id) {
      await s.close();
      throw new SessionIdentityError("The agent returned an unsafe session id or one already in use; existing session preserved");
    }
    // Team sessions must stay inaccessible to agent_* and Direct, even during start.
    if (manager) {
      this.metadata.set(s, { version: 0, created: Date.now(), ...manager });
      this.sessions.set(s.id, s);
      s.onChange = () => this.onChange?.();
      this.onChange?.();
    } else this.dedicated.set(s.id, s);
  }

  async create(input: Launch, owner: Origin, alias?: string) {
    if (input.report !== undefined && (owner !== "user" || input.specialist !== true || !reportDigest(input.report))) {
      throw new Error("Reports require a reviewed specialist");
    }
    if (owner === "claude") {
      const saved = this.defaults.refresh();
      if (input.permission !== undefined || (input.agent === "grok" && input.sandbox === "off" && saved.agents.grok?.sandbox !== "off")) {
        throw new Error("Select this access in the ShipGang pane first.");
      }
    }
    const s = this.prepare(input);
    const instance = randomUUID();
    if (input.report) s.report = new SpecialistReport(instance, input.report);
    await this.start(s, { instance, owner, alias });
    return s;
  }

  startWorker(agent: string, cwd: string, servers?: Parameters<Session["start"]>[0], choice?: LaunchAccess) {
    const session = this.prepare({ agent, cwd, sandbox: choice?.sandbox, permission: choice?.permission });
    if (!session.spec.command || session.spec.url) throw new Error("Only local stdio workers are supported");
    const ready = this.start(session, undefined, servers);
    const close = async (by: "team" | "user" = "user") => {
      await session.close(by);
      await ready.catch(() => {});
      if (this.dedicated.get(session.id) === session) this.dedicated.delete(session.id);
    };
    return { session, ready, close };
  }

  state(s: Session) {
    const meta = this.metadata.get(s)!;
    const r = meta.reservation;
    if (r && (r.expires <= Date.now() || r.revision !== revision(s, meta))) {
      meta.reservation = undefined;
      meta.version++;
    }
    return meta;
  }

  // Unlike state(), never expires a reservation: a viewer's read must not change the session.
  live(s: Session) {
    const meta = this.metadata.get(s);
    return meta && { instance: meta.instance, alias: meta.alias, owner: meta.owner };
  }

  binding(s: Session) {
    const meta = this.state(s);
    return { instance: meta.instance, revision: revision(s, meta) };
  }

  exact(session: string, expected: string) {
    const s = this.sessions.get(session);
    if (!s || s.closed || this.binding(s).revision !== expected) throw new Error("Session changed. Reopen it before sending.");
    return s;
  }

  reserve(s: Session) {
    const meta = this.state(s);
    if (meta.reservation || !s.link || !s.overview().canSend) throw new Error("Choose a connected idle agent.");
    const from = revision(s, meta);
    meta.version++;
    const handle = PREFIX + randomUUID();
    meta.reservation = { from, handle, revision: revision(s, meta), expires: Date.now() + RESERVE_MS };
    return handle;
  }

  revoke(s: Session, handle?: string) {
    const meta = this.state(s);
    if (!meta.reservation || (handle && meta.reservation.handle !== handle)) throw new Error("Reservation changed.");
    meta.reservation = undefined;
    meta.version++;
  }

  available(s: Session) {
    if (this.state(s).reservation) throw new Error("Reserved for Claude. Use the supplied shipgang: handle or revoke in /shipgang.");
  }

  async send(id: string, text: string, label?: string) {
    if (!id.startsWith(PREFIX)) {
      const s = this.need(id);
      this.available(s);
      await s.send(text, label);
      return s;
    }
    for (const s of this.sessions.values()) {
      const meta = this.state(s);
      if (meta.reservation?.handle !== id) continue;
      const { from } = meta.reservation;
      this.revoke(s, id);
      // Consume before any async work. A dropped response cannot authorize a retry.
      await s.send(text, label);
      meta.delivered = { from, handle: id, promptId: s.turn!.promptId };
      return s;
    }
    throw new Error("Stale or used handoff. Do not retry or substitute another session.");
  }

  need(id: string, continuation = false) {
    if (id.startsWith(PREFIX)) {
      if (continuation) {
        for (const s of this.sessions.values()) {
          const turn = this.state(s).delivered;
          if (turn?.handle === id && turn.promptId === s.turn?.promptId && !s.closed) return s;
        }
      }
      throw new Error("No matching delegated turn.");
    }
    if (this.dedicated.has(id)) throw new Error(UNKNOWN_SESSION);
    const exact = this.sessions.get(id);
    if (exact) return exact;
    const key = id.replace(/-/g, "");
    const matches = (candidate: string, shortId: string) => shortId === id
      || (key.length >= MIN_SESSION_KEY && (candidate.startsWith(key) || candidate.endsWith(key)));
    if (!this.closedIds) throw new Error("Session history limit reached; use the full session ID from agent_list");
    if (this.closedIds.some(s => s.id === id)) throw new Error("This session is closed; agent_list shows the live ones");
    if (this.closedIds.some(s => matches(s.key, s.shortId))) {
      throw new Error("This key matches a closed session; use the full session ID from agent_list");
    }
    const hits = [...this.sessions.values()].filter(s => matches(s.id.replace(/-/g, ""), s.shortId));
    if (hits.length === 1) return hits[0];
    throw new Error(hits.length ? `session id "${id}" is ambiguous` : UNKNOWN_SESSION);
  }

  async close(s: Session, by: Origin) {
    if (s.closed) throw new Error("Session already closing.");
    const { instance, alias } = this.state(s);
    await s.close(by);
    if (this.sessions.get(s.id) !== s) return;
    this.sessions.delete(s.id);
    this.onChange?.();
    // Evicting even one ID could silently redirect an old key. Fall back to exact IDs instead.
    if (this.closedIds && (this.closedIds.length >= CLOSED_LIMIT || s.id.length > MAX_CLOSED_ID)) this.closedIds = undefined;
    this.closedIds?.push({ id: s.id, key: s.id.replace(/-/g, ""), shortId: s.shortId });
    this.history.unshift({ instance, alias, by, agent: display(s.agent), transcript: redact(s.transcript.path), transcriptIncomplete: s.transcript.incomplete });
    this.history.length = Math.min(HISTORY_LIMIT, this.history.length);
  }

  async shutdown() {
    this.stopping = true;
    await Promise.allSettled([...this.starting, ...this.sessions.values(), ...this.dedicated.values()].map(s => s.close(s.turn?.origin === "team" ? "team" : "claude")));
  }
}
