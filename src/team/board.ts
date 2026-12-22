import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TeamActor, WorkerCall, TeamDispatch, TeamResult, TeamRun, TeamLookup, TeamMutation, TeamReceipt, TeamQuery, TeamRef, TeamSnapshot, TeamSummary, TeamTask } from "../../types/index.d.ts";
import { batchInputs, snapshot } from "./snapshot.ts";
import { applyClaim, ClaimConflict, staleClaims } from "./claims.ts";
import { endMail, sendToWorker } from "./worker-mail.ts";
import { workerCall } from "./worker-ops.ts";
import { transition } from "./graph.ts";
import * as attempts from "./attempts.ts";
import {
  eventLimit, FORMAT, initialize, Journal, latest, loadTasks, lookupUserEvent, MAX_EVENTS, type Meta, metadata,
  PAGE_SIZE, readEvents, saveTasks, unread, upgradeSchema, WARN_EVENTS,
} from "./journal.ts";
import { checkpoint, subscribe } from "./subscriptions.ts";
import { openStorage, transaction, type Storage } from "./storage.ts";
import { workspace } from "./workspace.ts";

const TAKEOVER_MS = 30_000;
const MAX_WAITERS = 16;

function fingerprint(input: TeamMutation) {
  return createHash("sha256").update(JSON.stringify([input.board, input.epoch, input.revision, input.action])).digest("hex");
}

function assertRevision(ref: TeamRef, current: TeamRef) {
  if (ref.board !== current.board || ref.epoch !== current.epoch || ref.revision !== current.revision) {
    throw new Error("STALE: board changed, refresh before making a new decision");
  }
}

export { emptySnapshot } from "./snapshot.ts";

export class Board {
  private storage: Storage;
  private binding: ReturnType<typeof workspace>;
  private mode: TeamSummary["mode"];
  private board: string;
  private closed = false;
  private timer?: NodeJS.Timeout;
  private expires = 0;
  private listeners = new Set<() => void>();

  private constructor(storage: Storage, board: string, binding: ReturnType<typeof workspace>, create: boolean) {
    this.storage = storage;
    this.board = board;
    this.binding = binding;
    this.mode = create ? "owner" : storage.locked ? "pending" : "reader";
  }

  static async open(root: string, name: string, cwd: string, create: boolean) {
    const binding = workspace(cwd);
    const storage = await openStorage(root, name, create);
    try {
      const board = new Board(storage, name, binding, create);
      transaction(storage, create, db => {
        if (create) initialize(db, name, binding.cwd, binding.identity);
        board.check(db);
      });
      if (board.mode === "pending") {
        board.expires = Date.now() + TAKEOVER_MS;
        board.timer = setTimeout(() => { void board.close().catch(() => {}); }, TAKEOVER_MS).unref();
      }
      return board;
    } catch (e) { await storage.close(); throw e; }
  }

  get inactive() { return this.closed; }

  private check(db: DatabaseSync) {
    const meta = metadata(db);
    const work = workspace(this.binding.cwd);
    if (meta.board !== this.board || meta.cwd !== work.cwd || meta.identity !== work.identity || this.binding.identity !== work.identity) {
      throw new Error("WORKSPACE: board or workspace changed. Check the original worktree.");
    }
    return meta;
  }

  private run<T>(write: boolean, run: (db: DatabaseSync) => T) {
    if (this.closed) throw new Error("CLOSED: reopen board");
    if (write && !this.storage.locked) throw new Error("READ_ONLY: another session owns this board");
    return transaction(this.storage, write, run);
  }

  confirm(ref: TeamRef, upgrade = false) {
    if (this.mode !== "pending" || Date.now() >= this.expires) throw new Error("EXPIRED: reopen board to request takeover");
    this.run(true, db => {
      const current = this.check(db);
      assertRevision(ref, current);
      if (current.format !== FORMAT && !upgrade) throw new Error("SCHEMA: explicit upgrade required for legacy boards");
      if (current.format === FORMAT && upgrade) throw new Error("SCHEMA: already upgraded; refresh before takeover");
      if (upgrade) upgradeSchema(db, current.format);
      attempts.recover(db, current);
      db.exec("UPDATE meta SET epoch=epoch+1, revision=revision+1");
      // A full journal must still allow an owner to acknowledge mail and archive it.
      if (latest(db) < eventLimit(db)) new Journal(db, "user", current.revision + 1, "takeover").emit("board.takeover");
    });
    clearTimeout(this.timer);
    this.mode = "owner";
    this.notify();
  }

