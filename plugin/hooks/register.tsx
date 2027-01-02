import type { EngineInterface, Register } from "claude-code";
import { ink } from "./appearance";
import { navigation, openMachines, preferences, switchPage } from "./navigation";
import { leaveSessions, resetSessions, scheduleDiscovery, sessionsHome, sessionScroll } from "./dashboard";
import { planPage } from "./team-map";
import { DRAFT_ONLY_ROWS, observeLayout } from "./map-layout";
import { getPlan, resetPlanner, revise, suggest } from "./planner";
import { ALLOW_DWELL_MS, leaveAgentPermission, leaveTeamPermission, leavePermission, recoverStops } from "./permission-state";
import { nativeGuards } from "./native";
import { channelCommand } from "./channel-command";
import { channelHooks, endChannel, shareRelay, stopHere } from "./channel";
import { openPairing, scheduleLocal, takeHooks } from "./channel-take";
import { pairRow } from "./pair-row";
import { endShare, sharing } from "./sharing";
import { loadPeers, location, navigate } from "./peers";
import { endConnections } from "./connections";
import { openLive, resetLive } from "./live-chat";
import { openSettings, resetSettings } from "./auto-settings";
import { autoCLIs } from "../shared/auto-connect";
import { noticeOutdated } from "./auto-connect";
import { peersPage, searchPeers } from "./peer-pane";
import { open, openAgents, watch } from "./activity";
import { proposalHooks } from "./proposal";
import { reportHooks, resetReports } from "./reports";
import { drawn, focusField, focusedButton, forgetRing, moveRing, returnTarget } from "./form-focus";
import { enterTeam, teamPage } from "./team";
import { resumeNotifications, stopNotifications, teamAlert } from "./team-state";
import { showDiagnostics } from "./diagnostics";
import { agentsPage, sessionScreen } from "./agents";
import { getView, recoverDeliveries } from "./state";
import { changeManager, getManager } from "./controls";
import { active, isAsk, PANE } from "./model";
import { register as machines, terminal } from "../contacts/hooks/main";
import { machinesPage } from "./machines";
import { liveFeed, liveStart } from "./live-feed";
import { startMachineWatch } from "./machine-acts";
import { boardActs } from "./board-acts";
import { initMachines, toggleShare } from "./machine-state";
import { command as machinesCommand } from "../contacts/hooks/relay";

let interactive = false;
let localTerminal = false;
let ownsCommand = true;
const WEB_MS = 30_000;
const ARGS = "[web | machines | join <address> <code> <pin> | join <ssh name> | add <ssh name>… | leave | setup [cli] | suggest | peers | live | pair [name] | share <alias> | channels | unshare [app]]";
async function openWaiting($: EngineInterface, raise = false) {
  const { placed, opened } = await openAgents($, raise);
  if (opened) forgetRing(await $.clock.now());
  return placed;
}

