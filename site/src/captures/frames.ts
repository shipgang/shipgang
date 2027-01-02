// Words for each captured frame: the accessible name, and the description screen readers and the Markdown
// copy use instead of the picture. Keep them true to the .ansi file beside them; captures/harness/run.mjs makes it.
export type View = "full" | "pane";
type FrameText = { title: string; description: string; view?: View; pane?: { title: string; description: string } };

const watch: FrameText = {
  title: "watch.mjs following an agent session in a plain terminal",
  description:
    "The live transcript of agy's session: Claude's brief to add a 1.4.1 changelog entry, agy's reply, a Read of CHANGELOG.md, an Edit with a diff that adds the 1.4.1 entry, agy's final reply, and end_turn with token counts.",
};

// The demo story (captures/harness/story.mjs): one request, four sessions, one answer. Every frame is the whole
// screen, so each description says what the chat holds and then what the pane shows.
const ASKED = 'In the chat, the user asked "Avengers or Dune: which should we watch? See what X, Reddit, Threads and YouTube say."';
const CALLING = ASKED + ' and Claude replied "Four agents, one site each: Grok on X, Codex on Reddit, Muse on Threads, agy on YouTube." and is calling ShipGang.';
const story = (title: string, description: string): FrameText => ({ title: "Demo story: " + title, description });

