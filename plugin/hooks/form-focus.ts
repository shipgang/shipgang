import type { EngineInterface } from "claude-code";
import { place } from "./activity";
import { PANE } from "./model";

// A click may leave the composer focused. The host retains the right to keep its draft.
export async function focusField($: EngineInterface, key: string) {
  try {
    if (!(await place($, true)).isPlaced) return;
    if ((await $.ui.focus({ requestId: PANE, key })).deny === undefined) return moveRing(key);
  } catch { /* A missing focus API also requires a click. */ }
  if (key.startsWith("role-brief:")) $.ui.toast("Click the task text to type");
}

let ring: string | undefined;
// The terminal keeps the ring at its place in the pane's order when a redraw changes the elements, and says
// nothing to ui.focus, so the ring is followed by place: by key, a new page would leave Return pressing nothing.
let slot: number | undefined;
let order: string[] = [];
let changed = -Infinity;
let buttons = new Set<string>();
let inputs = new Set<string>();
const enters = new Map<string, () => unknown>();

// Return in a field would clear the draft its handler keeps, and an autoFocus field takes the ring unseen,
// so Return presses only a drawn Button the ring is known to be on.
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

// A second or held Return was meant for what the redraw replaced. Each one restarts the wait, so a held key
// never gets through; a ring the person moved is theirs at once.
export function returnWaits(now: number, wait: number) {
  if (now - changed >= wait) return false;
  changed = now;
  return true;
}

// The screen's main action for Return in its field; it reads the stored draft, since Return never reaches onSubmit.
export function onEnter(key: string, action: () => unknown) { enters.set(key, action); }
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
