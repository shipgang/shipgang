import { type EngineInterface } from "claude-code";
import type { MemberOffer, Planner } from "../types";
import { inventory } from "./inventory";
import { getPlan, lineup, MAX_GOAL, updatePlan, validBrief, validName } from "./plan-state";
export { getPlan, lineup, validBrief } from "./plan-state";
import { MAX_MESSAGE } from "../shared/limits";
import { readWithDeadline, singleRead } from "./deadline";
import { location } from "./peers";
import { deliveryState, getView } from "./state";
import { reconcileSessions, refresh } from "./activity";
import { getManager, manage } from "./manage";
import { reviewLayout } from "./map-layout";
import { draft, fingerprint } from "./outbox";
import { submit } from "./composer";
import { builderPath, elevated, launchNative, permissionMode, projectBase } from "./native";

export async function revise($: EngineInterface, patch: Partial<Planner>) {
  const editor = crypto.randomUUID();
  await updatePlan($, p => p.busy ? p : { ...p, ...patch, editor: patch.checkingClis !== undefined ? p.editor : editor });
}

export async function editOffer($: EngineInterface, offer: MemberOffer, patch: Partial<MemberOffer>) {
  const revision = crypto.randomUUID();
  await updatePlan($, p => {
    if (!p.offer || p.offer.id !== offer.id || p.busy || !!p.offer.preview !== !!offer.preview) return p;
    if (patch.goalConflict === false && JSON.stringify(p.offer) !== JSON.stringify(offer)) return p;
    const next = { ...p.offer, ...patch, approved: false, preview: undefined };
    return { ...p, revision, offer: next, notice: "", slots: p.slots?.map(s => s.id === offer.slot ? { ...s, model: next.model, ...(patch.brief !== undefined && { finalBrief: patch.brief }) } : s) };
  });
}

export async function switchWorkspace($: EngineInterface, offer: MemberOffer, name: string) {
  if (offer.tree === name) return editOffer($, offer, { workspace: undefined, tree: undefined });
  const workspace = await builderPath($, offer.cwd, name).catch(() => undefined);
  if (!workspace) return revise($, { notice: "Builder checkout unavailable · inspect Git worktrees" });
  await editOffer($, offer, { workspace, tree: name });
}

export async function resetPlanner($: EngineInterface) {
  await updatePlan($, p => ({ ...p, request: undefined, inventory: false, draftInfo: false, checkingClis: false, offer: undefined, checks: undefined, busy: undefined,
    uncertain: p.uncertain ?? (p.busy ? { id: p.busy } : undefined), checkingResult: false, evidence: undefined,
    notice: p.busy ? "Interrupted · check Sessions and /tasks before retrying" : "" }));
}

const reconcile = singleRead();
async function checkResult($: EngineInterface, attempt: NonNullable<Planner["uncertain"]>) {
  const { role, agent, before, instance, at, id } = attempt;
  if (agent === "claude") {
    const rows = await readWithDeadline($, reconcile(() => $.agent.list()));
    const matched = rows.filter(a => a.spawnedBy === "shipgang" && a.startTime >= (at ?? 0) && (role === "Builder"
      ? a.type === "shipgang:isolated-builder" && a.cwd.endsWith("/shipgang-" + id)
      : a.type === "shipgang:inspector" && a.description === "Team · " + (attempt.alias ?? role)));
    return matched.length ? matched.length + " possible · /tasks" : "No match · check /tasks";
  }
  const rows = await reconcileSessions($);
  const matched = rows.filter(r => instance ? r.instance === instance
    : r.instance && !before?.includes(r.instance) && r.alias === (attempt.alias ?? role) && r.agent === agent && r.specialist);
  return matched.length ? matched.length + " possible · Sessions" : "No match · check Sessions";
}

export async function acknowledge($: EngineInterface, id: string) {
  await updatePlan($, p => p.uncertain?.id === id && p.checkingResult && p.evidence
    ? { ...p, uncertain: undefined, checkingResult: false, notice: "", evidence: undefined } : p);
}

