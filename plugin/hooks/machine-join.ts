// The join form's presses: a line, an invite, or a relay found on Tailscale.
import type { EngineInterface } from "claude-code";
import { findRelays, joinInvite, joinLine } from "../contacts/hooks/relay";
import { INVITE_PREFIX } from "../contacts/hooks/invite";
import { act } from "./machine-act";
import { ctx, page } from "./machine-state";

export function join($: EngineInterface) {
  if (page.joining) return;
  const { here, relay } = ctx;
  const [address, code, pin] = (page.address + " " + page.code).trim().replace(/^\/shipgang\s+join\s+/, "").split(/\s+/);
  const invite = address?.startsWith(INVITE_PREFIX);
  if (!address || (!code && !invite)) return act($, { joinError: "Paste the whole line from your first machine." });
  return act($, { joining: true, joinError: undefined }, async () => {
    const done = await (invite ? joinInvite($, here, relay, address, code) : joinLine($, here, relay, address, code!, pin)).finally(() => { page.joining = false; });
    // Waiting for Accept shows on the page this form came from, with the code both screens show.
    if (done.ok || done.pending) Object.assign(page, { joinForm: false, address: "", code: "", picked: false, copied: false, found: undefined });
    else page.joinError = done.say;
  }, () => !page.joined || page.reach === "removed" ? "" : page.local?.rows[0] ? "share:" + page.local.rows[0].id : "leave");
}

export function find($: EngineInterface) {
  if (page.finding) return;
  return act($, { finding: true, found: undefined }, async () => {
    page.found = await findRelays($).finally(() => { page.finding = false; });
  });
}
