import type { EngineInterface, RenderInput } from "claude-code";
import type { AgentRow } from "../types";
import { toggleAgent } from "./activity";
import { permissionLines, submit } from "./composer";
import { needsCheck, selected, stopStatus, stopTurn } from "./stop";
import { clipLabel, ink, labelCells } from "./appearance";
import { clean, PANE, quotedPath } from "./model";
import { fingerprint } from "./outbox";
import { advance, leavePermission, permissionFrame, ALLOW_DWELL_MS, stopKey, stopReceipt, visible } from "./permission-state";
import { deliveryState, getView, review, reviewingId, selectedId } from "./state";
import { backTo } from "./manager-detail";
import { moveRing } from "./form-focus";
import { sessionsOrigin } from "./dashboard";
import { isAsk } from "./session-list";

const DETAIL_ROWS = 8;
const SHOW_TASK = 46;
const TEXT_MARGIN = 2;
const COMPACT = 35;
// The top row also holds the page count and Stop, so the long "· 2 asks" form waits for a wide pane.
const FULL_BACK = 56;
const MIN_WIDTH = 24;
const FULL_NAV = "Reject Prev Next  Allow once".length;
const replies = { sending: "Sending…", error: "Reply failed", unknown: "Reply unknown", queued: "Reply sent" };
const acting = new Set<string>();

