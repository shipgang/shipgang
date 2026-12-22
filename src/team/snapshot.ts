import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { TeamActor, TeamQuery, TeamSnapshot, TeamSummary } from "../../types/index.d.ts";
import { impact } from "./graph.ts";
import { detail, fitDetail } from "./attempts.ts";
import { FORMAT, loadTasks, PAGE_SIZE, readEvents, type Meta } from "./journal.ts";
import { listClaims } from "./claims.ts";
import { decorateMail, readProposal } from "./worker-mail.ts";
import { readRules } from "./subscriptions.ts";

const MAX_PAGE = 122_880;
const INBOX_BUDGET = 108_000;
export function batchInputs(db: DatabaseSync, ids: number[]) {
  const all = loadTasks(db);
  if (all.some(t => t.state === "running" || t.state === "unknown")) throw new Error("BUSY: finish or reconcile existing runs first");
  const hash = createHash("sha256");
  for (const t of all) hash.update(JSON.stringify([t.id, t.title, t.brief, t.criteria, t.owner, t.priority, t.depends, t.assignee]));
  const tasks = ids.map(id => {
    const task = all[id - 1];
    if (!task || task.id !== id) throw new Error("MISSING: check queue task numbers");
    return task;
  });
  return { graph: hash.digest("hex"), tasks };
}

export function emptySnapshot(): TeamSnapshot {
  return { tasks: [], events: [], watches: [], more: false, next: 0, dependents: [], impact: [] };
}

function paginate(page: TeamSnapshot, offset: number) {
  const rows = page.claims ?? (page.tasks.length ? page.tasks : page.events);
  const limit = page.events.length ? INBOX_BUDGET : MAX_PAGE;
  while (rows.length > PAGE_SIZE || Buffer.byteLength(JSON.stringify(page)) > limit) {
    if (rows.length <= 1) throw new Error("SIZE: board item exceeds page budget");
    rows.pop();
    page.more = true;
  }
  page.next = offset + rows.length;
  return page;
}


export function snapshot(db: DatabaseSync, meta: Meta, current: TeamSummary, actor: TeamActor, query: TeamQuery) {
  const page = emptySnapshot();
  // Count in the same read transaction, before narrowing by task, filter or byte budget.
  if (actor === "user" && current.mode === "owner") {
    current.reviews = Number(db.prepare("SELECT count(*) AS n FROM tasks WHERE state='in_review'").get()!.n);
  }
  page.current = current;
  if (meta.format >= 2) page.rules = readRules(db, actor);
  const { tab, id, state, offset = 0 } = query;
  page.watches = db.prepare("SELECT id FROM watches WHERE consumer=? ORDER BY id").all(actor).map(r => Number(r.id));
  if (tab === "board" && id !== undefined) {
    const tasks = loadTasks(db);
    const task = tasks.find(t => t.id === id);
    if (!task) throw new Error("MISSING: no such task");
    page.tasks = [task];
    if (task.state === "ready") {
      const notice = db.prepare(`SELECT i.read FROM events e JOIN inbox i USING(seq)
        WHERE e.id=? AND e.generation=? AND e.kind='task.ready' AND e.superseded=0 AND i.consumer=?`)
        .get(id, task.generation, actor);
      page.readyNotice = !notice ? "missing" : notice.read ? "read" : "unread";
    }
    page.dependents = tasks.filter(t => t.depends.includes(id)).map(t => t.id);
    page.impact = impact(tasks, id);
    if (meta.format >= 3 && task.attempt) page.run = detail(db, task);
    if (meta.format === FORMAT && page.run?.mcp) page.proposal = readProposal(db, page.run);
    page.next = offset + 1;
    fitDetail(page);
    return page;
  } else if (tab === "board") {
    const sql = "SELECT data FROM tasks" + (state ? " WHERE state=?" : "") + " ORDER BY id LIMIT ? OFFSET ?";
    page.tasks = db.prepare(sql).all(...(state ? [state] : []), PAGE_SIZE + 1, offset).map(r => JSON.parse(String(r.data)));
  } else if (tab === "claims" && meta.format === FORMAT) {
    page.claims = listClaims(db, meta, offset, id);
  } else if (tab === "feed" || tab === "inbox") {
    page.events = readEvents(db, { id, offset, inbox: tab === "inbox" ? actor : undefined,
      attempts: tab === "feed" && meta.format >= 3, kind: query.kind, instance: query.instance });
    if (tab === "inbox" && meta.format === FORMAT) decorateMail(db, actor, page.events);
  }
  return paginate(page, offset);
}
