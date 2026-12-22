import type { Register } from "claude-code";
import { ink } from "./appearance";
import { navigation, preferences, switchPage } from "./navigation";
import { openAsks, resetSessions, scheduleDiscovery, sessionListVisible, sessionScroll } from "./dashboard";
import { isAsk } from "./session-list";
import { mapPage } from "./team-map";
import { DRAFT_ONLY_ROWS, observeLayout } from "./map-layout";
import { getMapUI, mapChange } from "./map-state";
import { getPlan, resetPlanner, revise, suggest } from "./planner";
import { leaveAgentPermission, leaveTeamPermission, leavePermission, recoverStops } from "./permission-state";
import { nativeGuards } from "./native";
import { channelCommand, channelHooks, endChannel, scheduleLocal, shareRelay, stopHere } from "./channel";
import { endShare, sharing } from "./sharing";
import { loadPeers, location, navigate } from "./peers";
import { endConnections } from "./connections";
import { openLive, resetLive } from "./live-chat";
import { openSettings, resetSettings } from "./auto-settings";
import { autoCLIs } from "../shared/auto-connect";
import { noticeOutdated } from "./auto-connect";
import { peersPage, searchPeers } from "./peer-pane";
import { open, watch } from "./activity";
import { boardPage, planning } from "./team-goal";
import { proposalHooks } from "./proposal";
import { reportHooks, resetReports } from "./reports";
import { focusField } from "./form-focus";
import { enterTeam, teamPage } from "./team";
import { resumeNotifications, stopNotifications, teamAlert } from "./team-state";
import { showDiagnostics } from "./diagnostics";
import { agentsPage } from "./agents";
import { getView, recoverDeliveries } from "./state";
import { changeManager, getManager } from "./controls";
import { active, PANE } from "./model";