const CHECK_FAILED = "CLI check unavailable · reconnect an updated server";
let checking = false;
export async function suggest($: EngineInterface) {
  if (checking) return;
  checking = true;
  try {
    const server = (await getView($)).manager?.server;
    const previous = await getPlan($);
    if (previous.busy || previous.offer) return;
    if (previous.uncertain) {
      const attempt = previous.uncertain;
      await revise($, { checkingResult: true, open: true, evidence: undefined });
      const evidence = await checkResult($, attempt).catch(() => undefined);
      await updatePlan($, p => p.checkingResult && p.uncertain?.id === attempt.id ? { ...p, evidence } : p);
      return;
    }
    // Empty checks would temporarily replace an ACP choice with Claude during refresh.
    await revise($, { open: true, inventory: previous.inventory,
      checks: previous.server === server ? previous.checks : undefined, checkingClis: true });
    if (!server) throw new Error();
    const checks = await inventory($);
    await updatePlan($, p => p.busy ? p : { ...p, checkingClis: false, checks, server, notice: p.notice === CHECK_FAILED ? "" : p.notice });
  } catch { await revise($, { checkingClis: false, checks: undefined, notice: CHECK_FAILED }); }
  finally { checking = false; }
}

const SHORT_ID = 8;
export async function prepareMember($: EngineInterface, p: Planner, id: string) {
  if (p.checkingClis || checking || p.offer || p.busy || p.uncertain || p.selected !== id || p.attempts?.[id]?.started) return;
  const seat = lineup(p, await getView($)).members.find(m => m.id === id);
  if (!seat?.agent || !validBrief(p.goal) || p.goal.length > MAX_GOAL) return;
  if (!validName(seat.name)) return revise($, { notice: "Rename this role · 1–24 visible characters" });
  const { role, agent } = seat;
  const context = await readWithDeadline($, Promise.all([$.session.cwd(), agent === "claude" ? permissionMode($) : undefined,
    agent === "claude" ? $.session.model() : undefined])).catch(() => undefined);
  if (!context) return revise($, { notice: "Host unavailable · check session and retry" });
  const [cwd, mode, parentModel] = context;
  if (agent === "claude" && (!mode || (role === "Builder" && mode === "plan"))) {
    return revise($, { notice: "Host permission mode unavailable or plan-only" });
  }
  const base = role === "Builder" ? await projectBase($, cwd).catch(() => undefined) : undefined;
  if (role === "Builder" && !base) return revise($, { notice: "Builder needs a trusted Git checkout with a commit" });
  const brief = seat.finalBrief ?? (seat.brief + "\n\nGoal: " + p.goal);
  if (!validBrief(brief)) return revise($, { notice: "Shorten the goal and brief · " + MAX_MESSAGE + " total" });
  const alias = role + "-" + id.slice(0, SHORT_ID);
  const offer: MemberOffer = { agent, role, brief, cwd, mode, base, parentModel, goalConflict: seat.goalConflict, id: crypto.randomUUID(), server: p.server,
    model: agent === "claude" ? seat.model : "inherit", slot: id, name: seat.name, alias, report: role !== "Builder" && seat.report };
  await updatePlan($, now => JSON.stringify(p) === JSON.stringify(now) ? { ...now, offer, notice: "" } : now);
}

export async function previewMember($: EngineInterface, offer: MemberOffer, layout: string, page: number, pages: number, approved = false) {
  const previous = offer.preview;
  if (offer.goalConflict || !layout || reviewLayout() !== layout || page < 0 || page >= pages || (page > 0 && (!previous || previous.layout !== layout || Math.abs(previous.page - page) > 1))) return;
  if (approved && (!previous || previous.page !== pages - 1 || page !== previous.page || previous.layout !== layout)) return;
  const preview = { layout, page, pages, at: await $.clock.now() };
  await updatePlan($, now => JSON.stringify(now.offer) === JSON.stringify(offer)
    ? { ...now, offer: { ...offer, preview, approved } } : now);
}

