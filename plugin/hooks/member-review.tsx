import type { EngineInterface, RenderInput } from "claude-code";
import type { MemberOffer, Planner } from "../types";
import { MAX_MESSAGE } from "../shared/limits";
import { clipLabel, ink, paneGrid, primaryAction } from "./appearance";
import { permissionLines } from "./composer";
import { reviewLayout } from "./map-layout";
import { quotedPath } from "./model";
import { summary } from "./map-data";
import { elevated } from "./native";
import { editOffer, previewMember, revise, startMember, switchWorkspace, validBrief } from "./planner";

type Pane = RenderInput<"Pane">;
const COMPACT = 36;
const MIN_ROWS = 5;
const SHORT_HASH = 8;
const EDIT_ROWS = 4;
const TALL_REVIEW = 20;
const RUN_LABEL = 20;

function policy(offer: MemberOffer) {
  if (offer.agent === "codex") return "Read-only mode · npx may download a separate Codex adapter and runtime.";
  if (offer.agent === "grok") return "Read-only sandbox · reads and network allowed.";
  return offer.role === "Builder" ? "New worktree at HEAD " + offer.base?.slice(0, SHORT_HASH)
    + " · file edits, no shell. Uncommitted changes excluded. Kept after run. Not a sandbox." : "Read, Glob and Grep only.";
}

