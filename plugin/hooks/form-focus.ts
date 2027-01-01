import type { EngineInterface } from "claude-code";
import { place } from "./activity";
import { PANE } from "./model";

export async function focusField($: EngineInterface, key: string) {
  try {
    if (!(await place($, true)).isPlaced) return;
    if ((await $.ui.focus({ requestId: PANE, key })).deny === undefined) return moveRing(key);
  } catch {}
  if (key.startsWith("role-brief:")) $.ui.toast("Click the task text to type");
}

let ring: string | undefined;
// On redraw the terminal preserves a focus slot, not a key, and emits no focus event.
let slot: number | undefined;
let order: string[] = [];
let changed = -Infinity;
let buttons = new Set<string>();
let inputs = new Set<string>();
const enters = new Map<string, () => unknown>();

// Inputs can take focus silently and Return can clear a draft. Only relay it to a known button.
export function ringOnButton() { return ring !== undefined && buttons.has(ring); }
export function focusedButton() { return ringOnButton() ? ring : undefined; }
export function moveRing(element: string | undefined, chosen = false) {
  ring = element;
  if (chosen) changed = -Infinity;
  const at = element === undefined ? -1 : order.indexOf(element);
  slot = at < 0 ? undefined : at;
}
export function drawn<T>(tree: T, now: number): T {
  const before = ring;
  order = focusOrder(tree);
  buttons = buttonKeys(tree);
  inputs = buttonKeys(tree, new Set(), "Input");
  if (slot !== undefined) {
    ring = order[slot];
    if (ring === undefined) slot = undefined;
  } else if (ring !== undefined) moveRing(order.includes(ring) ? ring : undefined);
  for (const key of enters.keys()) if (!inputs.has(key)) enters.delete(key);
  if (ring !== before) changed = now;
  return tree;
}

// A repeated Return was meant for the old button. Restart the wait so a held key never gets through.
export function returnWaits(now: number, wait: number) {
  if (now - changed >= wait) return false;
  changed = now;
  return true;
}

// After the pane changed page by itself, the old slot and a kept draft are no guide to what a Return was meant for.
export function forgetRing(now: number) {
  ring = slot = undefined;
  changed = now;
}

// Intercepted Return never reaches Input.onSubmit, so use the stored draft.
export function onEnter(key: string, action: () => unknown) { enters.set(key, action); }
// During the dwell a Return was meant for what was there before, a button or a field, so it does nothing.
export function returnTarget(now: number, wait: number) {
  if (returnWaits(now, wait)) return "wait";
  return ringOnButton() ? "button" : enterAction();
}
export function enterAction() {
  if (ring !== undefined && inputs.has(ring)) return enters.get(ring);
  // A ring the frame no longer draws says nothing about focus, so only a screen with one field is a safe guess.
  if (ring !== undefined && buttons.has(ring)) return;
  const [only] = inputs;
  return inputs.size === 1 && only !== undefined ? enters.get(only) : undefined;
}

function focusOrder(node: unknown, keys: string[] = []) {
  if (Array.isArray(node)) for (const child of node) focusOrder(child, keys);
  else if (node && typeof node === "object") {
    const { type, props, children } = node as { type?: unknown; props?: { key?: unknown }; children?: unknown };
    if ((type === "Button" || type === "Input" || type === "Select") && typeof props?.key === "string") keys.push(props.key);
    focusOrder(children, keys);
  }
  return keys;
}

export function buttonKeys(node: unknown, keys = new Set<string>(), kind = "Button") {
  if (Array.isArray(node)) for (const child of node) buttonKeys(child, keys, kind);
  else if (node && typeof node === "object") {
    const { type, props, children } = node as { type?: unknown; props?: { key?: unknown }; children?: unknown };
    if (type === kind && typeof props?.key === "string") keys.add(props.key);
    buttonKeys(children, keys, kind);
  }
  return keys;
}