const DOUBLE_CLICK_MS = 450;
let starting = false;
export async function startMember($: EngineInterface, offer: MemberOffer) {
  if (starting || offer.goalConflict || !offer.preview || !reviewLayout() || offer.preview.layout !== reviewLayout() || offer.preview.page !== offer.preview.pages - 1
    || (offer.agent === "claude" && (offer.role === "Builder" || elevated(offer.mode)) && !offer.approved) || !validBrief(offer.brief)) return;
  starting = true;
  let consumed = false;
  let result = "Check Sessions before retrying";
  let builder: string | undefined;
  let uncertain = true;
  let instance: string | undefined;
  let started = false;
  let notice = "Outcome unknown · check Sessions before retrying";
  try {
    if (await $.clock.now() - offer.preview.at < DOUBLE_CLICK_MS) { $.ui.toast("Read the review, then click Run"); return; }
    const [p, view, nav, cwd] = await readWithDeadline($, Promise.all([getPlan($), getView($), location($), $.session.cwd()]));
    if (nav.page !== "team" || nav.board || !view.shown || p.busy || p.uncertain || !p.open || JSON.stringify(p.offer) !== JSON.stringify(offer)) return;
    const { role, agent, server, brief } = offer;
    if (cwd !== offer.cwd || !lineup(p, view).members.some(m => m.id === offer.slot && m.agent === agent && m.role === role && !p.attempts?.[m.id]?.started)) {
      return await revise($, { offer: undefined, notice: "Workspace or availability changed · review again" });
    }
    if (offer.workspace && (!offer.tree || role === "Builder" || !Object.values(p.attempts ?? {}).some(a => a.builder === offer.tree) || await builderPath($, cwd, offer.tree) !== offer.workspace)) {
      return await revise($, { offer: undefined, notice: "Builder checkout changed · review again" });
    }
    const at = await $.clock.now();
    const before = agent === "claude" ? undefined : view.rows.flatMap(r => r.instance && r.alias === offer.alias && r.agent === agent ? [r.instance] : []);
    const locked = await updatePlan($, now => reviewLayout() === offer.preview?.layout && JSON.stringify(now.offer) === JSON.stringify(offer)
      ? { ...now, busy: offer.id, offer: undefined,
        uncertain: { id: offer.id, slot: offer.slot, alias: offer.alias, role, agent, at, before },
        attempts: { ...now.attempts, [offer.slot]: { agent, result, launch: offer.id } } } : now);
    if (locked.busy !== offer.id) return;
    consumed = true;
    if (agent === "claude") {
      const launch = await launchNative($, offer);
      notice = launch.notice;
      uncertain = launch.state === "unknown";
      builder = launch.builder;
      if (launch.state === "started") { started = true; result = "Started · see Sessions"; }
      if (launch.state === "refused") result = "Not started";
    } else if (server && view.manager?.server === server) {
      const ui = await getManager($);
      if (ui.busy || ui.page === "new") { notice = "Finish the open agent form first"; uncertain = false; result = "Not started"; return; }
      notice = "Check Sessions for the launch result";
      const action = { op: "create" as const, server, agent, cwd: offer.workspace ?? cwd, alias: offer.alias,
        specialist: true as const, ...(offer.report && { report: await fingerprint(brief) }) };
      await manage($, action, async binding => {
        instance = binding.instance;
        await updatePlan($, now => now.uncertain?.id === offer.id ? { ...now, uncertain: { ...now.uncertain, instance } } : now);
        const key = "acp:" + binding.instance + ":prompt";
        await draft($, key, brief);
        await submit($, { ...binding, agent }, key, brief, false);
        const receipt = await deliveryState($, key);
        uncertain = !receipt || receipt.state === "unknown" || receipt.state === "sending";
        result = receipt?.state === "queued" ? "Sent · see Sessions" : "Check Sessions before retrying";
      }, undefined, reason => { uncertain = false; notice = reason; result = "Not started"; });
    }
  } catch {
    if (!consumed) await revise($, { offer: undefined, notice: "Check failed · review again" });
  }
  finally {
    starting = false;
    if (consumed) {
      await updatePlan($, now => now.busy === offer.id ? { ...now, busy: undefined, open: true, notice,
        slots: now.slots?.map(s => s.id === offer.slot && (instance || started) ? { ...s, finalBrief: offer.brief } : s),
        uncertain: uncertain && now.uncertain ? { ...now.uncertain, instance } : undefined,
        attempts: { ...now.attempts, [offer.slot]: { ...now.attempts?.[offer.slot], launch: offer.id, agent: offer.agent, result, instance, builder,
          ...(!uncertain && (instance || started) ? { started: true as const } : {}) } } } : now);
      await refresh($);
    }
  }
}
