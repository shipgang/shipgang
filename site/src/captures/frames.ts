// Words for each captured frame: the accessible name, and the description screen readers and the Markdown
// copy use instead of the picture. Keep them true to the .ansi file beside them; captures/harness/run.mjs makes it.
export type View = "full" | "pane";
type FrameText = { title: string; description: string; view?: View; pane?: { title: string; description: string } };

const watch: FrameText = {
  title: "watch.mjs following an agent session in a plain terminal",
  description:
    "The live transcript of agy's session: Claude's brief to add a 1.4.1 changelog entry, agy's reply, a Read of CHANGELOG.md, an Edit with a diff that adds the 1.4.1 entry, agy's final reply, and end_turn with token counts.",
};

export const frames = {
  delegate: {
    title: "Asking Claude Code to hand out work",
    description:
      "The user asks Claude to hand out four checkout fixes: OpenCode fixes the expiry month check, Grok rewords the declined-card message, Codex adds payment retries and agy writes the changelog. Claude starts one session per fix, briefs each agent and reports: OpenCode wants permission to run the card form tests, Grok is asking which tone to use, Codex is running the payment client tests and agy added the changelog entry. A status line under the chat reads: opencode needs input, grok needs input, codex running.",
  },
  sessions: {
    title: "Claude Code with the ShipGang pane docked beside the chat",
    description:
      "In the chat, the user asks Claude to hand out four checkout fixes. Claude starts one session per fix, briefs each agent and reports back: OpenCode wants permission, Grok has a question, Codex is running tests and agy is done. Beside the chat, the ShipGang pane's Sessions tab shows 2 asks and the same four sessions, with the two that wait for an answer marked on the left.",
    pane: {
      title: "ShipGang Sessions tab",
      description:
        "The Sessions tab shows 2 asks and four sessions. Reword declined-card message, grok, Question, with Answer. Fix expiry month check, opencode, Permission, with Review. Both are marked on the left. Changelog for 1.4.1, agy, Done. Retry payment client, codex, Running. Below them: Find terminal, New agent and Plan roles.",
    },
  },
  "chat-result": {
    title: "Claude Code's detailed transcript after delegating",
    description:
      "Claude's agent_send call briefs agy to add a 1.4.1 entry to CHANGELOG.md. The result: status done, the session, token counts, the transcript file path, two finished steps (Read CHANGELOG.md and Edit CHANGELOG.md) and agy's reply, labelled as data to evaluate rather than instructions.",
  },
  board: {
    view: "pane",
    title: "ShipGang Board tab with no board open",
    description:
      "No board is open. The workspace takes manual tasks and messages with no automatic runs, in the project /work/checkout. Plan roles and Refresh are offered, with a field to name a new board.",
  },
  "session-running": {
    view: "pane",
    title: "ShipGang session detail for a running codex session",
    description:
      "codex is running in /work/checkout with the agent-full-access profile and no sandbox, on the task Retry payment client. The Chat tab shows Claude's brief, codex's reply and the command it is running, npm test -- payment-client. Stop turn and Follow up after this turn are offered.",
  },
  "permission-review": {
    view: "pane",
    title: "ShipGang permission review, last page",
    description:
      "OpenCode asks to run npm test -- card-form for the task Fix expiry month check, shown with the raw request. The note reads: One call only. No rule saved. Two buttons, Reject and Allow once; neither is pressed.",
  },
  "permission-review-wide": {
    view: "pane",
    title: "ShipGang permission review in a wider pane",
    description:
      "OpenCode asks to run npm test -- card-form for the task Fix expiry month check, with the raw request on one line. The note reads: One call only. No rule saved. Two buttons, Reject and Allow once; neither is pressed.",
  },
  "permission-review-phone": {
    view: "pane",
    title: "ShipGang permission review in a phone-sized pane",
    description:
      "OpenCode asks to run npm test -- card-form for the task Fix expiry month check; the raw request wraps after npm test. The note reads: One call only. No rule saved. Two buttons, Reject and Allow once; neither is pressed.",
  },
  "new-agent-review": {
    view: "pane",
    title: "ShipGang New agent review before sending",
    description:
      "The review before a task goes out: to grok with its CLI default model; the task, reword the declined-card message in src/messages.ts; only this task goes to grok, with no main chat context; project /work/checkout; access workspace and auto, with auto-review; and the note May cost money. Send to grok is not pressed.",
  },
  "first-task-review": {
    view: "pane",
    title: "ShipGang New agent review for a read-only codex task",
    description:
      "The review before a task goes out: to codex with its CLI default model; the full task, read README.md, say which command it recommends for running the tests, quote the line, and don't run anything or edit files; only this task goes to codex, with no main chat context; project /work/checkout; access read-only, where Codex controls access; and the note May cost money. Send to codex is not pressed.",
  },
  "new-agent": {
    view: "pane",
    title: "ShipGang New agent form",
    description:
      "The New agent form with an empty task. grok is selected among the CLIs grok, agy, muse, codex, pi, opencode and grok-ws. Delivery is set to Claude adds context, with Send as written and Edit in main chat as the other choices. Access is workspace and auto.",
  },
  watch: watch,
  // At 48 columns for narrow screens. Claude Code squeezes a call's arguments into a strip at this width, so the
  // chat frame keeps only the result.
  "chat-result-narrow": {
    title: "The result of Claude Code's agent_send call to agy",
    description:
      "The result of the call that briefed agy: status done, the session, token counts, the transcript file path, two finished steps (Read CHANGELOG.md and Edit CHANGELOG.md) and agy's reply, labelled as data to evaluate rather than instructions: Added a 1.4.1 entry above 1.4.0. No other files changed.",
  },
  "watch-narrow": watch,
} satisfies Record<string, FrameText>;



export function frameText(name: string, view?: View) {
  const text: FrameText | undefined = (frames as Record<string, FrameText>)[name];
  if (!text) throw new Error(`unknown terminal frame: ${name}`);
  const shown = view ?? text.view ?? "full";
  return { view: shown, ...(shown === "pane" && text.pane ? text.pane : text) };
}
