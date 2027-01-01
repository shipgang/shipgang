import type { EngineInterface, RenderInput } from "claude-code";
import { clipLabel, ink } from "./appearance";
import { answerRequest, pairRequests, type Request } from "./channel";
import { ALLOW_DWELL_MS } from "./permission-state";

const WIDE = 75;
// Allow, No, and room for the band's own [-] beside them.
const ANSWERS = "Allow  No  [-]  ".length;
// When each request was first drawn: Allow counts only once the person could read the row.
const seen = new Map<string, number>();

async function answer($: EngineInterface, request: Request, allowed: boolean) {
  if (allowed && (await $.clock.now()) - (seen.get(request.id) ?? Infinity) < ALLOW_DWELL_MS) {
    $.ui.toast("Read the request first");
    return;
  }
  const result = await answerRequest($, request.id, allowed).catch(() => ({ ok: false, message: "Not confirmed. Check /shipgang, App access." }));
  $.ui.toast(result.message);
  $.ui.invalidate("ui.render");
}

// An app that asks to pair, answered above the prompt with one press; the App access page shows the full request.
export async function pairRow($: EngineInterface, e: RenderInput<"AbovePrompt">) {
  const now = await $.clock.now();
  const request = pairRequests().find(r => r.expires > now);
  if (!request) return;
  if (!seen.has(request.id)) {
    seen.set(request.id, now);
    $.clock.after(request.expires - now, () => { seen.delete(request.id); $.ui.invalidate("ui.render"); });
  }
  const { Box, Button, Text } = $.ui.resolve(e);
  const wide = e.props.bodyColumns >= WIDE;
  // The app's name gives way first, so what is asked and both answers always stand in the row.
  const room = e.props.bodyColumns - ANSWERS;
  const full = " wants to pair with @" + request.alias;
  const ask = wide && request.app.length + full.length <= room ? full : " wants to pair";
  return <Box flexDirection="column">
    <Box justifyContent="space-between">
      <Text wrap="truncate-end"><Text bold color={ink.focus}>{clipLabel(request.app, Math.max(1, room - ask.length))}</Text>{ask}</Text>
      <Box gap={2} flexShrink={0}>
        <Button plain key="pair-allow" onPress={() => answer($, request, true)}><Text bold color={ink.running}>Allow</Text></Button>
        <Button plain key="pair-no" onPress={() => answer($, request, false)}>No</Button>
      </Box>
    </Box>
    <Text dimColor wrap="truncate-end">{"  " + (wide ? "It can" : "Can") + " ask and start work here, also in later sessions."}</Text>
  </Box>;
}
