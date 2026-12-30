import { atom, read, update, type EngineInterface } from "claude-code";
import type { ManagerUI } from "../types";

const initial: ManagerUI = {
  page: "list", tab: "chat", agent: "", alias: "", cwd: "", sandbox: "", rename: "",
  confirm: "", option: "", busy: "", notice: "", large: false,
};
const manager = atom({ plugin: "shipgang", key: "manager" } as const, initial, { shape: "manager-1" });

export function getManager($: EngineInterface) { return read($, manager); }
export async function changeManager($: EngineInterface, patch: Partial<ManagerUI>) {
  await update($, manager, state => ({ ...state, ...patch }));
}

export async function beginLaunch($: EngineInterface, patch: Partial<ManagerUI>) {
  const formId = crypto.randomUUID();
  const written = await update($, manager, current => current.page === "list" && !current.busy && !current.selected
    ? { ...current, ...patch, page: "new" as const, formId } : current);
  return written.formId === formId;
}

function sameForm(current: ManagerUI, from: ManagerUI) {
  return current.page === "new" && !current.busy && current.agent === from.agent && current.formId === from.formId
    && current.option === from.option && current.defaults === from.defaults && current.confirm === from.confirm
    && current.acknowledged === from.acknowledged && current.sandbox === from.sandbox
    && current.permission === from.permission && current.route === from.route;
}

// Consecutive edits can arrive before a redraw. Only a button changes the form generation.
export async function editLaunch($: EngineInterface, from: ManagerUI, patch: Partial<Pick<ManagerUI, "alias" | "cwd" | "prompt" | "cliOpen">>) {
  await update($, manager, current => sameForm(current, from) && !current.confirm && !current.defaults
    ? { ...current, ...patch, notice: "" } : current);
}

export async function changeLaunch($: EngineInterface, from: ManagerUI, patch: Partial<ManagerUI>) {
  const formId = crypto.randomUUID();
  const written = await update($, manager, current => sameForm(current, from) && current.cwd === from.cwd
    && current.alias === from.alias && current.prompt === from.prompt
    ? { ...current, confirm: "", acknowledged: false, notice: "", ...patch, formId } : current);
  return written.formId === formId ? written : undefined;
}
