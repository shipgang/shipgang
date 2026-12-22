import type { EngineInterface, RenderInput } from "claude-code";
import type { Navigation } from "../types";
import { managerSnapshot, refresh } from "./activity";
import { ink, paneGrid, spacious } from "./appearance";
import { openApps } from "./apps";
import { openSettings } from "./auto-settings";
import { getManager } from "./controls";
import { showDiagnostics } from "./diagnostics";
import { startForm } from "./launch";
import { mapChange } from "./map-state";
import { location, navigate } from "./peers";
import { searchPeers } from "./peer-pane";
import { revise } from "./planner";
import { selectedId } from "./state";
import { boardPage } from "./team-goal";
import { editable } from "./access";

type Pane = RenderInput<"Pane">;
type Page = Navigation["page"];
type Alerts = { attention: number; reviews?: number };
const INLINE_ROWS = 5;
const MIN_HEADER = 24;

export async function switchPage($: EngineInterface, page: Page, terminal = false) {
  if (page === "team") return boardPage($);
  await mapChange($, { menu: false, detail: false, list: false });
  await navigate($, { page, peer: "", filter: "" });
  if (page === "peers") return searchPeers($, terminal);
  if (page === "map") await revise($, { open: false, offer: undefined });
  if (page !== "settings") await refresh($);
}

async function defaults($: EngineInterface) {
  const ui = await getManager($);
  if (ui.busy || ui.selected || ui.page !== "list" || await selectedId($)) {
    $.ui.toast("Return to the Sessions list before editing launch defaults");
    return;
  }
  const snapshot = await managerSnapshot($).catch(() => undefined);
  if ((await location($)).page !== "settings") return;
  const entry = snapshot?.manager.catalog.find(editable);
  if (!entry || !snapshot) {
    $.ui.toast("Launch defaults unavailable · check ShipGang and access profiles");
    return;
  }
  await showDiagnostics($, false);
  await navigate($, { page: "agents", peer: "" });
  await startForm($, snapshot.manager, entry, true);
}

export function preferences($: EngineInterface, e: Pane, terminal: boolean) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const roomy = spacious(e);
  const option = (key: string, label: string, help: string, open: () => Promise<void>) =>
    <Box key={"option:" + key} flexDirection="column" marginBottom={roomy ? 1 : 0}>
      <Button plain key={key} onPress={async () => {
        if ((await location($)).page === "settings") await open();
      }}><Text color={ink.focus} bold>{label} ›</Text></Button>
      {roomy && <Text dimColor>{help}</Text>}
    </Box>;
  const connection = async (apps: boolean) => {
    await navigate($, { page: "peers", peer: "", filter: "" });
    if (apps) await openApps($);
    else await openSettings($);
  };
  return <Box flexDirection="column" paddingX={paneGrid(e).inset}>
    {terminal && option("settings-rules", "Auto-connect rules", "Review how a CLI accepts invitations.", () => connection(false))}
    {terminal && option("settings-apps", "App access", "Pair an app or review local sharing.", () => connection(true))}
    {option("settings-defaults", "Launch defaults", "Choose access for new agents.", () => defaults($))}
    {option("settings-health", "Diagnostics", "Check ShipGang or installed CLIs.", async () => {
      await showDiagnostics($, true);
      await switchPage($, "agents");
    })}
    {!terminal && <Text dimColor>Use the terminal for connection settings.</Text>}
  </Box>;
}

type Tab = { key: string; text: string; active?: boolean; open?: () => Promise<void>; alert?: boolean };

export function navigation($: EngineInterface, e: Pane, nav: Navigation, alerts: Alerts, waiting: number,
  terminal: boolean, askList?: () => Promise<void>) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const { page, board } = nav;
  const { bodyColumns, placement, scroll } = e.props;
  const padding = paneGrid(e).inset;
  const width = bodyColumns - padding * 2;
  const plan = page === "team" && !board;
  const terminals = page === "peers";
  const secondary = terminals || page === "agents" && !askList;
  const alert = !!alerts.attention || !!alerts.reviews;
  const tab = (key: Page, label: string, active: boolean): Tab => ({ key, text: (active ? "› " : "") + label, active,
    open: active ? undefined : () => switchPage($, key, terminal) });
  const sessions = tab("agents", "Sessions", page === "agents");
  const team = tab("team", "Board", page === "team" && !plan);
  if (plan) team.key = "board-shortcut";
  const settings = tab("settings", "Settings", page === "settings");
  team.alert = alert;
  const tabs: Tab[] = [sessions];
  if (waiting) tabs.push({ key: "session-asks", text: waiting + (askList ? waiting === 1 ? " ask" : " asks" : " waiting"),
    alert: true, open: askList });
  tabs.push(team, settings);
  if (secondary) {
    const peers = tab("peers", "Terminals", terminals);
    if (terminals && (nav.settings || nav.setupCli || nav.apps || nav.inspect || nav.peer || nav.live)) {
      peers.open = () => switchPage($, "peers", terminal);
    }
    tabs.push(peers);
  }
  if (page === "map") tabs.push({ key: "map", text: "›Map", active: true });
  if (plan) tabs.push({ key: "map", text: "Map", open: () => switchPage($, "map") });
  if (alerts.reviews) team.text += " " + alerts.reviews + (alerts.reviews === 1 ? " review" : " reviews");
  if (alerts.attention) team.text += "!";
  const length = () => tabs.reduce((n, t) => n + t.text.length, 0);
  const crowded = () => length() + tabs.length - 1 > width;
  if (crowded() && alert) team.text = (team.active ? "› " : "") + "Board!";
  if (crowded() && waiting) {
    tabs.splice(1, 1);
    sessions.text += "!";
    sessions.alert = true;
    if (askList) sessions.open = askList;
  }
  if (crowded()) for (const t of tabs) t.text = t.text.replace("› ", "›").replace("Terminals", "CLI");
  if (crowded()) settings.text = settings.active ? "›Setup" : "Setup";
  if (crowded()) sessions.text = sessions.text.replace("Sessions", "Home");
  if (crowded() && width < MIN_HEADER) tabs.splice(1);
  const gap = length() + (tabs.length - 1) * 2 <= width ? 2 : 1;
  return <Box paddingX={padding} gap={gap} marginBottom={placement === "dock" && scroll.bodyRows > INLINE_ROWS ? 1 : 0}>
    {tabs.map(t => t.open ? <Button plain key={t.key} onPress={t.open}>
      <Text bold={t.active || t.alert} color={t.alert ? "warning" : t.active ? ink.accent : ink.focus}>{t.text}</Text>
    </Button> : <Text key={t.key} bold color={t.alert ? "warning" : ink.accent}>{t.text}</Text>)}
  </Box>;
}
