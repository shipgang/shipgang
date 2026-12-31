import { atom, read, update, type EngineInterface } from "claude-code";
import { leavePermission } from "./permission-state";
import type { Delivery, View } from "../types";

// The mod host's static checker requires each state access and its atom in the same module.
const empty: View = { rows: [], shown: false };
const view = atom({ plugin: "shipgang", key: "view" } as const, empty, { shape: "agents-3" });
const expanded = atom({ plugin: "shipgang", key: "expanded" } as const, "");
const reviewing = atom({ plugin: "shipgang", key: "reviewing" } as const, "");
const drafts = atom({ plugin: "shipgang", key: "drafts" } as const, {} as Record<string, string>, { shape: "drafts-1" });
const RECEIPT_LIMIT = 24;
const receipts = atom({ plugin: "shipgang", key: "receipts" } as const, {} as Record<string, Delivery>, { shape: "receipts-1" });

export function getView($: EngineInterface) { return read($, view); }
export function setView($: EngineInterface, next: View) { return update($, view, () => next); }
export function selectedId($: EngineInterface) { return read($, expanded); }
export function selectAgent($: EngineInterface, id: string) { leavePermission(); return update($, expanded, () => id); }
export function reviewingId($: EngineInterface) { return read($, reviewing); }
export function review($: EngineInterface, id: string) { return update($, reviewing, () => id); }
export function getDraft($: EngineInterface, key: string) { return read($, drafts).then(values => values[key] ?? ""); }
export function changeDraft($: EngineInterface, change: (all: Record<string, string>) => Record<string, string>) { return update($, drafts, change); }
export async function deliveryState($: EngineInterface, target: string) { return (await read($, receipts))[target]; }
export function recoverDeliveries($: EngineInterface) {
  return update($, receipts, all => Object.fromEntries(Object.entries(all).map(([key, value]) => [key,
    value.state === "sending" ? { ...value, state: "unknown" as const, message: "Reloaded · check delivery before retrying" } : value,
  ])));
}
export function setDelivery($: EngineInterface, next: Delivery) {
  return update($, receipts, all => {
    const keep = Object.entries(all).filter(([key]) => key !== next.target).slice(1 - RECEIPT_LIMIT);
    keep.push([next.target, next]);
    return Object.fromEntries(keep);
  });
}
