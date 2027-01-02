// Add a machine on the Machines page: the same invite card as the board's, with its words.
import type { EngineInterface, RenderInput, UiPressArgument } from "claude-code";
import { addBySshNames } from "../contacts/hooks/relay";
import { askFirst, endInvite, inviteHere, invitedLine } from "../contacts/hooks/relay-invite";
import { ASK, ASK_HINT, cardSays, PASTE, SEVERAL, SHARED, unreachable } from "../shared/invite-words";
import { ink, paneGrid } from "./appearance";
import { act } from "./machine-act";
import { ctx, page } from "./machine-state";

// Another board can replace the invite while this card stays open.
function currentLine() {
  return page.invite?.state === "open" && page.add?.until === page.invite.until ? page.add.line : undefined;
}

/** Add a machine: the open invite again, its line when this page has none, else a new one; hosting starts by itself. */
export function openInvite($: EngineInterface) {
  if (page.inviting) return;
  const open = page.invite?.state === "open";
  if (currentLine()) return act($, { card: true, addError: undefined }, undefined, () => "copy");
  return makeInvite($, open ? undefined : page.invite?.kind ?? "one");
}

// kind: a new invite of that kind; without one, the line of the invite that is open.
function makeInvite($: EngineInterface, kind?: "one" | "several") {
  return act($, { card: true, inviting: true, addError: undefined, copied: false }, async () => {
    const d = await (kind ? inviteHere($, ctx.here, ctx.relay, kind) : invitedLine($)).finally(() => { page.inviting = false; });
    if (d.ok) page.add = d;
    else page.addError = d.say;
  }, () => currentLine() ? "copy" : page.invite?.state === "open" ? "show" : "add");
}

function answer($: EngineInterface, press: () => Promise<{ ok: boolean; say: string }>, then?: Partial<typeof page>) {
  return act($, { inviting: true, addError: undefined }, async () => {
    const d = await press().finally(() => { page.inviting = false; });
    if (d.ok) Object.assign(page, then);
    else page.addError = d.say;
  });
}

async function copy($: EngineInterface, press: UiPressArgument, line: string) {
  const r = await $.ui.copy({ text: line, surface: press.surface });
  act($, r.isCopied ? { copied: true, addError: undefined } : { copied: false, addError: "Not copied here. Select the line instead." });
}

function addOverSsh($: EngineInterface) {
  const names = (page.ssh ?? "").trim().split(/[\s,]+/).filter(Boolean);
  if (!names.length || page.sshing) return;
  return act($, { sshing: true, sshSaid: undefined }, async () => {
    page.sshSaid = await addBySshNames($, ctx.lock, names).finally(() => { page.sshing = false; });
  }, () => "ssh-field");
}

/** done: the card can be closed; the first one, while no machine has joined, stays. */
export function inviteCard($: EngineInterface, e: RenderInput<"Pane">, done: boolean) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const { field } = paneGrid(e);
  const card = page.invite;
  const open = card?.state === "open";
  const line = currentLine();
  const choice = (key: string, text: string, on: boolean, press: () => unknown) => <Button plain key={key} onPress={() => page.inviting ? undefined : press()}>
    <Box><Text color={on ? ink.focus : ink.quiet}>{on ? "[✓] " : "[ ] "}</Text><Text>{text}</Text></Box>
  </Button>;
  return <Box flexDirection="column" marginTop={1}>
    <Text bold>Add a machine</Text>
    {line && <Text wrap="wrap">{PASTE}</Text>}
    {line && <Text color={ink.accent} wrap="wrap">{line}</Text>}
    {page.addError && <Text color="error" wrap="wrap">{page.addError}</Text>}
    {card && <Text dimColor wrap="wrap">{cardSays(card, page.now)}</Text>}
    {!card && page.inviting && <Text dimColor>Making the invite…</Text>}
    <Box gap={2} flexWrap="wrap">
      {line && <Button key="copy" onPress={press => copy($, press, line)}>{page.copied ? "Copied" : "Copy"}</Button>}
      {open && !line && <Button key="show" onPress={() => makeInvite($)}>Show the invite</Button>}
      {card && !open && <Button key="new" onPress={() => makeInvite($, card.kind)}>Make a new invite</Button>}
      {done && <Button plain key="done" onPress={() => act($, { card: false, add: undefined, addError: undefined, copied: false }, undefined, () => "add")}>Done</Button>}
    </Box>
    {open && unreachable(card.addresses) && <Text color="warning" wrap="wrap">{unreachable(card.addresses)}</Text>}
    {card && choice("several", SEVERAL, card.kind === "several", () => makeInvite($, card.kind === "several" ? "one" : "several"))}
    {card && choice("ask", ASK, card.ask, () => answer($, () => askFirst($, !card.ask)))}
    {card?.ask && <Text dimColor wrap="wrap">{ASK_HINT}</Text>}
    <Text dimColor wrap="wrap">{SHARED}</Text>
    {open && <Button plain key="end" onPress={() => answer($, () => endInvite($), { add: undefined })}><Text color={ink.quiet}>End now</Text></Button>}
    <Input key="ssh-field" label={field("Or by ssh")} placeholder="studio me@nas" value={page.ssh ?? ""} rows={1} submitLabel="add"
      onInput={v => { page.ssh = v; }} onSubmit={v => { page.ssh = v; void addOverSsh($); }} />
    {page.sshing ? <Text dimColor>Adding over ssh…</Text> : page.sshSaid && <Text wrap="wrap">{page.sshSaid}</Text>}
  </Box>;
}
