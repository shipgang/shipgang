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
let buttons = new Set<string>();
let inputs = new Set<string>();
const enters = new Map<string, () => unknown>();

// Return in a field would clear the draft its handler keeps, and an autoFocus field takes the ring unseen,
// so Return presses only a drawn Button the ring is known to be on.
export function ringOnButton() { return ring !== undefined && buttons.has(ring); }
export function focusedButton() { return ringOnButton() ? ring : undefined; }
export function moveRing(element: string | undefined) { ring = element; }
export function drawn<T>(tree: T): T {
  buttons = buttonKeys(tree);
  inputs = buttonKeys(tree, new Set(), "Input");
  // A focus that left the frame says nothing about a button drawn later under the same key.
  if (ring !== undefined && !buttons.has(ring) && !inputs.has(ring)) ring = undefined;
  for (const key of enters.keys()) if (!inputs.has(key)) enters.delete(key);
  return tree;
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

export function buttonKeys(node: unknown, keys = new Set<string>(), kind = "Button") {
  if (Array.isArray(node)) for (const child of node) buttonKeys(child, keys, kind);
  else if (node && typeof node === "object") {
    const { type, props, children } = node as { type?: unknown; props?: { key?: unknown }; children?: unknown };
    if (type === kind && typeof props?.key === "string") keys.add(props.key);
    buttonKeys(children, keys, kind);
  }
  return keys;
}
