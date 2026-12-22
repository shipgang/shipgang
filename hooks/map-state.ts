import { atom, read, update, type EngineInterface } from "claude-code";
import type { MapUI, View } from "../types";

const ui = atom({ plugin: "shipgang", key: "mapUI" } as const, {} as MapUI, { shape: "map-1" });
export function getMapUI($: EngineInterface) { return read($, ui); }
export async function mapChange($: EngineInterface, patch: Partial<MapUI>) {
  await update($, ui, state => ({ ...state, confirm: undefined, ...patch }));
}

const MAX_RECEIPTS = 64;
export async function stopReceipt($: EngineInterface, key: string, text?: string) {
  await update($, ui, state => {
    const keep = Object.entries(state.receipts ?? {}).filter(([id]) => id !== key).slice(1 - MAX_RECEIPTS);
    if (text) keep.push([key, text]);
    return { ...state, confirm: state.selected === key ? undefined : state.confirm, receipts: Object.fromEntries(keep) };
  });
}

export async function validateStop($: EngineInterface, view: View) {
  const current = await getMapUI($);
  if (current.confirm && !view.graph?.native?.some(m => m.key === current.selected && m.stop?.stamp === current.confirm)) {
    await update($, ui, state => state.confirm === current.confirm ? { ...state, confirm: undefined } : state);
  }
}
