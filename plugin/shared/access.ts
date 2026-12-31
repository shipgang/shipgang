const choices: Record<string, Record<string, string>> = {
  grok: {
    auto: "Auto-review · Grok checks actions and may ask",
    "always-approve": "Always approve · tools can run without asking",
  },
  agy: {
    auto: "Auto · no prompts, no ShipGang sandbox",
    default: "Default · CLI rules, no ShipGang sandbox",
    "accept-edits": "Accept edits · no ShipGang sandbox",
    plan: "Plan · no ShipGang sandbox",
  },
  muse: {
    allowAll: "Allow all · no sandbox, no approval",
    onRequest: "On request · sandbox disabled",
    promptUnmatched: "Ask for unmatched actions · sandbox disabled",
    denyUnmatched: "Deny unmatched actions · sandbox disabled",
  },
  codex: {
    "agent-full-access": "Full access · no sandbox, no approval",
    "read-only": "Read-only · Codex controls access",
    "workspace-write": "Workspace write · Codex controls access",
    agent: "Agent · Codex controls access",
  },
};

// After an update the server can run an older build than the pane until it reconnects. Its labels are shown as sent,
// but where they differ from this build's, the pane cannot tell what another choice would mean, so it offers none.
export function lockUnconfirmed<T extends { agent: string; permission?: string; policy: string; locked?: true }>(item: T): T {
  const { locked: _, ...rest } = item;
  return (item.permission === undefined || permissionLabel(item.agent, item.permission) === item.policy ? rest : { ...rest, locked: true }) as T;
}

export function permissions(agent: string) {
  return Object.hasOwn(choices, agent) ? Object.keys(choices[agent]!) : [];
}

export function permissionOf(agent: string, label: string) {
  return permissions(agent).find(value => choices[agent]![value] === label);
}

export function permissionLabel(agent: string, value: string) {
  return permissions(agent).includes(value) ? choices[agent]?.[value] : undefined;
}
