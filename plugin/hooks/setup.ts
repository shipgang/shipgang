import type { EngineInterface } from "claude-code";
import { autoCLIs, type AutoCLI } from "../shared/auto-connect";
import { listSettings } from "./auto-connect";
import { readWithDeadline } from "./deadline";
import { matchingRunning, sessionTag } from "./running";
import { detected, loadPeers, location, settingsView } from "./peers";

const SUBMIT_MS = 1800;
let preparing = false;
let pending = false;
let submitted: string | undefined;

export async function findSetupPeers($: EngineInterface, token: string, cli?: AutoCLI) {
  if ((await location($)).settings !== token) return;
  const nav = await settingsView($, token, undefined, cli ?? "");
  if (nav.page === "peers" && !nav.settings) await loadPeers($);
}

async function observations($: EngineInterface, cli?: AutoCLI) {
  const [rules, scan] = await Promise.all([listSettings($), cli === "claude" ? undefined : detected($)]);
  const sessions = matchingRunning(scan?.running, "");
  // Only closed enums and counts may cross into a model turn, never peer labels or file contents.
  return autoCLIs.filter(id => !cli || id === cli).map(id => {
    const rule = rules?.find(r => r.cli === id)?.state ?? "unknown";
    if (id === "claude") return { cli: id, rule, discovery: "native Claude sessions not counted" };
    const tags = sessions.filter(row => row.cli === id).map(sessionTag);
    if (!tags.length && scan?.scanIssue) return { cli: id, rule, discovery: "unknown" };
    const counts: Record<string, number> = {};
    for (const tag of tags) counts[tag] = (counts[tag] ?? 0) + 1;
    return { cli: id, rule, partial: !!scan?.scanIssue, counts };
  });
}

export async function askSetup($: EngineInterface, token: string, cli?: AutoCLI, outdated = false) {
  if (preparing || pending || submitted === token) { $.ui.toast("Check Claude for the setup request"); return; }
  preparing = true;
  try {
    if ((await location($)).settings !== token) return;
    $.ui.toast("Checking local setup…");
    const facts = await observations($, cli);
    if ((await location($)).settings !== token) return;
    const screen = !cli ? "Setup list is open. If the receiving CLI isn't clear, ask only which CLI."
      : outdated ? "Setup shows Update and Disable for " + cli + "."
      : "The setup pane is open on " + cli + ". The next button here is **Find " + cli + " sessions**. Peers exits setup; don't suggest it first.";
    const text = "Use shipgang:live-chat and its references/setup.md for /shipgang setup advice. "
      + "Reply in the user's language in at most two short sentences: known state and the next click. " + screen
      + " Only the user selects a session. Manual means Pair by copy. For a direct route, review the target before Send invitation. Never resend when unsure. "
      + "No actions except loading the skill and its guide. Don't change settings, run commands, approve tools or contact peers.\n" + JSON.stringify(facts);
    submitted = token;
    // The host may wait for idle beyond the press deadline, even after navigation.
    pending = true;
    const receipt = $.prompt.submit({ text }).then(result => {
      pending = false;
      if (result.drop !== undefined) submitted = undefined;
      return result;
    });
    const result = await readWithDeadline($, receipt, SUBMIT_MS).catch(() => undefined);
    $.ui.toast(!result ? "Request unconfirmed · check Claude, don’t resend" : result.drop !== undefined
      ? "Claude declined the setup request" : "Setup help requested · see Claude");
  } finally { preparing = false; }
}
