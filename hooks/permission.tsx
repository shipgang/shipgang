import type { EngineInterface, RenderInput } from "claude-code";
import type { AgentRow } from "../types";
import { toggleAgent } from "./activity";
import { permissionLines, submit } from "./composer";
import { needsCheck, selected, stopStatus, stopTurn } from "./stop";
import { ink } from "./appearance";
import { clean, quotedPath, short } from "./model";
import { fingerprint } from "./outbox";
import { advance, leavePermission, permissionFrame, ALLOW_DWELL_MS, stopKey, stopReceipt, visible } from "./permission-state";
import { deliveryState, getView, review, reviewingId, selectedId } from "./state";

const SHORT_ROWS = 5;
const DETAIL_ROWS = 8;
const SHOW_TASK = 46;
const COMPACT = 35;
const REVIEW_GAP = 6;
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

  const reserved = placement === "dock" && scroll.bodyRows > SHORT_ROWS ? 2 : 1;
  const free = scroll.bodyRows - reserved - 2;
  const state = cancellation?.state;
  const blocked = !!state && state !== "refused" && state !== "unsent";
  const stopping = state === "stopping";
  const retry = !!state && !stopping && !needsCheck(state);
  const back = <Button plain key={"row:" + row.id} onPress={async () => {
    if (await selectedId($) !== row.id || !visible(frame, await $.clock.now(), true)) return;
    leavePermission();
    await toggleAgent($, row.id);
  }}><Text color={ink.focus}>{compact && retry ? "‹" : "‹ Back"}</Text></Button>;
  const note = state && receipt && !stopping ? replies[receipt.state] + " · " + stopStatus[state]
    : state ? stopStatus[state] : row.accessWarning ? "Access changed"
    : receipt?.state === "unknown" ? replies.unknown : receipt?.message;
  const enough = width >= MIN_WIDTH && free >= (compact ? 2 : 1);
  const lines = permissionLines(pending.text, Math.max(2, width - 4));
  const roomy = free >= DETAIL_ROWS;
  const context = free >= 3 || (free >= 2 && (compact || !!note));
  const title = [clean(row.agent), row.alias && clean(row.alias)].filter(Boolean).join(" · ");
  const task = width >= SHOW_TASK && row.label ? clean(row.label) : "";
  const origin = row.origin === "user" ? "You" : row.origin === "claude" ? "Claude" : "";
  const project = [row.sandbox && "Sandbox: " + clean(row.sandbox), quotedPath(row.cwd)].filter(Boolean).join(" · ");
  const source = ["Agent", origin, task].filter(Boolean).join(" · ");
  const scope = roomy || (free >= 3 && lines.length === 1 && !compact);
  // Reserve real lines for every label before slicing the already wrapped payload.
  const chrome = Number(context) + Number(scope) + (roomy ? 3 + Number(!!task) + Number(!!note) : 0);
  const rows = Math.max(1, free - chrome);
  const pages = Math.ceil(lines.length / rows);
  const binding = await fingerprint(JSON.stringify([id, row.revision, pending, row.accessWarning, row.cwd, row.sandbox,
    row.agent, row.alias, row.origin, row.label, width, scroll.bodyRows, placement, rows, cancellation?.token, receipt?.state]));
  const frame = permissionFrame(binding, at);
  const page = Math.max(0, frame.page);
  // A repeated click on the card may land on the decision row, even after the dwell.
  const canAnswer = !stopping && (!receipt || receipt.state === "error");
  const canAllow = canAnswer && !!pending.text.trim() && !row.accessWarning && !blocked && pending.choices?.includes("allow");
  const folded = frame.page < 0 && (canAllow || lines.length > Math.min(2, rows) || frame.expired || state === "refused" || state === "unsent");
  const last = enough && !folded && page === pages - 1;
  const body = folded ? lines.slice(0, Math.min(2, rows)) : lines.slice(page * rows, (page + 1) * rows);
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
  const reviewButton = folded && <Button plain key={"review:" + pending.id} onPress={() => act(0)}><Text color={ink.focus}>Review</Text></Button>;
  const decision = { bold: true, backgroundColor: ink.surface } as const;
  const reject = canAnswer && pending.choices?.includes("reject") &&
    <Button plain key={"reject:" + pending.id} onPress={() => act("reject")}><Text {...decision}>Reject</Text></Button>;
  if (!enough) return <Box flexDirection="column">
    <Box gap={1} justifyContent="space-between">{back}{reject}{stop}</Box><Text wrap="truncate-end">{note || "Enlarge pane to review"}</Text>
  </Box>;
  const progress = !folded && pages > 1 && <Text bold>{!compact && "Page "}{page + 1}/{pages}</Text>;
  const label = note || (frame.expired ? "Review expired" : "");
  const status = <Text bold color="warning" wrap="truncate-end">{label || "▌ Permission"}</Text>;
  return <Box flexDirection="column">
    <Box gap={1} marginBottom={roomy ? 1 : 0}>
      {back}
      <Box flexGrow={1} flexShrink={1} justifyContent="center">
        {!context && label ? status : <Text color={ink.quiet} wrap="truncate-start">
          {roomy ? "Agent" : compact ? "" : title}{!compact || roomy ? " · " : ""}{clean(short(row))}
        </Text>}
      </Box>
      {!context && (progress || (!label && status))}
      {stop}
    </Box>
    {roomy ? <Box flexDirection="column" marginBottom={1}>
      <Box justifyContent="space-between" gap={1}>
        <Box flexShrink={1}><Text bold wrap="truncate-end">{title}</Text></Box>
        <Text color="warning" bold>▌ Permission</Text>{progress}
      </Box>
      <Text color={ink.quiet} wrap="truncate-start">{origin && origin + " · "}{project}</Text>
      {task && <Text wrap="truncate-end">Task · {task}</Text>}
      {note && status}
    </Box> : context && <Box gap={1}>
      <Box flexShrink={1}>{status}</Box>
      <Box flexGrow={1} flexShrink={1}>{!compact && <Text wrap="truncate-start" color={ink.quiet}>{project}</Text>}</Box>
      {progress}
    </Box>}
    <Box key="permission-text" height={folded ? body.length : Math.min(lines.length, rows)}>
      <Text>{body.join("\n")}</Text>
    </Box>
    {scope && <Text color={ink.quiet} wrap="truncate-end">One call only. No rule saved.{!roomy && "  ·  " + source}</Text>}
    <Box justifyContent="space-between">
      <Box gap={1}>
        <Box key="permission-nav" gap={folded && pages === 1 && !compact ? REVIEW_GAP : 1}>
          {reject}
          {pages === 1 && reviewButton}
          {page > 0 && <Button plain key={"prev:" + pending.id} onPress={() => act(page - 1)}>{width < FULL_NAV ? "‹" : "Prev"}</Button>}
          {!folded && !last && <Button plain key={"next:" + pending.id} onPress={() => act(page + 1)}>Next</Button>}
          {!pending.choices?.length && <Text dimColor>{compact ? "No options" : "No one-time options"}</Text>}
        </Box>
        {pages > 1 && reviewButton}
      </Box>
      {last && canAllow && <Button plain key={"allow:" + pending.id} onPress={() => act("allow")}><Text {...decision}>Allow once</Text></Button>}
    </Box>
  </Box>;
}