  private summary(db: DatabaseSync, actor: TeamActor, meta = this.check(db)): TeamSummary {
    const { board, cwd, revision, epoch, format } = meta;
    const legacy = format !== FORMAT;
    const seq = latest(db);
    return { board, cwd, revision, epoch, mode: this.mode, unread: this.mode === "owner" ? unread(db, actor) : 0,
      ...(legacy && { upgradeRequired: true as const }), latest: seq, ...(seq >= WARN_EVENTS && { remaining: (legacy ? MAX_EVENTS : eventLimit(db)) - seq }) };
  }

  status(actor: TeamActor) { return this.run(false, db => this.summary(db, actor)); }

  view(query: TeamQuery, actor: TeamActor): TeamSnapshot {
    return this.run(false, db => {
      const meta = this.check(db);
      return snapshot(db, meta, this.summary(db, actor, meta), actor, query);
    });
  }

  batchInputs(ref: TeamRef, ids: number[]) {
    if (this.mode !== "owner") throw new Error("READ_ONLY: owner required");
    return this.run(false, db => {
      assertRevision(ref, this.check(db));
      return batchInputs(db, ids);
    });
  }

  lookup(input: TeamLookup) {
    return this.run(false, db => {
      const meta = this.check(db);
      if (input.board !== meta.board || input.epoch > meta.epoch) throw new Error("STALE: select the original board");
      return lookupUserEvent(db, input);
    });
  }

  reconcile(input: TeamReceipt) {
    if (this.mode !== "owner") throw new Error("READ_ONLY: cannot reconcile here");
    return this.run(true, db => {
      const meta = this.check(db);
      if (input.board !== meta.board || input.epoch !== meta.epoch) throw new Error("STALE: board changed");
      const digest = fingerprint(input);
      const prior = db.prepare("SELECT digest,revision FROM requests WHERE actor='user' AND request=?").get(input.requestId);
      if (!prior) {
        // Fence a late original send before returning 'not stored' to the user.
        db.prepare("INSERT INTO requests VALUES('user',?,?,?)").run(input.requestId, "cancel:" + digest, meta.revision);
        return { stored: false };
      }
      if (prior.digest === "cancel:" + digest) return { stored: false };
      if (prior.digest !== digest) throw new Error("CONFLICT: receipt does not match this action");
      const task = input.action.op === "plan";
      const event = db.prepare("SELECT seq,id FROM events WHERE revision=? AND actor='user' AND correlation=? AND kind=?")
        .get(prior.revision, input.requestId, task ? "task.created" : input.action.op === "run_message" ? "worker.sent" : "message.received");
      if (!event || (task && !event.id)) throw new Error("CORRUPT: missing action receipt");
      return { stored: true, seq: Number(event.seq), ...(task && { task: Number(event.id) }) };
    });
  }

  private updateRun<T>(ref: TeamRef | undefined, change: (db: DatabaseSync, meta: Meta) => T) {
    if (this.mode !== "owner") throw new Error("READ_ONLY: takeover required before writing");
    const outcome = this.run(true, db => {
      const meta = this.check(db);
      if (ref) assertRevision(ref, meta);
      const state = change(db, meta);
      db.exec("UPDATE meta SET revision=revision+1");
      return state;
    });
    this.notify();
    return outcome;
  }

  dispatch(action: Extract<TeamDispatch, { op: "dispatch" }>, run: TeamRun) {
    this.updateRun(action, (db, meta) => attempts.dispatch(db, meta, action, run));
  }

  complete(run: TeamRun, result: TeamResult) {
    return this.updateRun(undefined, (db, meta) => attempts.complete(db, meta, run, result));
  }

  resolveRun(action: Extract<TeamDispatch, { op: "resolve_run" }>) {
    this.updateRun(action, (db, meta) => attempts.resolveRun(db, meta, action));
  }

  worker(run: TeamRun, input: WorkerCall) {
    if (this.mode !== "owner") throw new Error("READ_ONLY: owner required");
    const write = input.action.op !== "read" && input.action.op !== "inbox";
    const result = this.run(write, db => workerCall(db, this.check(db), run, input));
    if (result.emitted) this.notify();
    return result.value;
  }

