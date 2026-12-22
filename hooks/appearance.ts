import type { RenderInput } from "claude-code";

export const ink = {
  focus: "merged",
  accent: "claude",
  running: "success",
  quiet: "inactive",
  // The terminal resolves this host key even though it is outside the ThemeKey shorthand.
  surface: "userMessageBackground",
  muted: "subtle",
  onAccent: "inverseText",
} as const;

export const marker = "›";

export const labelCells = (value: string) => value.replace(/[^ -~·…]/gu, "xx").length;

// Terminal buttons can wrap despite Text.wrap. Budget non-ASCII conservatively and keep graphemes intact.
export function clipLabel(value: string, cells: number) {
  if (cells < 1) return "";
  if (/^[ -~]*$/.test(value)) return value.length <= cells ? value : value.slice(0, cells - 1) + "…";
  let used = 0;
  for (const { index, segment } of new Intl.Segmenter().segment(value)) {
    used += labelCells(segment);
    if (used > cells || (used === cells && index + segment.length < value.length)) return value.slice(0, index) + "…";
  }
  return value;
}

const FRAME_COLUMNS = 46;
const FRAME_ROWS = 17;

export function spacious(e: RenderInput<"Pane">) {
  return e.props.bodyColumns >= FRAME_COLUMNS && e.props.scroll.bodyRows >= FRAME_ROWS;
}

export function paneGrid(e: RenderInput<"Pane">) {
  const inset = spacious(e) ? 1 : 0;
  const width = e.props.bodyColumns - 2 * inset;
  // The terminal measures Input against the whole pane. Side padding can hide the caret on wrap.
  const field = (label: string) => inset ? " " + label : label;
  return { inset, width, field };
}

export const primaryAction = { backgroundColor: ink.accent, color: ink.onAccent, bold: true } as const;

export const panel = { borderStyle: "round", borderDimColor: true, paddingX: 1 } as const;
