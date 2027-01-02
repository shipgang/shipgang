import { orcaCli } from "../plugin/shared/auto-connect.ts";
import { type Host, type HostAgent, orcaState } from "../src/board/host.ts";
import { text } from "../src/live/reader.ts";

type Status = "working" | "blocked" | "waiting" | "done";
type WorkspaceRow = { id: string; name: string; project?: string | null; status?: { terminalCount: number } };
type AgentRow = { terminalId: string | null; title: string | null; agent: string | null; state: Status; stateStartedAt: number; sessionId?: string | null };
type StatusEvent = { workspaceId: string | null; workspaceListId?: string };
/** What it uses of Orca's worker API, so the repository's own checks need no Orca typings. */
export type Orca = {
  host: {
    call(method: "workspace.list", params: { includeStatus: boolean }): Promise<{ workspaces: WorkspaceRow[] }>;
    call(method: "agents.list", params: { workspaceId: string }): Promise<{ agents: AgentRow[] }>;
    call(method: "terminal.focus", params: { terminalId: string }): Promise<{ focused: boolean }>;
  };
  events: { on(event: "agent.status.changed", handler: (e: StatusEvent) => void): unknown };
  panels: { handle(name: string, handler: (input: unknown) => unknown): unknown; post(event: string, payload: number): void };
  log(message: string): void;
};

const CONCURRENCY = 4;
const WORKSPACES_MAX = 500;
const FULL_MS = 30_000;

async function each<T>(items: T[], run: (item: T) => Promise<unknown>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => { for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item); }));
}

/** Orca's agents, per workspace. Orca says to list again after each change rather than merge events. */
export class OrcaHost implements Host {
  private projects = new Map<string, string>();
  private rows = new Map<string, (HostAgent & { workspaceId: string })[]>();
  private dirty = new Set<string>();
  private fullAt = -Infinity;
  private readonly orca: Orca;

  constructor(orca: Orca) { this.orca = orca; }

  listen(changed: () => void) {
    this.orca.events.on("agent.status.changed", e => {
      const id = e.workspaceListId ?? e.workspaceId;
      // A workspace newer than the last full list has no project yet: only a full list brings its agents.
      if (id && this.projects.has(id)) this.dirty.add(id); else this.fullAt = -Infinity;
      changed();
    });
  }

  async agents() {
    if (Date.now() - this.fullAt >= FULL_MS) await this.full();
    else for (const id of this.dirty) { this.dirty.delete(id); await this.workspace(id); }
    return [...this.rows.values()].flat();
  }

  async open(agent: HostAgent) {
    const where = [...this.rows.values()].flat().find(r => r.id === agent.id)?.workspaceId;
    if (!where) return false;
    // The board may be seconds old: go only where Orca itself shows that terminal now.
    await this.workspace(where);
    if (!this.rows.get(where)?.some(r => r.id === agent.id && (agent.sessionId === null || r.sessionId === agent.sessionId))) return false;
    return (await this.orca.host.call("terminal.focus", { terminalId: agent.id })).focused;
  }

  private async full() {
    this.fullAt = Date.now();
    this.dirty.clear();
    const { workspaces } = await this.orca.host.call("workspace.list", { includeStatus: true });
    const listed = workspaces.slice(0, WORKSPACES_MAX);
    this.projects = new Map(listed.map(w => [w.id, text(w.project ?? w.name) || w.name]));
    // A workspace with no terminal has no agent to ask about.
    const busy = listed.filter(w => !w.status || w.status.terminalCount > 0).map(w => w.id);
    for (const id of this.rows.keys()) if (!busy.includes(id)) this.rows.delete(id);
    await each(busy, id => this.workspace(id));
  }

  private async workspace(id: string) {
    const project = this.projects.get(id);
    if (project === undefined) return;
    try {
      const { agents } = await this.orca.host.call("agents.list", { workspaceId: id });
      this.rows.set(id, agents.filter(a => a.terminalId || a.sessionId).map(a => ({
        id: a.terminalId ?? "session:" + a.sessionId, workspaceId: id, project, title: text(a.title) ?? null, agent: a.agent && orcaCli(a.agent),
        state: orcaState(a.state), since: a.stateStartedAt, sessionId: a.sessionId ?? null, opens: !!a.terminalId,
      })));
    } catch { this.rows.delete(id); }
  }
}