export const register: Register = on => {
  const here = terminal();
  machines(on, here);
  initMachines(here);
  nativeGuards(on);
  proposalHooks(on);
  channelHooks(on);
  takeHooks(on, here.here);
  reportHooks(on);
  liveFeed(on, here.here);
  boardActs(on, here);
  on("session.start", async ($, e, next) => {
    resetSettings();
    resetSessions();
    interactive = e.isInteractive;
    localTerminal = interactive && e.surface === "terminal";
    if (interactive) {
      await resetPlanner($);
      await recoverDeliveries($);
      await endConnections($);
      await resetLive($);
      await recoverStops($);
      await showDiagnostics($, false);
      await resumeNotifications($);
      startMachineWatch($, here);
      const form = await getManager($);
      if (form.busy) await changeManager($, { busy: "", confirm: "", notice: "Reloaded · check Sessions before retrying" });
      else if (form.page === "new" && form.confirm) await changeManager($, { confirm: "" });
    }
    ownsCommand = false;
    try {
      await $.command.register({ name: "shipgang", immediate: true, description: "Agents, open terminals and your other machines", argumentHint: ARGS });
      ownsCommand = true;
    } catch (error) {
      const commands = await $.command.list().catch(() => []);
      if (!commands.some(c => c.name === "shipgang" && (c.source !== "plugin" || c.plugin !== "shipgang"))) throw error;
      if (interactive) $.ui.toast("/shipgang is already in use. Rename or disable the conflicting command and reload plugins.");
    }
    if (interactive && ((await $.ui.panes()).some(p => p.id === PANE) || (await getView($)).rows.some(active))) watch($);
    const result = await next(e);
    void liveStart($, e.cwd).catch(() => {});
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

  on("ui.key", { component: "Pane", requestId: PANE, key: "space" }, ($, e, next) => {
    const key = focusedButton();
    if (e.shift || e.meta || e.ctrl || !(key?.startsWith("share:") || key === "share-new")) return next(e);
    void toggleShare($, key);
    return {};
  });
  // The host clears Input on Return even if its handler keeps the draft.
  on("ui.key", { component: "Pane", requestId: "shipgang", key: "return" }, async ($, e, next) => {
    if (e.shift || e.meta || e.ctrl) return next(e);
    const target = returnTarget(await $.clock.now(), ALLOW_DWELL_MS);
    if (target === "button") return next(e);
    if (typeof target === "function") void Promise.resolve(target()).catch(() => {});
    return {};
  });
  on("ui.focus", { requestId: PANE }, async (_, e, next) => {
    const result = await next(e);
    if (!result.deny) moveRing(e.element, e.origin.kind === "person");
    return result;
  });
  on("ui.render", { component: "Pane", requestId: "shipgang" }, async ($, e, next) => {
    const tree = await next(e);
    return drawn(tree, await $.clock.now());
  });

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
    await Promise.all([endConnections($), endShare($), endChannel($, e.reason).catch(() => false)]);
    return next(e);
  });

  on("tool.offer", { tool: "mcp__plugin_shipgang_shipgang__agent_panel" }, () => ({ isOffered: false }))
    .catch(() => ({ isOffered: false }));

  on("tool.call", { tool: "mcp__plugin_shipgang_shipgang__agent_panel" }, () => ({
    deny: "Reserved for the terminal pane. Use agent_send or agent_reply.",
  })).catch(() => ({ deny: "Terminal pane guard failed" }));

  on("tool.offer", { tool: /^mcp__plugin_shipgang_shipgang__live_(?:report|take)$/ }, () => ({ isOffered: false }))
    .catch(() => ({ isOffered: false }));
  // Reports leave after the hook returned, so they reach this guard as this plugin's own calls.
  on("tool.call", { tool: /^mcp__plugin_shipgang_shipgang__live_(?:report|take)$/ }, (_, e, next) =>
    next.origin.plugin === "shipgang" ? next(e) : { deny: "Reserved for ShipGang's own hooks." })
    .catch(() => ({ deny: "Live report guard failed" }));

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
    if (args === "web") {
      if (!localTerminal || e.origin.kind !== "composer") return { text: "Type /shipgang web in your Claude Code terminal.", isTextDisplayOnly: true };
      const result = await $.process.run(["node", $.plugin.root + "/dist/hub.mjs", "web"], { cwd: $.plugin.root, timeoutMs: WEB_MS }).catch(() => undefined);
      return { text: result?.exitCode === 0 ? result.stdout : "Could not open the board. Run /shipgang web to try again.", isTextDisplayOnly: true };
    }
    if (/^pair(?:\s|$)/.test(args)) {
      if (!interactive || e.origin.kind !== "composer") return { text: "Use the interactive terminal to pair apps." };
      return { text: await openPairing($, args.slice("pair".length).trim() || undefined), isTextDisplayOnly: true };
    }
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
    if (args === "suggest") {
      await navigate($, { page: "team", board: false, peer: "" });
      await revise($, { open: true, inventory: false, offer: undefined });
      const placed = await open($, e.origin.kind === "composer");
      if (placed) {
        const p = await getPlan($);
        if (e.origin.kind === "composer" && !p.slots && !p.request && !p.proposal && !p.uncertain) await focusField($, "map-goal");
        if (!p.uncertain) await suggest($);
        return { text: "Team planner opened.", isTextDisplayOnly: true };
      }
      return { text: "Pane waiting for space.", isTextDisplayOnly: true };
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
    if (args === "machines" && await openMachines($, e.origin.kind === "composer")) return { text: "Machines opened.", isTextDisplayOnly: true };
    if (/^(?:machines$|join(?:\s|$)|add(?:\s|$)|leave$)/.test(args)) {
      const [verb, ...names] = args.split(/\s+/);
      // ssh logs in with the person's own keys: only for what they typed, and what the other machine said is not for the model.
      const overSsh = verb === "add" || (verb === "join" && names.length === 1);
      if (overSsh && (!localTerminal || e.origin.kind !== "composer")) return { text: "Type /shipgang " + verb + " in your Claude Code terminal.", isTextDisplayOnly: true };
      const text = await machinesCommand($, here.here, here.lock, here.relay, args === "machines" ? "" : args).catch(() => "/shipgang " + verb + " failed. Try again.");
      return overSsh ? { text, isTextDisplayOnly: true } : { text };
    }
    const peers = args === "peers";
    if (args && !peers) return { text: "Usage: /shipgang " + ARGS, isTextDisplayOnly: true };
    const last = await location($);
    const resumeBoard = !peers && last.page === "team" && last.board;
    if (peers) await navigate($, { page: "peers", peer: "" });
    const raise = e.origin.kind === "composer";
    const placed = peers || resumeBoard ? await open($, raise) : await openWaiting($, raise);
    if (peers && placed && localTerminal && e.origin.kind === "composer") await searchPeers($, true);
    else if (peers) await loadPeers($, localTerminal);
    else if (resumeBoard) await enterTeam($);
    else if (placed && localTerminal && e.origin.kind === "composer") scheduleDiscovery($);
    return { text: placed ? "ShipGang opened." : "Pane waiting for space.", isTextDisplayOnly: true };
  });

  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    if (e.props.hasSurvey || e.props.view.agentId) return next(e);
    // Drawn even with the pane open: the request ends in five minutes wherever the person looks.
    const request = await pairRow($, e);
    const { rows, shown } = await getView($);
    const live = rows.filter(active);
    if (shown && !request) return next(e);
    const { unread, attention = 0 } = await teamAlert($);
    if (shown || !live.length && !unread && !attention) return request ?? next(e);
    const { Box, Button, Text } = $.ui.resolve(e);
    const waiting = live.filter(r => r.status === "needs_input").length;
    // Commands and permission details belong only in the pane the user opened.
    const summary = live.map(r => r.agent + (r.status === "needs_input" ? " needs input" : " running")
      + (live.length === 1 && r.label ? " · " + r.label : "")).join("  ·  ");
    const agents = <Box>
      {(attention > 0 || unread > 0) && <Button plain key="team-inbox" onPress={async () => {
        await navigate($, { page: "team", board: true, peer: "" });
        await open($);
        await enterTeam($, true);
      }}><Text bold color="warning">Team · {attention ? attention + " need attention" : unread + " unread"}  </Text></Button>}
      {live.length > 0 && <Button plain key="open" onPress={() => openWaiting($)}>/shipgang</Button>}
      <Text wrap="truncate-end" color={waiting ? "warning" : ink.running}>  {summary}</Text>
    </Box>;
    return request ? <Box flexDirection="column">{request}{agents}</Box> : agents;
  });

  on("ui.render", { component: "Pane", requestId: "shipgang" }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e);
    const nav = await location($);
    const { page, board } = nav;
    const terminal = interactive && e.surface === "terminal";
    const plan = page === "team" && !board;
    if (page !== "agents") leaveAgentPermission();
    if (page !== "team" || plan) leaveTeamPermission();
    const layout = observeLayout(e, plan ? "plan" : "");
    const [alerts, view] = await Promise.all([teamAlert($), getView($)]);
    if (page === "agents" ? (await getManager($)).page !== "list" : !nav.fromSessions) leaveSessions();
    const waiting = view.rows.filter(isAsk).length;
    if (plan && !layout) {
      return <Box flexDirection="column"><Text>Team needs 24 × 5</Text><Button plain key="team" onPress={() => switchPage($, "team")}>‹ Board</Button></Box>;
    }
    const content = plan ? await planPage($, e)
      : page === "team" ? await teamPage($, e)
      : page === "machines" ? machinesPage($, e)
      : page === "settings" ? preferences($, e, terminal)
      : page === "peers" ? await peersPage($, e, terminal, waiting)
      : !view.shown && !view.notice ? <Text dimColor>Refreshing sessions…</Text> : await agentsPage($, e);
    const tabs = page === "machines" || page === "settings" || page === "team" && board || page === "agents" && sessionsHome() && !await sessionScreen($);
    const planHeader = plan && await getPlan($);
    const back = planHeader && !planHeader.inventory && !planHeader.offer
      && (planHeader.slots && e.props.scroll.bodyRows > DRAFT_ONLY_ROWS || planHeader.busy || planHeader.uncertain || planHeader.request || planHeader.proposal);
    return <Box flexDirection="column">
      {tabs && navigation($, e, nav, alerts, waiting, terminal)}
      {back && <Box justifyContent="space-between">
        <Button plain key="team" onPress={() => switchPage($, "team")}>‹ Board</Button>
        <Text bold>Plan roles</Text>
      </Box>}
      {content}
    </Box>;
  });
};
