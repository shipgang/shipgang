import type { EngineInterface } from "claude-code";
import { channelBusy, channelHost, CODE, grants, startChange, updateGrant } from "./channel";

const USAGE = "Usage: /shipgang share <name> --interactive --app <app> [matching code]";

export async function channelCommand($: EngineInterface, args: string) {
  if (args === "channels") {
    try {
      if (!channelHost() && !channelBusy()) return "Interactive sharing off here. Check Settings → App access for new sessions.";
      const { alias, apps, local } = await grants($);
      if (local) return "@" + alias + " · all apps on your OS account · Settings → App access to change";
      return "@" + alias + " · " + (apps.join(", ") || "no apps yet") + " · /shipgang unshare <app> to revoke";
    } catch { return "Cannot confirm grants. Check /shipgang channels."; }
  }
  const words = args.split(/\s+/), host = channelHost();
  const [op, alias, mode, flag, app, code, extra] = words;
  if (op === "unshare" && alias && !mode) {
    const name = host && !host.local ? host.alias : undefined;
    if (!name) return "No app pairing here. Use Settings → App access.";
    return (await startChange($, { kind: "revoke", app: alias, alias: name })).message;
  }
  if (op !== "share" || mode !== "--interactive" || flag !== "--app" || !alias || !app || extra) return USAGE;
  // The code is the person's to compare if the app shows one; the request is the app's by name either way.
  const wanted = code?.toUpperCase();
  if (wanted !== undefined && !CODE.test(wanted)) return USAGE;
  try {
    const view = host && !host.local && host.alias === alias ? await grants($) : undefined;
    const request = view?.requests.find(r => r.app === app && (wanted === undefined || r.code === wanted));
    if (view && request) return (await updateGrant($, view, { kind: "allow", request })).message;
  } catch { return "Cannot confirm grants. Check /shipgang channels."; }
  const listening = await startChange($, { kind: "listen", alias });
  if (!listening.ok) return listening.message;
  return "Listening as @" + alias + " for 5 minutes. Start pairing in " + app + " again, then run this command again.";
}
