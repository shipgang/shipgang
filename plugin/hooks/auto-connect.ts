import type { EngineInterface } from "claude-code";
import { autoCLIs, type AutoAction, type AutoPreview, type AutoRequest, type AutoResult, type AutoRow } from "../shared/auto-connect";

// Leave room for one read after a lost apply receipt within the host's 10s press.
const WRITE_MS = 5000;
const READ_MS = 3000;

async function request($: EngineInterface, input: AutoRequest): Promise<AutoResult | undefined> {
  try {
    const cwd = $.plugin.root;
    const out = await $.process.run(["node", cwd + "/dist/channel.mjs", "auto-connect"], {
      cwd, stdin: JSON.stringify(input), timeoutMs: input.op === "apply" ? WRITE_MS : READ_MS,
    });
    if (out.exitCode === 0 && !out.isStdoutTruncated) return JSON.parse(out.stdout);
  } catch { /* Transport errors can contain local file contents. */ }
}

const text = (value: unknown) => typeof value === "string" && !!value.trim();
function valid(row: AutoRow) {
  return row && autoCLIs.includes(row.cli) && text(row.name) && typeof row.activation === "string"
    && (row.path === undefined || text(row.path)) && (row.reason === undefined || text(row.reason))
    && (row.state === "blocked" || row.state === "unsupported"
      || ((row.state === "on" || row.state === "off" || row.state === "outdated") && text(row.path) && text(row.activation)));
}

export async function listSettings($: EngineInterface) {
  const result = await request($, { op: "list" });
  if (result?.op !== "list" || !Array.isArray(result.rows) || !result.rows.length || result.rows.length > autoCLIs.length
    || !result.rows.every(valid) || new Set(result.rows.map(r => r.cli)).size !== result.rows.length) return;
  return result.rows;
}

const NOTICE = "auto-connect-outdated";
// Rules name the helper of the install that wrote them, and the host may remove that install after an update.
// Check once per install and never fix it unasked: the file belongs to the user.
export async function noticeOutdated($: EngineInterface) {
  const install = $.plugin.root;
  if (await $.store.get(NOTICE) === install) return;
  const rows = (await listSettings($))?.filter(r => r.state === "outdated");
  if (!rows) return;
  await $.store.set(NOTICE, install);
  if (!rows.length) return;
  $.ui.toast(rows.length === 1
    ? "Auto-connect rule for " + rows[0]!.name + " is from an older ShipGang · update it with /shipgang setup " + rows[0]!.cli
    : "Auto-connect rules for " + rows.map(r => r.name).join(", ") + " are from an older ShipGang · update them with /shipgang setup");
}

export async function previewSetting($: EngineInterface, row: AutoRow, action: AutoAction) {
  const result = await request($, { op: "preview", cli: row.cli, action });
  if (result?.op !== "preview" || result.cli !== row.cli || result.action !== action || result.path !== row.path
    || !text(result.activation) || !text(result.token) || typeof result.creates !== "boolean"
    || typeof result.added !== "string" || typeof result.removed !== "string"
    || result.added === result.removed || (result.creates && action !== "enable")) return;
  // A replacement always needs separate Update consent, never an Enable or Disable click.
  if (action === "update" && (!result.added || !result.removed)) return;
  if ((action === "enable" && result.removed) || (action === "disable" && result.added)) return;
  return result;
}

export async function applySetting($: EngineInterface, preview: AutoPreview) {
  const { cli, action, token, path } = preview;
  const result = await request($, { op: "apply", cli, action, token });
  if (result?.op === "applied" && valid(result.row) && result.row.cli === cli && result.row.path === path
    && result.row.state === (action === "disable" ? "off" : "on") && (result.backup === undefined || text(result.backup))) {
    return result;
  }
  // Never replay a write. Even a fresh matching state can't prove who wrote it.
  const row = (await listSettings($))?.find(r => r.cli === cli && r.path === path);
  if (result?.op === "error") {
    return { op: "error" as const, row, stale: result.stale === true, unavailable: result.unavailable === true };
  }
  const recovery = !preview.creates && result?.op === "unconfirmed" && text(result.recovery) ? result.recovery : undefined;
  return { op: "unconfirmed" as const, row, recovery };
}
