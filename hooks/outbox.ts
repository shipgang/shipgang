import type { EngineInterface } from "claude-code";
import type { Delivery } from "../types";
import { changeDraft, setDelivery } from "./state";
import { MAX_MESSAGE } from "../shared/limits";

const DRAFT_LIMIT = 12;
const pending = new Set<string>();

export async function draft($: EngineInterface, target: string, value: string) {
  if (value.length > MAX_MESSAGE) $.ui.toast("Message too long; shorten before sending");
  await changeDraft($, all => {
    const keep = Object.entries(all).filter(([key]) => key !== target).slice(1 - DRAFT_LIMIT);
    if (value) keep.push([target, value.slice(0, MAX_MESSAGE + 1)]);
    return Object.fromEntries(keep);
  });
}

export async function clearDraft($: EngineInterface, target: string, value: string) {
  await changeDraft($, all => {
    if (all[target] !== value) return all;
    const copy = { ...all };
    delete copy[target];
    return copy;
  });
}

// Bind persistent UI state without retaining a second copy of a task or command.
export async function fingerprint(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return new Uint8Array(digest).join(".");
}

export type Receipt = Pick<Delivery, "state" | "message">;

// The lock must precede any await: two clicks can share a rendered handler.
export async function deliver($: EngineInterface, target: string, value: string, send: () => Promise<Receipt>,
  onQueued: "clear" | "keep" = "clear", handoffFrom?: string) {
  if (pending.has(target)) return;
  if (!value.trim() || value.length > MAX_MESSAGE) {
    $.ui.toast(!value.trim() ? "Enter a message" : "Message exceeds " + MAX_MESSAGE + " UTF-16 units");
    return;
  }
  pending.add(target);
  try {
    await setDelivery($, { target, state: "sending", message: "Sending…" });
    const result: Receipt = await send().catch(() => ({ state: "unknown", message: "Delivery unknown. Check before retrying." }));
    if (result.state === "queued" && onQueued === "clear") await clearDraft($, target, value);
    await setDelivery($, { target, ...(handoffFrom && { handoffFrom, draftHash: await fingerprint(value) }), ...result });
  } finally { pending.delete(target); }
}