export async function permissionReview($: EngineInterface, e: RenderInput<"Pane">, row: AgentRow) {
  const { Box, Button, Text } = $.ui.resolve(e);
  const pending = row.pending!;
  const { bodyColumns: width, scroll, placement } = e.props;
  const compact = width < COMPACT;
  const id = stopKey(row);
  const key = "acp:" + row.instance + ":" + pending.id;
  // The atom schedules a redraw; approval itself must not survive a reload.
  await reviewingId($);
  const [view, receipt, cancellation, at] = await Promise.all([getView($), deliveryState($, key), stopReceipt($, id), $.clock.now()]);

  // The page tabs give way to this screen, so only its own top and decision rows are reserved.
  const free = scroll.bodyRows - 2;
  const state = cancellation?.state;
  const blocked = !!state && state !== "refused" && state !== "unsent";
  const stopping = state === "stopping";
  const retry = !!state && !stopping && !needsCheck(state);
  const [place, waiting] = backTo(sessionsOrigin(), view.rows.filter(isAsk).length, width < FULL_BACK);
  const back = <Button plain key={"row:" + row.id} onPress={async () => {
    if (await selectedId($) !== row.id || !visible(frame, await $.clock.now(), true)) return;
    leavePermission();
    await toggleAgent($, row.id);
  }}><Text color={ink.focus}>{compact ? "‹" : place}</Text>{!(compact && retry) && waiting && <Text bold color="warning">{waiting}</Text>}</Button>;
  const note = state && receipt && !stopping ? replies[receipt.state] + " · " + stopStatus[state]
    : state ? stopStatus[state] : row.accessWarning ? "Access changed"
    : receipt?.state === "unknown" ? replies.unknown : receipt?.message;
  // Allow once needs the folder and sandbox row beside the request, so a pane without it only offers Reject.
  const enough = width >= MIN_WIDTH && free >= 2;
  const roomy = free >= DETAIL_ROWS;
  const title = [clean(row.agent), row.alias && clean(row.alias)].filter(Boolean).join(" · ");
  const task = width >= SHOW_TASK && row.label ? clean(row.label) : "";
  const access = row.sandbox === "none" ? "no sandbox" : row.sandbox ? "sandbox " + clean(row.sandbox) : "";
  const folder = quotedPath(row.cwd);
  // A folder cut to its ending could match another one, so a cut folder is also printed whole after the request.
  const request = permissionLines(pending.text, Math.max(2, width - TEXT_MARGIN));
  const beside = (roomy ? 0 : compact ? 2 : "▌ Permission ".length) + (access ? labelCells(access) + 3 : 0);
  const cut = labelCells(folder) > width - beside;
  const lines = cut ? [...request, "Folder", ...permissionLines(folder, Math.max(2, width - TEXT_MARGIN))] : request;
  // Reserve real lines for every label before slicing the already wrapped payload.
  const chrome = 1 + (roomy ? 3 + Number(!!note) : 0);
  const rows = Math.max(1, free - chrome);
  const pages = Math.ceil(lines.length / rows);
  const binding = await fingerprint(JSON.stringify([id, row.revision, pending, row.accessWarning, row.cwd, row.sandbox,
    row.agent, row.alias, row.label, width, scroll.bodyRows, placement, rows, cancellation?.token, receipt?.state]));
  const frame = permissionFrame(binding, at);
  const page = Math.max(0, frame.page);
  // A repeated click on the card may land on the decision row, even after the dwell.
  const canAnswer = !stopping && (!receipt || receipt.state === "error");
  const canAllow = canAnswer && !!pending.text.trim() && !row.accessWarning && !blocked && pending.choices?.includes("allow");
  const folded = frame.page < 0 && (canAllow || lines.length > Math.min(2, rows) || frame.expired || state === "refused" || state === "unsent");
  const last = enough && !folded && page === pages - 1;
  const shown = folded ? lines.slice(0, Math.min(2, rows)) : lines.slice(page * rows, (page + 1) * rows);
  // A folded preview says that more follows rather than ending mid-word.
  const body = folded && shown.length < lines.length ? [...shown.slice(0, -1), clipLabel(shown.at(-1)! + "…", Math.max(2, width - TEXT_MARGIN))] : shown;
  const redraw = () => review($, crypto.randomUUID());
  async function act(action: "stop" | "check" | "allow" | "reject" | number) {
    if (acting.has(id)) return;
    acting.add(id);
    try {
      const [same, prev, delivery] = await Promise.all([selected($, row), stopReceipt($, id), deliveryState($, key)]);
      const now = await $.clock.now();
      const safety = action === "reject" || action === "stop" || action === "check";
      if (!same || prev?.token !== cancellation?.token || delivery?.state !== receipt?.state || !visible(frame, now, safety)) {
        await redraw();
        return;
      }
      if (typeof action === "number") {
        // Returns the terminal delivers together press the focused button without a ui.key, and the host hands
        // a vanished Review or Next's focus to Allow once, so focus waits on the back button instead.
        await $.ui.focus({ requestId: PANE, key: "row:" + row.id }).catch(() => {});
        moveRing("row:" + row.id);
        if (advance(frame, now, action)) await redraw();
        return;
      }
      if (action === "allow" && (!canAllow || !last || now - frame.at < ALLOW_DWELL_MS)) {
        $.ui.toast("Read the request before allowing"); return;
      }
      if (action === "stop" || action === "check") return await stopTurn($, row, cancellation);
      leavePermission();
      // The outbox serializes answers. Do not hold the gesture lock through a missing receipt.
      return submit($, row, key, action);
    } finally { acting.delete(id); }
  }
  const check = needsCheck(state);
  const stop = view.manager && !stopping && <Button plain key={(check ? "check-stop:" : "stop:") + pending.id}
    onPress={() => act(check ? "check" : "stop")}><Text color={check ? ink.focus : "error"}>{check ? "Check" : state ? "Retry Stop" : "Stop"}</Text></Button>;
  // Promise Allow only when it can still be offered after reading.
  const reviewButton = folded && <Button plain key={"review:" + pending.id} onPress={() => act(0)}><Text color={ink.focus}>{canAllow ? "Review to allow ›" : "Review"}</Text></Button>;
  const decision = { bold: true, backgroundColor: ink.surface } as const;
  // Alone, a filled Reject reads as the selected choice, so the fill marks the pair only once Allow once stands beside it.
  const allowShown = last && canAllow;
  const reject = canAnswer && pending.choices?.includes("reject") &&
    <Button plain key={"reject:" + pending.id} onPress={() => act("reject")}><Text {...(allowShown ? decision : {})}>Reject</Text></Button>;
  if (!enough) return <Box flexDirection="column">
    <Box gap={1} justifyContent="space-between">{back}{reject}{stop}</Box><Text wrap="truncate-end">{note || "Enlarge pane to review"}</Text>
  </Box>;
  const progress = !folded && pages > 1 && <Text bold>{!compact && "Page "}{page + 1}/{pages}</Text>;
  const label = note || (frame.expired ? "Review expired" : "");
  const status = <Text bold color="warning" wrap="truncate-end">{label || "▌ Permission"}</Text>;
  const where = <Box gap={1} flexShrink={1}>
    {access && <Box flexShrink={0}><Text color={ink.quiet}>{access} ·</Text></Box>}
    <Box flexShrink={1}><Text color={ink.quiet} wrap="truncate-start">{folder}</Text></Box>
  </Box>;
  return <Box flexDirection="column">
    <Box gap={1} marginBottom={roomy ? 1 : 0}>
      {back}
      <Box flexGrow={1} flexShrink={1} justifyContent="center">
        {!roomy && (label ? status : <Text bold wrap="truncate-end">{title}</Text>)}
      </Box>
      {progress && <Box flexShrink={0}>{progress}</Box>}
      {stop}
    </Box>
    {roomy ? <Box flexDirection="column" marginBottom={1}>
      <Box justifyContent="space-between" gap={1}>
        <Box flexShrink={1}><Text bold wrap="truncate-end">{title}{task && " · " + task}</Text></Box>
        <Text color="warning" bold>▌ Permission</Text>{progress}
      </Box>
      {where}
      {note && status}
    </Box> : <Box gap={1}>
      <Text bold color="warning">{compact ? "▌" : "▌ Permission"}</Text>
      <Box flexGrow={1} flexShrink={1}>{where}</Box>
    </Box>}
    <Box key="permission-text" height={folded ? body.length : Math.min(lines.length, rows)}>
      <Text>{body.join("\n")}</Text>
    </Box>
    <Box justifyContent="space-between">
      <Box gap={1}>
        <Box key="permission-nav" gap={1}>
          {reject}
          {pages === 1 && reviewButton}
          {page > 0 && <Button plain key={"prev:" + pending.id} onPress={() => act(page - 1)}>{width < FULL_NAV ? "‹" : "Prev"}</Button>}
          {!folded && !last && <Button plain key={"next:" + pending.id} onPress={() => act(page + 1)}>Next</Button>}
          {!pending.choices?.length && <Text dimColor>{compact ? "No options" : "No one-time options"}</Text>}
        </Box>
        {pages > 1 && reviewButton}
      </Box>
      {allowShown && <Button plain key={"allow:" + pending.id} onPress={() => act("allow")}><Text {...decision}>Allow once</Text></Button>}
    </Box>
  </Box>;
}