export const frames = {
  "story-empty": story("the empty pane", "The ShipGang pane is docked beside a chat that holds only the /shipgang command. Its Sessions tab says: No agents yet. The prompt is empty."),
  "story-typed": story("the request typed", "The prompt holds the request on two lines, not yet sent: Avengers or Dune: which should we watch? See what X, Reddit, Threads and YouTube say. The Sessions tab says: No agents yet."),
  "story-sent": story("the request sent", ASKED + ' and Claude replied "Four agents, one site each: Grok on X, Codex on Reddit, Muse on Threads, agy on YouTube." The Sessions tab still says: No agents yet.'),
  "story-new-grok": story("the first session opens", CALLING + " The Sessions tab shows one session: grok, Idle."),
  "story-run-grok": story("the first session at work", CALLING + " The Sessions tab shows one session: X posts, grok, Running."),
  "story-new-codex": story("the second session opens", CALLING + " The Sessions tab shows two sessions: codex, Idle, above X posts, grok, Running."),
  "story-run-codex": story("two sessions at work", CALLING + " The Sessions tab shows two sessions, both Running: Reddit threads, codex, above X posts, grok."),
  "story-new-muse": story("the third session opens", CALLING + " The Sessions tab shows three sessions: muse, Idle, above Reddit threads, codex, and X posts, grok, both Running."),
  "story-run-muse": story("three sessions at work", CALLING + " The Sessions tab shows three sessions, all Running: Threads posts, muse; Reddit threads, codex; X posts, grok."),
  "story-new-agy": story("the fourth session opens", CALLING + " The Sessions tab shows four sessions: agy, Idle, above Threads posts, muse; Reddit threads, codex; and X posts, grok, all three Running."),
  "story-run-agy": story("four sessions at work", CALLING + " The Sessions tab shows four sessions, all Running: YouTube reviews, agy; Threads posts, muse; Reddit threads, codex; X posts, grok."),
  "story-watch-1": story("one session opened", CALLING + ' The pane shows agy\'s session: Running with no sandbox on the task YouTube reviews. It holds Claude\'s brief, "Do YouTube reviewers prefer Avengers: Doomsday or Dune: Part Three? One line.", and the step agy is on: Search YouTube for reviews of both films. Stop turn and Details are offered.'),
  "story-watch-2": story("the opened session reports", CALLING + ' The pane shows agy\'s session, still Running. Under the brief agy has written "Seven review videos checked. Doomsday: rushed and overstuffed. Dune: the weakest of the three, still the better film. Flawed Dune 3 still beats panned Doomsday." and is writing a response.'),
  "story-back": story("back on the list", CALLING + " The Sessions tab shows four sessions: YouTube reviews, agy, Running; Threads posts, muse; Reddit threads, codex; and X posts, grok, all three Done."),
  "story-done-agy": story("all four done", CALLING + " The Sessions tab shows four sessions, all Done: YouTube reviews, agy; Threads posts, muse; Reddit threads, codex; X posts, grok."),
  "story-summary": story("the answer", ASKED + '. Claude replied "Four agents, one site each: Grok on X, Codex on Reddit, Muse on Threads, agy on YouTube.", called ShipGang 12 times and answered: "Dune: Part Three. All four lean that way." Then four points: X: praised as one director\'s vision; Reddit: "Dune 3 is so much better"; Threads: viewers "just blown away"; YouTube: "imperfect" but "commendable". Then: "Doomsday has fans too, but splits people. From 25 posts and videos, not a poll." The Sessions tab shows four sessions, all Done: YouTube reviews, agy; Threads posts, muse; Reddit threads, codex; X posts, grok.'),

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
        "Sessions is selected beside Machines, Board and Settings. It shows 2 asks and four sessions. Reword declined-card message, grok, Answer. Fix expiry month check, opencode, Permission. Both are marked on the left. Retry payment client, codex, Running. Changelog for 1.4.1, agy, Done. Below them: New agent, Find terminal and Wider pane.",
    },
  },
  machines: {
    view: "pane",
    title: "ShipGang Machines tab on the host",
    description:
      "The host studio is connected. Three of its four sessions are shared: checkout, api-dev and db-migrate. The notes session is not shared. Share new sessions automatically is on, with the line: Each session you open later can get messages from your other machines. The ones above keep their own setting. The other machine, laptop, shares a checkout session. Rename, Stop hosting, Remove and Add a machine are available.",
  },
  "chat-result": {
    title: "Claude Code's detailed transcript after delegating",
    description:
      "Claude's agent_send call briefs agy to add a 1.4.1 entry to CHANGELOG.md. The result: status done, the session, token counts, the transcript file path, two finished steps (Read CHANGELOG.md and Edit CHANGELOG.md) and agy's reply, labelled as data to evaluate rather than instructions.",
  },
  board: {
    view: "pane",
    title: "A ready task on the ShipGang board",
    description:
      "On the checkout board, task #1, Reproduce the timeout, is Ready. The brief is to trigger a timeout in the payment client. The criteria ask for the failing test and exact error. Run with buttons offer grok, agy, muse, codex, pi and opencode.",
  },
  "session-running": {
    view: "pane",
    title: "ShipGang session view of a running codex session",
    description:
      "codex is running with the agent-full-access profile and no sandbox, on the task Retry payment client. The session shows Claude's brief, codex's reply and the command it is running, npm test -- payment-client. Stop turn and Details are offered, and a note says you can message codex when it finishes.",
  },
  "permission-review": {
    view: "pane",
    title: "ShipGang permission review",
    description:
      "OpenCode asks to run npm test -- card-form for the task Fix expiry month check, with no sandbox, in /work/checkout. Two buttons, Reject and Allow once; neither is pressed.",
  },
  "permission-review-wide": {
    view: "pane",
    title: "ShipGang permission review in a wider pane",
    description:
      "OpenCode asks to run npm test -- card-form for the task Fix expiry month check, with no sandbox, in /work/checkout. Two buttons, Reject and Allow once; neither is pressed.",
  },
  "permission-review-phone": {
    view: "pane",
    title: "ShipGang permission review in a phone-sized pane",
    description:
      "OpenCode asks to run npm test -- card-form for the task Fix expiry month check, with no sandbox, in /work/checkout. Two buttons, Reject and Allow once; neither is pressed.",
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
      "The New agent form with an empty task. grok is selected among the CLIs grok, agy, opencode, muse, codex, pi and grok-ws. Delivery is set to Send as written, with Claude adds context as the other choice. Access is workspace and auto, with auto-review. Advanced and Review before sending are offered.",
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
