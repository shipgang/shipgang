import type { RenderInput } from "claude-code";

const MIN_WIDTH = 24;
const MIN_ROWS = 5;
// The draft needs five rows even when a dock reserves two for navigation.
export const DRAFT_ONLY_ROWS = MIN_ROWS + 1;
let layout = "";
let generation = 0;

// Only Pane renders report dimensions. Resizing away and back must not revive consent.
export function observeLayout(e: RenderInput<"Pane">, visible: string) {
  const { bodyColumns, placement, scroll } = e.props;
  const next = visible && bodyColumns >= MIN_WIDTH && scroll.bodyRows >= MIN_ROWS
    ? [visible, bodyColumns, placement, scroll.bodyRows].join(":") : "";
  if (next !== layout) { layout = next; generation++; }
  return reviewLayout();
}

export function reviewLayout() { return layout && layout + ":" + generation; }
