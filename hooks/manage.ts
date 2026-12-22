import type { EngineInterface } from "claude-code";
import type { AgentRow, Management, ManagerUI } from "../types";
import { launchKey } from "./access";
import { permissionLabel } from "../shared/access";
import { notVerified } from "../shared/helper-exit";
import { open, refresh } from "./activity";
import { changeLaunch, changeManager, getManager } from "./controls";
import { draft } from "./outbox";
import { location } from "./peers";
import { clean, SERVER } from "./model";
import { getView, selectAgent, selectedId } from "./state";
import { deliveryReceipt } from "./deadline";
export { getManager } from "./controls";

const INTENT_MS = 3000;
const ERROR_LIMIT = 180;
const UNKNOWN = "Outcome unknown · check Sessions before retrying";
const STOP_REFUSALS = new Set(["No matching manager action.", "Session changed. Reopen it before sending.", "No active turn.", "Session closed."]);
const HANDLE = /^shipgang:[a-f0-9-]{36}$/;
let operating = false;

type Result = { ok?: boolean; server?: string; session?: string; instance?: string; revision?: string; handle?: string; reset?: boolean };

export async function patchManager($: EngineInterface, patch: Partial<ManagerUI>) {
  await changeManager($, patch);
  if (patch.tab || patch.page) await refresh($);
}

export async function resize($: EngineInterface) {
  await changeManager($, { large: !(await getManager($)).large });
  await open($);
}

async function dispatch($: EngineInterface, action: Management): Promise<Result> {
  if (!(action.op === "revoke" && action.handle) && !(await getView($)).manager) throw new Error("Manager unavailable. Finish sessions before reconnecting.");
  const payload = JSON.stringify(action);
  const root = $.plugin.root;
  const proof = await $.process.run(["node", root + "/dist/intent.mjs"], {
    cwd: root, timeoutMs: INTENT_MS, stdin: JSON.stringify({ payload }),
  }).catch(() => undefined);
  const intent = proof?.stdout.trim();
  if (!proof || proof.exitCode !== 0 || proof.isStdoutTruncated || !intent || !/^[a-f0-9-]{36}$/.test(intent)) {
    throw new Error(notVerified(proof?.exitCode));
  }
  const result = await deliveryReceipt($, $.mcp.call(SERVER, "agent_manage", { payload, intent }))
    .catch(() => { throw new Error(UNKNOWN); });
  const text = result.content?.[0]?.text;
  if (action.op === "stop" && (result.content?.length !== 1 || result.content[0]?.type !== "text"
    || (result.isError && !STOP_REFUSALS.has(text ?? "")))) throw new Error(UNKNOWN);
  if (result.isError) throw new Error(clean(text || "Action refused").slice(0, ERROR_LIMIT));
  let receipt: Result;
  try { receipt = JSON.parse(text ?? ""); } catch { throw new Error(UNKNOWN); }
  if (receipt?.ok !== true) throw new Error(UNKNOWN);
  return receipt;
}

// A blocked create/configure must not prevent cancellation on another session.
export async function cancelFromPane($: EngineInterface, row: AgentRow) {
  try {
    const receipt = await dispatch($, { op: "stop", ...target(row) });
    return typeof receipt.reset !== "boolean" ? "unknown" : receipt.reset ? "reset" : "requested";
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Not sent")) return "unsent";
    return error instanceof Error && STOP_REFUSALS.has(error.message) ? "refused" : "unknown";
  }
}

type Binding = Pick<AgentRow, "id" | "instance" | "revision">;
function target(row: Binding) {
  if (!row.instance || !row.revision) throw new Error("Missing session details");
  return { session: row.id, revision: row.revision };
}

export async function reserve($: EngineInterface, row: Binding) {
  const result = await dispatch($, { op: "reserve", ...target(row) });
  if (typeof result.handle !== "string" || !HANDLE.test(result.handle)) throw new Error(UNKNOWN);
  return result.handle;
}

