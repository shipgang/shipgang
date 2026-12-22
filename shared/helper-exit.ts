// Exit codes a local helper uses for faults the user can fix. Its output is never shown: it can hold local paths.
export const PANEL_MODE_EXIT = 3;
export const PANEL_OWNER_EXIT = 4;

export function notVerified(exitCode?: number | null) {
  if (exitCode === PANEL_MODE_EXIT) return "Not sent · run chmod 700 ~/.shipgang-panel, then retry";
  if (exitCode === PANEL_OWNER_EXIT) return "Not sent · ~/.shipgang-panel is not a private folder you own; remove it, then retry";
  return "Not sent · pane verification unavailable";
}

// Older Node starts the bundles and fails later, at the first newer API, so refuse up front and say how to fix it.
const NODE_MAJOR = 22;
const NODE_MINOR = 18;
export function nodeProblem(version: string, then = "restart Claude Code") {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  if (major > NODE_MAJOR || (major === NODE_MAJOR && minor >= NODE_MINOR)) return;
  return "ShipGang needs Node.js " + NODE_MAJOR + "." + NODE_MINOR + " or newer; found " + version + ". Install a newer Node.js, put it first on PATH, then " + then + ".";
}
