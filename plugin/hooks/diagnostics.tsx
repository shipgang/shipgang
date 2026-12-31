import { atom, read, update, type EngineInterface, type RenderInput } from "claude-code";
import type { Diagnostics, ReadIssue, View } from "../types";
import { availability } from "../shared/vendors";
import { nodeProblem } from "../shared/helper-exit";
import { lastSnapshot, refresh } from "./activity";
import { ink, panel, spacious } from "./appearance";
import { permissionLines } from "./composer";
import { inventory } from "./inventory";
import { duration } from "./model";
import { location, navigate } from "./peers";
import { getView } from "./state";

const screen = atom({ plugin: "shipgang", key: "diagnostics" } as const, null as Diagnostics | null, { shape: "diagnostics-1" });
const SECOND = 1000;
const SHORT = 5;
const MIN_WIDTH = 24;
const FULL_BACK = 32;
const INSET = 4;
const VERSION_MS = 2000;
const labels: Record<ReadIssue, string> = {
  unsupported: "Unsupported protocol", invalid: "Invalid response", timeout: "Read timed out",
  waiting: "Previous read pending", unavailable: "ShipGang unavailable",
};

export function diagnostics($: EngineInterface) { return read($, screen); }
export async function showDiagnostics($: EngineInterface, open: boolean) {
  const next = open ? { page: 0, token: crypto.randomUUID() } : null;
  await update($, screen, () => next);
  if (!next) return;
  // The server's own refusal goes to its log, which the pane cannot show.
  const run = await $.process.run(["node", "-p", "process.versions.node"], { cwd: $.plugin.root, timeoutMs: VERSION_MS }).catch(() => undefined);
  const node = run?.exitCode === 0 && /^\d+\.\d+\.\d+$/.test(run.stdout.trim()) ? nodeProblem(run.stdout.trim()) : undefined;
  if (node) await update($, screen, now => now?.token === next.token ? { ...now, node } : now);
}

async function check($: EngineInterface, ui: Diagnostics, server: string) {
  if (ui.status === "checking" || (await getView($)).manager?.server !== server) return;
  const token = crypto.randomUUID();
  const changed = await update($, screen, now => now?.token === ui.token ? { page: 0, token, server, status: "checking" as const } : now);
  if (changed?.token !== token) return;
  const checks = await inventory($).catch(() => undefined);
  await update($, screen, now => now?.token === token ? { ...now, checks, status: checks ? undefined : "failed" as const } : now);
}

type Pane = RenderInput<"Pane">;
export function recovery($: EngineInterface, e: Pane, notice?: string) {
  const { Button, Box, Text } = $.ui.resolve(e);
  return <Box flexDirection="column">
    {notice && <Text color="warning" maxLines={2}>{notice}</Text>}
    <Box gap={2}>
      <Button plain key="diagnostics" onPress={() => showDiagnostics($, true)}>Diagnostics</Button>
      <Button plain key="retry-list" onPress={() => refresh($)}>Retry</Button>
    </Box>
  </Box>;
}

export async function report($: EngineInterface, e: Pane, view: View, ui: Diagnostics) {
  const { Box, Text, Button } = $.ui.resolve(e);
  const { bodyColumns, placement, scroll } = e.props;
  const rows = scroll.bodyRows - (placement === "dock" && scroll.bodyRows > SHORT ? 2 : 1);
  const settings = (await location($)).fromSettings;
  const back = <Button plain key="diagnostics-back" onPress={async () => {
    await showDiagnostics($, false);
    if (settings) await navigate($, { page: "settings", peer: "" });
  }}>{bodyColumns < FULL_BACK ? "‹" : settings ? "‹ Settings" : "‹ Sessions"}</Button>;
  if (bodyColumns < MIN_WIDTH || rows < 3) return <Box gap={1}>{back}<Text>Enlarge pane</Text></Box>;
  const framed = spacious(e);
  const width = bodyColumns - (framed ? INSET : 0);
  const size = rows - (framed ? INSET : 2);
  const issue = view.issue ?? (view.notice ? "unavailable" : undefined);
  const server = view.manager?.server;
  const last = lastSnapshot();
  const age = last && duration(Math.max(0, Math.floor(((await $.clock.now()) - last.at) / SECOND)));
  const same = server && server === ui.server;
  const lines = [
    ...(ui.node ? [ui.node] : []),
    ...(same && ui.status ? [ui.status === "checking" ? "Checking PATH…" : "CLI check unavailable"] : []),
    ...(same && ui.checks ? ["PATH only · login not checked", ...ui.checks.map(c => c.agent.padEnd("opencode ".length) + availability[c.status])] : []),
    ...(issue ? [last ? "Last known: " + last.count + " · " + age + " ago" : "No successful read",
      issue === "waiting" ? "Wait for the host read." : "Retry the read first."]
      : [view.rows.length + " open · intent-v1", server ? "Manager: manager-v1" : "Manager unavailable"]),
    "/reload-plugins updates UI only.",
    "Finish active work first. Reconnecting in /mcp drops sessions.",
  ].flatMap(s => permissionLines(s, width, true));
  const pages = Math.ceil(lines.length / size);
  const page = Math.min(ui.page, pages - 1);
  const more = async () => { await update($, screen, now => now?.token === ui.token ? { ...now, page: (page + 1) % pages } : now); };
  return <Box flexDirection="column" {...(framed ? panel : {})} borderColor={issue ? "warning" : ink.focus}>
    <Text bold color={issue ? "warning" : ink.running}>{issue ? labels[issue] : "ShipGang connected"}</Text>
    {lines.slice(page * size, (page + 1) * size).map(line => <Text wrap="truncate-end">{line}</Text>)}
    <Box gap={1}>
      {back}<Button plain key="retry-list" onPress={() => refresh($)}>Retry</Button>
      {server && (!same || ui.status !== "checking") && <Button plain key="check-clis" onPress={() => check($, ui, server)}>CLIs</Button>}
      {pages > 1 && <Button plain key="diagnostics-more" onPress={more}>{page + 1}/{pages} ›</Button>}
    </Box>
  </Box>;
}
