import type { EngineInterface } from "claude-code";
import { askingHere, hosting, relayHere, type Asking, type Hosting, type InviteInfo } from "../contacts/hooks/relay-host";
import type { Terminal } from "../contacts/hooks/main";
import { openAsk } from "../contacts/hooks/membership";
import { sessionsHere, setShared, setStartsShared, sharedOn, startsShared, type SessionHere } from "../contacts/hooks/share";
import { joined, machinesOf, type Failure, type Found, type Joined, type Machine } from "../contacts/hooks/relay";

const REFRESH_MS = 4000;
type Reach = "ok" | "removed" | Failure;
export type Page = {
  joined?: Joined; machines?: (Machine & { sessions?: string[] })[]; reach?: Reach; host: boolean; now: number; leaving?: boolean;
  confirm?: string; rename?: string; renameError?: string; add?: { line: string; until: number }; addError?: string; copied?: boolean; notice?: string;
  local?: { rows: SessionHere[]; defaultOn: boolean }; more?: boolean; picked?: boolean;
  joinForm?: boolean; hosting?: boolean; failed?: string; ssh?: string; sshing?: boolean; sshSaid?: string;
  service: Hosting; stopping?: boolean; asking?: Asking[]; invite?: InviteInfo; card?: boolean; inviting?: boolean;
  address: string; code: string; joinError?: string; joining?: boolean; found?: Found[] | string; finding?: boolean;
};
export const page: Page = { service: { state: "off", stopped: false, previous: false }, host: false, now: 0, address: "", code: "" };
export let ctx: Terminal;
export function initMachines(session: Terminal) { ctx = session; }

export async function prepareMachines($: EngineInterface) {
  Object.assign(page, { joinForm: false, more: false, copied: false, confirm: undefined, rename: undefined, renameError: undefined,
    add: undefined, card: false, addError: undefined, notice: undefined, joinError: undefined, failed: undefined, sshSaid: undefined });
  const j = await joined($).catch(() => undefined);
  if (j?.base !== page.joined?.base || j?.key !== page.joined?.key) Object.assign(page, { machines: undefined, reach: undefined, host: false });
  page.joined = j;
  if (j) await refreshShares($);
  void redraw($, true);
}

async function refreshShares($: EngineInterface) {
  const [rows, defaultOn] = await Promise.all([sessionsHere($, ctx.here), startsShared($)]);
  page.local = { rows, defaultOn };
  $.ui.invalidate("ui.render");
}

export async function toggleShare($: EngineInterface, key: string) {
  const local = page.local;
  if (!local) return;
  const { here, relay } = ctx;
  const row = local.rows.find(s => "share:" + s.id === key);
  if (!row && key !== "share-new") return;
  const on = !(row ? row.shared : local.defaultOn);
  page.failed = undefined;
  if (row) row.shared = on;
  else local.defaultOn = on;
  $.ui.invalidate("ui.render");
  try {
    if (row) await setShared($, here, relay, row.id, on);
    else await setStartsShared($, on);
  } catch {
    page.failed = key;
  }
  await refreshShares($);
  const stored = row ? page.local?.rows.find(s => s.id === row.id)?.shared : page.local?.defaultOn;
  if (stored !== on) page.failed = key;
  $.ui.invalidate("ui.render");
}

async function refreshHost($: EngineInterface, { here, lock, relay }: Terminal) {
  if (lock.locked) return;
  const state = await hosting($, here, relay);
  if (state.state === "error" && page.notice === state.say) page.notice = undefined;
  page.service = state;
  $.ui.invalidate("ui.render");
}

async function load($: EngineInterface, { here, lock, relay }: Terminal, probe: boolean) {
  const was = await joined($);
  if (!was) return Object.assign(page, { joined: undefined, machines: undefined, reach: undefined, host: false });
  const [got] = await Promise.all([machinesOf($, was), refreshShares($)]);
  const j = await joined($);
  if (!j || j.key !== was.key || j.base !== was.base) return;
  // A contact turn may not read the relay’s state outside the project.
  if (probe && !lock.locked) page.host = await relayHere($, j).catch(() => false);
  page.joined = j;
  if (got === "removed") relay.removed = true;
  else if (Array.isArray(got)) relay.removed = false;
  page.reach = Array.isArray(got) ? "ok" : got;
  if (!Array.isArray(got)) { page.machines = undefined; return; }
  const others = got.filter(m => m.machine !== j.machine);
  const names = new Map((others.some(m => m.terminals) ? await sharedOn($, here, j, relay) : []).map(m => [m.machine, m.sessions]));
  page.machines = others.sort((a, b) => Number(!a.terminals) - Number(!b.terminals) || a.machine.localeCompare(b.machine))
    .map(m => ({ ...m, sessions: names.get(m.machine) }));
}

let drawing: Promise<void> | undefined;
let queued: boolean | undefined;
// One redraw at a time: an older one that ends late would otherwise replace what a newer one showed.
export function redraw($: EngineInterface, probe = false): Promise<void> {
  if (drawing) { queued = !!queued || probe; return drawing; }
  drawing = (async () => {
    try {
      for (let next: boolean | undefined = probe; next !== undefined; next = queued, queued = undefined) {
        page.now = await $.clock.now();
        await Promise.allSettled([refreshHost($, ctx), load($, ctx, next), openAsk($).then(a => { ctx.relay.knocking = a; }), askingHere($).then(a => { page.asking = a?.asking; page.invite = a?.invite; })]);
        $.ui.invalidate("ui.render");
      }
    } finally { drawing = undefined; }
  })();
  return drawing;
}

export async function refreshMachines($: EngineInterface) {
  if (!page.hosting && !page.stopping && !page.joining && await $.clock.now() - page.now >= REFRESH_MS) await redraw($, !page.now);
}
