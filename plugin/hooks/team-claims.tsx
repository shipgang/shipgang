import type { EngineInterface, RenderInput } from "claude-code";
import type { TeamClaim, TeamTask, TeamUI } from "../types";
import { quotedPath } from "./model";
import { MAX_REASON, numberOf } from "./team-forms";
import { apply, change, field, go, openTask } from "./team-state";
import { readable } from "./team-wire";
import { workerId } from "./team-workers";

type Pane = RenderInput<"Pane">;
const MAX_PATHS = 8;
const MAX_PATH = 512;
const ADVISORY = "Advisory only · does not block writes or runs.";

function pathIssue(paths: string[]) {
  if (!paths.length || paths.length > MAX_PATHS) return "Enter 1–8 paths, one per line";
  for (const path of paths) {
    if (!readable(path) || path !== path.trim() || new TextEncoder().encode(path).length > MAX_PATH) return "Use visible paths up to 512 bytes without outer spaces";
    const parts = path.split("/");
    if (/^(?:\/|[A-Za-z]:)/.test(path) || path.includes("\\") || parts.includes("..") || !parts.some(p => p && p !== ".")) {
      return "Use workspace-relative paths without ..";
    }
  }
}

export function claimTask($: EngineInterface, e: Pane, ui: TeamUI, t: TeamTask) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const { form, snapshot } = ui;
  const current = snapshot?.current;
  const allowed = current?.mode === "owner" && current.remaining !== 0;
  const id = t.id;
  if (!form) return <Box gap={1} flexWrap="wrap">
    <Button plain key="team-task-claims" onPress={() => go($, { tab: "claims", id }, [], ui.back)}>File claims</Button>
    {allowed && <Button key="team-claim" onPress={() => change($, ui, { form: {
      kind: "claim", id, revision: current.revision, taskRevision: t.revision,
    } })}>Claim paths…</Button>}
  </Box>;
  if (form.kind !== "claim") return;
  const text = form.text ?? "";
  const paths = text.split("\n").filter(Boolean);
  const edit = (text: string) => field($, ui, { text });
  const stale = !allowed || form.id !== id || form.taskRevision !== t.revision || form.revision !== current.revision;
  const issue = pathIssue(paths);
  return <Box flexDirection="column">
    <Text bold>Claim paths · #{id} · 30 minutes</Text>
    <Text dimColor>{ADVISORY} Stale claims stay reserved.</Text>
    <Input key="team-paths" label="Paths" placeholder="One relative path per line" value={text} rows={3}
      submitLabel="edit" onInput={edit} onSubmit={edit} />
    {stale ? <Text color="warning">Board changed · cancel and review again</Text> : issue && <Text dimColor>{issue}</Text>}
    <Box gap={1} flexWrap="wrap">
      <Button key="team-discard" onPress={() => change($, ui, { form: undefined })}>Cancel</Button>
      {!stale && !issue && <Button key="team-confirm-claim" onPress={() => apply($, ui, { op: "claim", id, paths })}>Claim paths</Button>}
    </Box>
  </Box>;
}

function details($: EngineInterface, e: Pane, row: TeamClaim) {
  const { Box, Text } = $.ui.resolve(e);
  const owner = row.instance ? "Worker · " + workerId(row.instance) : row.owner === "user" ? "You" : row.owner;
  return <Box flexDirection="column">
    <Text bold>Claim {row.claim} · {owner} · task #{row.id} · attempt {row.attempt}</Text>
    {row.paths.map(path => <Text key={path}>{quotedPath(path)}</Text>)}
    <Text color={row.stale ? "warning" : "inactive"}>{row.stale ? "Stale · still reserved" : "Expires"} · {new Date(row.expires).toLocaleString()}</Text>
  </Box>;
}

export function claims($: EngineInterface, e: Pane, ui: TeamUI) {
  const { Box, Button, Input, Text } = $.ui.resolve(e);
  const { current, claims: rows } = ui.snapshot!;
  const { form, query } = ui;
  const writable = current?.mode === "owner" && current.remaining !== 0;
  if (form?.kind === "revoke_claim") {
    const row = rows?.find(r => r.claim === form.claim && r.version === form.version && r.id === form.id);
    const reason = form.reason ?? "";
    const edit = (reason: string) => field($, ui, { reason });
    const valid = readable(reason) && reason.trim() && !reason.includes("\n") && reason.length <= MAX_REASON;
    return <Box flexDirection="column">
      <Button key="team-discard" onPress={() => change($, ui, { form: undefined })}>Cancel</Button>
      {!row || !writable || form.revision !== current.revision ? <Text color="warning">Claim or board changed · cancel and review again</Text>
        : <Box flexDirection="column">
          {details($, e, row)}
          <Text color="warning">Revoke all these paths? Check with the owner first. This does not stop their work.</Text>
          <Input key="team-reason" label="Reason" value={reason} submitLabel="edit" onInput={edit} onSubmit={edit} />
          {valid ? <Button key="team-confirm-revoke" onPress={() => apply($, ui, {
            op: "revoke_claim", claim: row.claim, version: row.version, reason,
          })}>Confirm revoke</Button> : <Text dimColor>Enter a reason · one line, up to 512 characters</Text>}
        </Box>}
    </Box>;
  }
  if (!rows) return <Text color="warning">File claims unavailable · check server support</Text>;
  const lookup = (value: string) => change($, ui, { lookup: value });
  const id = numberOf(ui.lookup);
  return <Box flexDirection="column">
    <Text dimColor>{ADVISORY} Open a task to claim paths.</Text>
    {query.id && <Box gap={1} flexWrap="wrap">
      <Button key="team-claims-task" onPress={() => openTask($, ui, query.id!)}>Task #{query.id}</Button>
      <Button key="team-claims-all" onPress={() => go($, { tab: "claims" })}>All claims</Button>
    </Box>}
    <Box gap={1}>
      <Box flexGrow={1} flexShrink={1}>
        <Input key="team-lookup" label="Filter" placeholder="Task #" value={ui.lookup} submitLabel="edit" onInput={lookup} onSubmit={lookup} />
      </Box>
      {id && <Button key="team-claims-filter" onPress={() => go($, { tab: "claims", id })}>Filter</Button>}
    </Box>
    {!rows.length && <Text dimColor>No claims{query.id ? " for #" + query.id : " on this page"}</Text>}
    {rows.map(row => {
      const { claim, version, id } = row;
      const own = row.owner === "user" && !row.instance;
      return <Box key={String(claim)} flexDirection="column" marginTop={1}>
        {details($, e, row)}
        <Box gap={1} flexWrap="wrap">
          {id !== query.id && <Button plain key={"team-claim-task:" + claim} onPress={() => openTask($, ui, id)}>View #{id}</Button>}
          {writable && own && !row.stale && <Button key={"team-renew:" + claim} onPress={() => apply($, ui, { op: "renew_claim", claim, version })}>Renew 30 min</Button>}
          {writable && own && <Button key={"team-release:" + claim} onPress={() => apply($, ui, { op: "release_claim", claim, version })}>Release</Button>}
          {writable && !own && <Button key={"team-revoke:" + claim} onPress={() => change($, ui, { form: {
            kind: "revoke_claim", revision: current.revision, claim, version, id,
          } })}>Revoke…</Button>}
        </Box>
      </Box>;
    })}
  </Box>;
}