export function review($: EngineInterface, e: Pane, offer: MemberOffer, p: Planner) {
  const { Box, Text, Button, Input } = $.ui.resolve(e);
  const { agent, role, mode, preview } = offer;
  const native = agent === "claude";
  const high = native && elevated(mode);
  const warning = high || role === "Builder";
  const { bodyColumns, scroll, placement } = e.props;
  const { inset, field } = paneGrid(e);
  const compact = bodyColumns < COMPACT;
  const gap = scroll.bodyRows >= TALL_REVIEW ? inset : 0;
  const rows = scroll.bodyRows - (placement === "dock" && scroll.bodyRows > MIN_ROWS ? 2 : 1);
  const layout = reviewLayout();
  if (!layout) return <Text>Plan roles needs 24 × 5</Text>;
  const position = (p.slots ?? []).findIndex(s => s.id === offer.slot);
  if (position < 0) return <Box paddingX={inset} justifyContent="space-between">
    <Text color="warning">Role removed</Text><Button plain key="offer-back" onPress={() => revise($, { offer: undefined })}>‹ Plan</Button>
  </Box>;
  const path = quotedPath(offer.workspace ?? offer.cwd);
  const model = offer.model === "inherit" ? summary(offer.parentModel) : offer.model;
  const access = native ? "Claude background · " + model + " · " + mode : "ACP · permission requests declined. No full-access fallback.";
  const output = offer.report ? "ShipGang saves this result privately in reports/<UUID>.md under ShipGang home, not the project" : "Reply only";
  const reviewText = [offer.name + " · " + offer.alias + " · " + agent, access, policy(offer), output, ...(high ? [mode + " may approve changes without asking."] : []),
      "Project: " + path, "One member · uses your account and may cost money. Not a board assignment.", "", offer.brief].join("\n");
  const lines = permissionLines(reviewText, bodyColumns - 2, true);
  const height = Math.max(1, rows - 2);
  const pages = Math.ceil(lines.length / height);
  const show = (page: number) => previewMember($, offer, layout, page, pages);
  if (preview) {
    const page = preview.layout === layout ? preview.page : 0;
    const last = page === pages - 1 && preview.pages === pages && preview.layout === layout;
    const commit = <Button plain key="member-confirm" onPress={() => startMember($, offer)}><Text bold color="warning">Run #{position + 1}{!!inset && " · " + clipLabel(offer.name, RUN_LABEL)}</Text></Button>;
    if (warning && last && offer.approved) return <Box flexDirection="column" paddingX={inset}>
      <Text color="warning" bold>{compact ? "Mode" : high ? "Elevated" : "Worktree"} · {mode}</Text>
      <Text>{high ? "May act without asking." : "Edits in new worktree"}</Text>
      <Text wrap="truncate-end">{offer.name} · {model}</Text>
      <Box justifyContent="space-between">{commit}<Button plain key="risk-back" onPress={() => show(page)}>Back</Button></Box>
    </Box>;
    const visible = lines.slice(page * height, (page + 1) * height);
    const spare = height - visible.length;
    return <Box flexDirection="column" paddingX={inset}>
      <Box justifyContent="space-between" marginBottom={spare >= 2 ? inset : 0}>
        <Button plain key="member-edit" onPress={() => editOffer($, offer, {})}>‹ Edit</Button>
        <Text bold color={warning ? "warning" : "suggestion"}>{role} {page + 1}/{pages}</Text>
      </Box>
      {visible.map((line, i) => <Text key={String(i)}>{line || " "}</Text>)}
      <Box justifyContent="space-between" marginTop={spare > 0 ? inset : 0}>
        {last && !warning ? commit
          : <Text dimColor>{agent}</Text>}
        {page > 0 && <Button plain key="member-prev" onPress={() => show(page - 1)}>Prev</Button>}
        {last && warning && <Button plain key="risk-review" onPress={() => previewMember($, offer, layout, page, pages, true)}>{compact ? "Accept ›" : "I reviewed access ›"}</Button>}
        {!last && <Button plain key="member-next" onPress={() => show(preview.layout !== layout ? 0 : page + 1)}>{preview.layout !== layout ? "Restart" : "Next ›"}</Button>}
      </Box>
    </Box>;
  }
  const edit = (text: string) => editOffer($, offer, { brief: text.slice(0, MAX_MESSAGE + 1) });
  if (offer.goalConflict) return <Box flexDirection="column">
    <Box paddingX={inset} justifyContent="space-between"><Button plain key="offer-back" onPress={() => revise($, { offer: undefined })}>‹ Plan</Button>
      {validBrief(offer.brief) && <Button plain key="keep-task" onPress={() => editOffer($, offer, { goalConflict: false })}>Use exact task</Button>}</Box>
    <Box paddingX={inset} marginBottom={inset}><Text bold color="warning">Goal changed · edit task</Text></Box>
    <Input key="member-brief" label={field("Task")} value={offer.brief} rows={2} submitLabel="edit" onInput={edit} onSubmit={edit} />
    <Box paddingX={inset} marginTop={inset}><Text>New goal (not added): {p.goal}</Text></Box>
  </Box>;
  const topReview = compact || scroll.bodyRows < TALL_REVIEW || !!offer.report;
  const reviewLabel = high ? (topReview ? "Review access ›" : "Review elevated access ›") : "Preview run ›";
  const next = validBrief(offer.brief) && <Button plain key="member-start" onPress={() => show(0)}>
    {topReview ? <Text bold color="suggestion">{inset ? reviewLabel : "Review ›"}</Text>
      : <Text {...primaryAction}> {reviewLabel} </Text>}</Button>;
  return <Box flexDirection="column">
    <Box paddingX={inset} justifyContent="space-between"><Button plain key="offer-back" onPress={() => revise($, { offer: undefined })}>‹ Plan</Button>
      {!compact && <Text bold>{role} · {agent}</Text>}{topReview && next}</Box>
    {compact && <Text bold>{role} · {agent}</Text>}
    <Box flexDirection="column" backgroundColor={ink.surface} marginTop={gap} marginBottom={inset}>
      <Input key="member-brief" label={field("Brief")} value={offer.brief} rows={Math.max(1, Math.min(EDIT_ROWS, rows - 3))} submitLabel="edit" onInput={edit} onSubmit={edit} />
    </Box>
    <Box flexDirection="column" paddingX={inset}>
      {!next && <Text color="warning">Enter a visible brief up to {MAX_MESSAGE} characters</Text>}
      {p.notice && <Text color="warning">{p.notice}</Text>}
      <Text dimColor>WORKSPACE</Text>
      <Text>{path}</Text>
      {role !== "Builder" && p.slots?.map((s, i) => {
        const tree = p.attempts?.[s.id]?.builder;
        return tree && <Button plain key={"offer-tree:" + i} onPress={() => switchWorkspace($, offer, tree)}>
          {tree === offer.tree ? "Use original project" : "Use " + s.name + " · " + s.id.slice(0, SHORT_HASH) + " worktree"}</Button>;
      })}
      {native && <Box gap={1} flexWrap="wrap">{(["inherit", "opus", "sonnet", "haiku"] as const).map(id => id === offer.model
        ? <Text bold>● {id}</Text> : <Button plain key={"model:" + id} onPress={() => editOffer($, offer, { model: id })}>{id}</Button>)}</Box>}
      <Box marginTop={gap}><Text dimColor>ACCESS · {output}</Text></Box>
      <Text>{access}</Text>
      <Text color="warning">{policy(offer)}</Text>
      {!topReview && <Box marginTop={gap} gap={2} justifyContent="flex-end">{next && !!inset && <Text dimColor>Not started yet</Text>}{next}</Box>}
    </Box>
  </Box>;
}
