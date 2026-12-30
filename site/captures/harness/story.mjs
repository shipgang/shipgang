// The demo story: one request, four agents with one source each, a three-line answer. The findings are what these
// four agents returned for this request through ShipGang, shortened. The stand-in model and the scripted agents
// replay them and stop at gates, so each state of the real UI holds still while it is captured.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ASK = " prefer Avengers: Doomsday or Dune: Part Three? One line.";
export const TOPIC = "Avengers or Dune";
// Two prompt lines, broken by hand like INTRO: a phone shows 48 columns of the chat.
export const PROMPT = [TOPIC + ": which should we watch?", "See what X, Reddit, Threads and YouTube say."];
export const PROJECT = "/work/movie-night";
// Broken by hand: the chat would wrap it at 59 columns, and a phone shows 48.
export const INTRO = "Four agents, one site each: Grok on X, Codex\non Reddit, Muse on Threads, agy on YouTube.";
export const SUMMARY = [
  "Dune: Part Three. All four lean that way.",
  "",
  "- X: praised as one director's vision",
  "- Reddit: \"Dune 3 is so much better\"",
  "- Threads: viewers \"just blown away\"",
  "- YouTube: \"imperfect\" but \"commendable\"",
  "",
  "Doomsday has fans too, but splits people.",
  "From 25 posts and videos, not a poll.",
].join("\n");

// In the order Claude opens them. The last one is the session the story opens and watches.
// steps: ["say", text] | ["tool", title, kind] | ["done"] (ends the last tool) | ["gate"]
export const crew = [
  {
    agent: "grok", label: "X posts",
    brief: "Do people on X" + ASK,
    steps: [["tool", "Search X for posts about both films", "search"], ["gate"], ["done"], ["say", "Praise leans Dune.\n"]],
  },
  {
    agent: "codex", label: "Reddit threads",
    brief: "Do Reddit threads" + ASK,
    steps: [["tool", "Search Reddit for threads about both films", "search"], ["gate"], ["done"], ["say", "Reddit leans Dune; Doomsday divides.\n"]],
  },
  {
    agent: "muse", label: "Threads posts",
    brief: "Do Threads posts" + ASK,
    steps: [["tool", "Search Threads for posts about both films", "search"], ["gate"], ["done"], ["say", "Threads favors Dune over divided Doomsday.\n"]],
  },
  {
    agent: "agy", label: "YouTube reviews",
    brief: "Do YouTube reviewers" + ASK,
    steps: [
      ["tool", "Search YouTube for reviews of both films", "search"], ["gate"], ["done"],
      ["say", "Seven review videos checked.\nDoomsday: rushed and overstuffed.\nDune: the weakest of the three, still the better film.\nFlawed Dune 3 still beats panned Doomsday.\n"], ["gate"],
    ],
  },
];

export const files = {
  "project/README.md": "# movie-night\n\nProject folder for the demo story.\n",
};
// Stand-ins for the vendor CLIs, so the built-in launch profiles stay as shipped.
export const shims = { grok: "story grok", agy: "story agy", muse: "story muse" };
export const npx = { "codex-acp": "story codex" };

const GATES = "/tmp/shipgang-capture-gates";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function gate(name) {
  while (!existsSync(join(GATES, name))) await sleep(50);
}
export function open(name) {
  mkdirSync(GATES, { recursive: true });
  writeFileSync(join(GATES, name), "");
}