let interactive = false;
let localTerminal = false;
let ownsCommand = true;
const ARGS = "[setup [cli] | map | suggest | peers | live | share <alias> | channels | unshare [app]]";
const INLINE_ROWS = 5;
export const register: Register = on => {
  nativeGuards(on);
  proposalHooks(on);
  channelHooks(on);
  reportHooks(on);
  on("session.start", async ($, e, next) => {
    resetSettings();
    resetSessions();
    interactive = e.isInteractive;
    localTerminal = interactive && e.surface === "terminal";
    if (interactive) {
      await mapChange($, { menu: false, detail: false, list: false });
      await resetPlanner($);
      await recoverDeliveries($);
      await endConnections($);
      await resetLive($);
      await recoverStops($);
      await showDiagnostics($, false);
      await resumeNotifications($);
      const form = await getManager($);
      if (form.busy) await changeManager($, { busy: "", confirm: "", notice: "Reloaded · check Sessions before retrying" });
      else if (form.page === "new" && form.confirm) await changeManager($, { confirm: "" });
    }
    ownsCommand = false;
    try {
      await $.command.register({ name: "shipgang", immediate: true, description: "Message ACP agents and local Claude sessions", argumentHint: ARGS });
      ownsCommand = true;
    } catch (error) {
      const commands = await $.command.list().catch(() => []);
      if (!commands.some(c => c.name === "shipgang" && (c.source !== "plugin" || c.plugin !== "shipgang"))) throw error;
      if (interactive) $.ui.toast("/shipgang is already in use. Rename or disable the conflicting command and reload plugins.");
    }
    if (interactive && ((await $.ui.panes()).some(p => p.id === PANE) || (await getView($)).rows.some(active))) watch($);
    const result = await next(e);
    if (localTerminal) {
      scheduleLocal($);
      noticeOutdated($).catch(() => {});
    }
    return result;
  });
  on("classic.SessionStart", async ($, e, next) => {
    const result = await next(e);
    if (localTerminal && (e.source === "clear" || e.source === "resume" || e.source === "fork")) {
      resetSessions();
      await endConnections($);
      scheduleLocal($, e.session_id);
    }
    return result;
  });

  // The terminal clears an Input on Return even when its handler keeps the draft.
  on("ui.key", { component: "Pane", requestId: "shipgang", key: "return" }, (_, e, next) =>
    e.shift || e.meta || e.ctrl ? next(e) : {});

  on("ui.scroll", { requestId: PANE }, async ($, e, next) => {
    if (e.origin.kind === "person" && await sessionScroll($, e.by)) return {};
    return next(e);
  });

  on("session.end", async ($, e, next) => {
    resetSettings();
    resetSessions();
    resetReports();
    leavePermission();
    if (e.reason !== "clear") stopNotifications();
    await Promise.all([endConnections($), endShare($), endChannel($).catch(() => false)]);
    return next(e);
  });

  on("tool.offer", { tool: "mcp__plugin_shipgang_shipgang__agent_panel" }, () => ({ isOffered: false }))
    .catch(() => ({ isOffered: false }));

  on("tool.call", { tool: "mcp__plugin_shipgang_shipgang__agent_panel" }, () => ({
    deny: "Reserved for the terminal pane. Use agent_send or agent_reply.",
  })).catch(() => ({ deny: "Terminal pane guard failed" }));

  on("tool.offer", { tool: "mcp__plugin_shipgang_shipgang__agent_manage" }, () => ({ isOffered: false }))
    .catch(() => ({ isOffered: false }));

  on("tool.call", { tool: /^mcp__plugin_shipgang_shipgang__agent_manage$/ }, () => ({
    deny: "Reserved for the terminal pane.",
  })).catch(() => ({ deny: "Terminal pane guard failed" }));

  on("tool.offer", { tool: /^mcp__plugin_shipgang_shipgang__team_(control|view|status)$/ }, () => ({ isOffered: false }))
    .catch(() => ({ isOffered: false }));
  on("tool.call", { tool: /^mcp__plugin_shipgang_shipgang__team_(control|view|status)$/ }, () => ({
    deny: "Reserved for the terminal pane. Use team_read, team_change or team_wait.",
  })).catch(() => ({ deny: "Terminal Team guard failed" }));

  // Before approval the agent is still idle, so the first tick would stop watching.
  on("tool.run", { tool: "mcp__plugin_shipgang_shipgang__agent_send" }, ($, e, next) => {
    if (interactive) watch($);
    return next(e);
  });

  on("command.run", { command: "shipgang" }, async ($, e, next) => {
    if (!ownsCommand) return next(e);
    const args = e.args.trim();
    if (args === "channels" || /^(?:unshare|share)(?:\s|$)/.test(args)) {
      if (!interactive || e.origin.kind !== "composer") return { text: "Use the interactive terminal to change sharing." };
      if (args === "channels" || /^unshare\s/.test(args) || args.includes("--interactive")) {
        const text = await channelCommand($, args);
        if (args !== "channels") $.ui.invalidate("ui.render");
        return { text, isTextDisplayOnly: true };
      }
      const alias = args === "unshare" ? undefined : args.replace(/^share\s*/, "");
      if (alias !== undefined) return { text: await shareRelay(() => sharing($, alias)), isTextDisplayOnly: true };
      const channel = await stopHere($).catch(() => undefined);
      $.ui.invalidate("ui.render");
      const prefix = channel ? "Interactive sharing off. " : channel === undefined ? "Channel shutdown unconfirmed. " : "";
      return { text: prefix + await sharing($, alias), isTextDisplayOnly: true };
    }
    if (args === "map" || args === "suggest") {
      await mapChange($, { menu: false, detail: false, list: false });
      await navigate($, { page: args === "suggest" ? "team" : "map", board: false, peer: "" });
      await revise($, { open: args === "suggest", inventory: false, offer: undefined });
      const placed = await open($, e.origin.kind === "composer");
      if (placed && args === "suggest") {
        const p = await getPlan($);
        if (e.origin.kind === "composer" && !p.slots && !p.request && !p.proposal && !p.uncertain) await focusField($, "map-goal");
        if (!p.uncertain) await suggest($);
        return { text: "Team planner opened.", isTextDisplayOnly: true };
      }
      return { text: placed ? "Team map opened." : "Pane waiting for space.", isTextDisplayOnly: true };
    }
    if (/^setup(?:\s|$)/.test(args)) {
      if (!localTerminal || e.origin.kind !== "composer") {
        return { text: "Type /shipgang setup in your Claude Code terminal.", isTextDisplayOnly: true };
      }
      const name = args.slice("setup".length).trim().toLowerCase();
      const cli = autoCLIs.find(id => id === name);
      if (name && !cli) return { text: "Usage: /shipgang setup [" + autoCLIs.join(" | ") + "]", isTextDisplayOnly: true };
      await navigate($, { page: "peers", peer: "", filter: "" });
      const [, placed] = await Promise.all([openSettings($, undefined, cli), open($, true)]);
      return { text: placed ? "Setup opened. No changes or invitations sent." : "Setup waiting for pane space.", isTextDisplayOnly: true };
    }
    if (args === "live" && localTerminal) {
      await openLive($, e.origin.kind === "composer");
      const placed = await open($, e.origin.kind === "composer");
      return { text: placed ? "Live sessions opened." : "Pane waiting for space.", isTextDisplayOnly: true };
    }
    const peers = args === "peers";
    if (args && !peers) return { text: "Usage: /shipgang " + ARGS, isTextDisplayOnly: true };
    const last = await location($);
    const resumeBoard = !peers && last.page === "team" && last.board;
    if (!resumeBoard) await navigate($, { page: peers ? "peers" : "agents", peer: "" });
    const placed = await open($, e.origin.kind === "composer");
    if (peers && placed && localTerminal && e.origin.kind === "composer") await searchPeers($, true);
    else if (peers) await loadPeers($, localTerminal);
    else if (resumeBoard) await enterTeam($);
    else if (placed && localTerminal && e.origin.kind === "composer") scheduleDiscovery($);
    return { text: placed ? "ShipGang opened." : "Pane waiting for space.", isTextDisplayOnly: true };
  });

  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    const { rows, shown } = await getView($);
    const live = rows.filter(active);
    if (shown || e.props.hasSurvey || e.props.view.agentId) return next(e);
    const { unread, attention = 0 } = await teamAlert($);
    if (!live.length && !unread && !attention) return next(e);
    const { Box, Button, Text } = $.ui.resolve(e);
    const waiting = live.filter(r => r.status === "needs_input").length;
    // Commands and permission details belong only in the pane the user opened.
    const summary = live.map(r => r.agent + (r.status === "needs_input" ? " needs input" : " running")
      + (live.length === 1 && r.label ? " · " + r.label : "")).join("  ·  ");
    return <Box>
      {(attention > 0 || unread > 0) && <Button plain key="team-inbox" onPress={async () => {
        await navigate($, { page: "team", board: true, peer: "" });
        await open($);
        await enterTeam($, true);
      }}><Text bold color="warning">Team · {attention ? attention + " need attention" : unread + " unread"}  </Text></Button>}
      {live.length > 0 && <Button plain key="open" onPress={async () => { await navigate($, { page: "agents", peer: "" }); await open($); }}>/shipgang</Button>}
      <Text wrap="truncate-end" color={waiting ? "warning" : ink.running}>  {summary}</Text>
    </Box>;
  });

  on("ui.render", { component: "Pane", requestId: "shipgang" }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e);
    const nav = await location($);
    const { page, board } = nav;
    const terminal = interactive && e.surface === "terminal";
    const plan = page === "team" && !board;
    if (page !== "agents") leaveAgentPermission();
    if (page !== "team" || plan) leaveTeamPermission();
    const layout = observeLayout(e, page === "map" ? "map" : plan ? "plan" : "");
    const [alerts, view] = await Promise.all([teamAlert($), getView($)]);
    const list = page === "agents" && await sessionListVisible($, view);
    const waiting = view.rows.filter(list ? isAsk : r => r.status === "needs_input" && r.origin !== "team").length;
    if ((plan || page === "map") && !layout) {
      return <Box flexDirection="column"><Text>{plan ? "Team" : "Map"} needs 24 × 5</Text><Button plain key="agents" onPress={() => switchPage($, "agents")}>‹ Sessions</Button></Box>;
    }
    if ((page === "map" || plan) && e.props.scroll.bodyRows <= DRAFT_ONLY_ROWS) {
      const [map, planner] = await Promise.all([getMapUI($), getPlan($)]);
      if (map.menu) return <Box flexDirection="column">
        {plan && <Button plain key="open-board" onPress={() => boardPage($)}>Task board ›</Button>}
        {(["map", "agents", "team", "peers"] as const).map(tab => <Button plain key={tab} onPress={() =>
          tab === "team" && plan ? planning($) : switchPage($, tab, terminal)}>
          {tab === "map" ? "‹ Map" : tab === "agents" ? "Sessions · " + waiting + " waiting" : tab === "team" ? plan ? "‹ Plan roles" : "Board" : "Terminals"}</Button>)}
      </Box>;
      if (plan && planner.slots && !planner.busy && !planner.uncertain && !planner.offer) return mapPage($, e, true);
      if (!plan && e.props.scroll.bodyRows <= INLINE_ROWS && !map.detail) return mapPage($, e);
    }
    const content = page === "map" || plan ? await mapPage($, e, plan)
      : page === "team" ? await teamPage($, e)
      : page === "settings" ? preferences($, e, terminal)
      : page === "peers" ? await peersPage($, e, terminal)
      : !view.shown && !view.notice ? <Text dimColor>Refreshing sessions…</Text> : await agentsPage($, e);
    return <Box flexDirection="column">
      {navigation($, e, nav, alerts, waiting, terminal, list ? () => openAsks($) : undefined)}
      {content}
    </Box>;
  });
};