export async function release($: EngineInterface, row: Binding, handle: string) {
  await dispatch($, { op: "revoke", ...target(row), handle });
}

export async function manage($: EngineInterface, action: Management & { op: Exclude<Management["op"], "stop"> },
  onCreated?: (binding: Required<Binding>) => Promise<void>, form?: ManagerUI, notStarted?: (reason: string) => void) {
  if (operating) return notStarted?.("Another agent action is pending");
  operating = true;
  let deliver: (() => Promise<void>) | undefined;
  const specialist = action.op === "create" && action.specialist;
  let claimed = false;
  try {
    const original = await selectedId($);
    const pending = { busy: action.op, notice: "", confirm: "", picker: "", filter: "" };
    if (form) {
      const view = await getView($);
      const entry = view.manager?.catalog.find(v => v.agent === form.agent);
      if (!form.formId || !form.confirm || original || !view.shown || !view.manager || !entry
        || launchKey(view.manager.server, entry) !== form.option || (await location($)).page !== "agents"
        || (entry.locked && (action.op === "defaults" || (action.op === "create" && action.permission !== entry.permission)))
        || !await changeLaunch($, form, pending)) return;
    } else if (specialist) {
      if ((await getManager($)).page === "new") return notStarted?.("Finish the open agent form first");
      await changeManager($, { busy: action.op });
    } else await changeManager($, pending);
    claimed = true;
    const receipt = await dispatch($, action);
    const selected = await selectedId($);
    if (action.op === "defaults") {
      const entry = (await getView($)).manager?.catalog.find(v => v.agent === action.agent);
      const policy = permissionLabel(action.agent, action.permission);
      if (!entry || !policy || !receipt.server) throw new Error(UNKNOWN);
      const option = launchKey(receipt.server, { ...entry, policy, sandbox: action.sandbox, permission: action.permission });
      await changeManager($, { option, permission: "", sandbox: "", notice: "Default saved · applies to new sessions only" });
    } else if (action.op === "create") {
      if (typeof receipt.session !== "string" || typeof receipt.instance !== "string") throw new Error(UNKNOWN);
      const { session: id, instance, revision } = receipt;
      if ((onCreated || form?.confirm === "model") && (typeof revision !== "string" || !revision.startsWith(instance + ":"))) throw new Error(UNKNOWN);
      // A Map specialist owns its receipt, never the Agents selection or its draft.
      if (!specialist) {
        const moved = selected && original !== selected;
        const chooseModel = !moved && form?.confirm === "model";
        if (form?.prompt?.trim()) await draft($, "acp:" + instance + ":prompt", form.prompt);
        if (!moved) await selectAgent($, receipt.session);
        await changeManager($, { ...(moved ? { notice: "Agent created · see Sessions" } : { selected: instance }),
          page: "list", tab: chooseModel ? "settings" : "chat", picker: chooseModel ? "launch-model:" + revision : "", offset: 0,
          alias: "", option: "", rename: "", prompt: "", route: "via", formId: "" });
      }
      if (onCreated && revision) deliver = () => onCreated({ id, instance, revision });
    } else if (action.op === "close" && selected === action.session) {
      await selectAgent($, "");
      await changeManager($, { selected: "", tab: "chat", notice: "Closed · transcript kept in History" });
    } else {
      await changeManager($, { option: "", rename: "", notice: action.op === "revoke" ? "Handoff revoked" : "Updated" });
    }
  } catch (e) {
    const notice = e instanceof Error ? e.message : UNKNOWN;
    if (specialist && (notice.startsWith("Not sent") || notice.startsWith("Manager unavailable") || notice.startsWith("Specialist start failed"))) {
      notStarted?.(notice);
    } else await changeManager($, { notice });
  } finally {
    try { if (claimed) await changeManager($, { busy: "" }); } finally { operating = false; }
  }
  // A delayed delivery receipt must never lock Stop or permission review.
  try { await deliver?.(); }
  finally { await refresh($); }
}