  apply(input: TeamMutation, actor: TeamActor, beforeApply?: () => void) {
    if (this.mode !== "owner") throw new Error("READ_ONLY: takeover required before writing");
    const { requestId, action } = input;
    const digest = fingerprint(input);
    let emitted = false;
    const result = this.run(true, db => {
      const meta = this.check(db);
      if (input.board !== meta.board || input.epoch !== meta.epoch) throw new Error("STALE: incorrect board or epoch");
      const prior = db.prepare("SELECT digest,revision FROM requests WHERE actor=? AND request=?").get(actor, requestId);
      if (prior) {
        if (prior.digest === "conflict:" + digest) throw new ClaimConflict("CLAIM_CONFLICT: the original claim conflicted. Review active claims.");
        if (prior.digest !== digest) throw new Error("CONFLICT: request ID reused with a different action");
        return { revision: Number(prior.revision), replay: true };
      }
      assertRevision(input, meta);
      beforeApply?.();
      if ((action.op === "watch" || (action.op === "subscribe" && action.enabled)) && latest(db) >= eventLimit(db)) throw new Error("QUOTA: board event limit reached");
      const graph = !["watch", "unwatch", "message", "ack", "subscribe", "checkpoint", "run_message", "claim", "renew_claim", "release_claim", "revoke_claim"].includes(action.op);
      const revision = graph ? meta.revision + 1 : meta.revision;
      const journal = new Journal(db, actor, revision, requestId);
      switch (action.op) {
        case "run_message": sendToWorker(db, meta, journal, actor, action); break;
        case "claim": case "renew_claim": case "release_claim": case "revoke_claim":
          try { applyClaim(db, meta, journal, actor, action); }
          catch (error) {
            if (!(error instanceof ClaimConflict)) throw error;
            emitted = journal.emitted;
            db.prepare("INSERT INTO requests VALUES(?,?,?,?)").run(actor, requestId, "conflict:" + digest, revision);
            return error;
          }
          break;
        case "subscribe": subscribe(db, actor, action); break;
        case "checkpoint":
          if (action.seq > latest(db)) throw new Error("CURSOR: beyond latest event; refresh the board snapshot");
          checkpoint(db, actor, action.after, action.seq, PAGE_SIZE);
          break;
        case "watch": case "unwatch": journal.watch(action.id, action.op === "unwatch"); break;
        case "message": journal.message(action.body, action.replyTo); break;
        case "ack": journal.ack(action.seq); break;
        default: {
          const { tasks, events } = transition(loadTasks(db), action, actor, revision);
          saveTasks(db, tasks, revision);
          const byId = new Map<number, TeamTask>(tasks.map(t => [t.id, t]));
          for (const event of events) journal.emit(event.kind, byId.get(event.id));
        }
      }
      emitted = journal.emitted;
      if (graph) db.prepare("UPDATE meta SET revision=?").run(revision);
      db.prepare("INSERT INTO requests VALUES(?,?,?,?)").run(actor,requestId,digest,revision);
      return { revision, replay: false };
    });
    if (emitted) this.notify();
    if (result instanceof ClaimConflict) throw result;
    return result;
  }

  lifecycle(instance: string, kind: "session.needs_input" | "session.tools_lost" | "session.closed" | "session.lost", run?: TeamRun) {
    if (this.mode !== "owner") return;
    this.run(true, db => {
      const meta = this.check(db);
      if (run && (run.epoch !== meta.epoch || run.instance !== instance)) throw new Error("STALE: worker changed");
      if (run && kind === "session.tools_lost") {
        endMail(db, run);
        staleClaims(db, run);
        if (latest(db) >= eventLimit(db)) return;
      }
      new Journal(db, "team", meta.revision, instance).emit(kind, run);
    });
    this.notify();
  }

  private notify() { for (const wake of this.listeners) wake(); }

  async wait(board: string, epoch: number, after: number, timeout: number, signal: AbortSignal) {
    const read = () => this.run(false, db => {
      const info = this.summary(db, "claude");
      if (info.mode !== "owner" || info.board !== board || info.epoch !== epoch) throw new Error("STALE: select the owner board");
      if (after > info.latest) throw new Error("CURSOR: refresh the board snapshot");
      const events = readEvents(db, { after, attempts: true }).slice(0, PAGE_SIZE);
      if (events.some((e, i) => e.seq !== after + i + 1)) throw new Error("GAP: missing feed events; refresh the board snapshot");
      return { events, cursor: events.at(-1)?.seq ?? after, unread: info.unread };
    });
    signal.throwIfAborted();
    const first = read();
    if (first.events.length || !timeout) return first;
    if (this.listeners.size >= MAX_WAITERS) throw new Error("BUSY: too many waits");
    // No await between checking the cursor and subscribing to this owner's commits.
    await new Promise<void>(resolve => {
      const wake = () => {
        clearTimeout(timer);
        this.listeners.delete(wake);
        signal.removeEventListener("abort", wake);
        resolve();
      };
      const timer = setTimeout(wake, timeout);
      this.listeners.add(wake);
      signal.addEventListener("abort", wake, { once: true });
    });
    signal.throwIfAborted();
    return read();
  }

  async close(ref?: TeamRef) {
    if (this.closed) return;
    if (ref) this.run(false, db => assertRevision(ref, metadata(db)));
    this.closed = true;
    clearTimeout(this.timer);
    this.notify();
    await this.storage.close();
  }
}
