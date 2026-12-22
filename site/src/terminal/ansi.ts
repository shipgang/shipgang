// Turns a tmux `capture-pane -e` screen into a grid of styled cells, so a frame ships as real text.
export type Style = {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
  strike?: boolean;
};
export type Cell = { ch: string; style: Style };
export type Grid = Cell[][];
type Crop = { x?: number; y?: number; width?: number; height?: number };

// The 16 base colours are the terminal theme's, not fixed values: they stay named (a0 to a15) and map to
// --sg-term-ansi-N, defaulting to a palette that stays readable on a dark frame.
const ANSI16 = [
  "3b3b3b", "f14c4c", "23d18b", "e5e510", "3b8eea", "d670d6", "29b8db", "e5e5e5",
  "8a8a8a", "f14c4c", "23d18b", "f5f543", "6aa9f0", "d670d6", "29b8db", "ffffff",
];
const BASE16 = ANSI16.map((_, n) => "a" + n);
const hex = (n: number) => n.toString(16).padStart(2, "0");

export function xterm256(n: number): string {
  if (n < 16) return BASE16[n];
  if (n < 232) {
    const level = (v: number) => (v ? 55 + v * 40 : 0);
    const i = n - 16;
    return hex(level(Math.floor(i / 36))) + hex(level(Math.floor(i / 6) % 6)) + hex(level(i % 6));
  }
  const grey = 8 + (n - 232) * 10;
  return hex(grey) + hex(grey) + hex(grey);
}

function extended(params: number[], i: number): [string | undefined, number] {
  if (params[i + 1] === 5) return [xterm256(params[i + 2] ?? 0), i + 2];
  if (params[i + 1] === 2) return [params.slice(i + 2, i + 5).map(v => hex(Math.max(0, Math.min(255, v ?? 0)))).join(""), i + 4];
  return [undefined, i];
}

function apply(style: Style, params: number[]): Style {
  const next = { ...style };
  if (!params.length) params = [0];
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    if (p === 0) for (const key of Object.keys(next) as (keyof Style)[]) delete next[key];
    else if (p === 1) next.bold = true;
    else if (p === 2) next.dim = true;
    else if (p === 3) next.italic = true;
    else if (p === 4) next.underline = true;
    else if (p === 7) next.inverse = true;
    else if (p === 9) next.strike = true;
    else if (p === 22) delete next.bold, delete next.dim;
    else if (p === 23) delete next.italic;
    else if (p === 24) delete next.underline;
    else if (p === 27) delete next.inverse;
    else if (p === 29) delete next.strike;
    else if (p >= 30 && p <= 37) next.fg = BASE16[p - 30];
    else if (p >= 90 && p <= 97) next.fg = BASE16[p - 90 + 8];
    else if (p >= 40 && p <= 47) next.bg = BASE16[p - 40];
    else if (p >= 100 && p <= 107) next.bg = BASE16[p - 100 + 8];
    else if (p === 39) delete next.fg;
    else if (p === 49) delete next.bg;
    else if (p === 38 || p === 48) {
      const [color, end] = extended(params, i);
      if (color) next[p === 38 ? "fg" : "bg"] = color;
      i = end;
    }
  }
  return next;
}

// Anything that is not SGR (titles, hyperlinks, cursor moves) is dropped: a frame carries only text and colour.
const ESCAPE = /\x1b\[([0-9;:]*)m|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[A-Za-z]|\x1b[()][0-9A-Za-z]|\x1b./g;

export function parse(text: string, cols: number, rows?: number): Grid {
  const lines = text.replace(/\r/g, "").replace(/\n$/, "").split("\n");
  let style: Style = {};
  const grid: Grid = [];
  for (const line of lines.slice(0, rows ?? lines.length)) {
    const row: Cell[] = [];
    let last = 0;
    const push = (chunk: string) => {
      for (const ch of chunk) if (row.length < cols && ch >= " ") row.push({ ch, style: resolve(style) });
    };
    for (const m of line.matchAll(ESCAPE)) {
      push(line.slice(last, m.index));
      if (m[1] !== undefined) style = apply(style, m[1].split(/[;:]/).filter(Boolean).map(Number));
      last = m.index + m[0].length;
    }
    push(line.slice(last));
    while (row.length < cols) row.push({ ch: " ", style: resolve(style, true) });
    grid.push(row);
  }
  while (rows && grid.length < rows) grid.push(Array.from({ length: cols }, () => ({ ch: " ", style: {} })));
  return grid;
}

// Padding past the line end keeps only a background, as a terminal paints it.
function resolve(style: Style, padding = false): Style {
  let { fg, bg } = style;
  if (style.inverse) [fg, bg] = [bg ?? "bg", fg ?? "fg"];
  if (padding) return bg ? { bg } : {};
  const out: Style = {};
  if (fg) out.fg = fg;
  if (bg) out.bg = bg;
  for (const key of ["bold", "dim", "italic", "underline", "strike"] as const) if (style[key]) out[key] = true;
  return out;
}

export function crop(grid: Grid, { x = 0, y = 0, width, height }: Crop): Grid {
  return grid.slice(y, height === undefined ? undefined : y + height).map(row => row.slice(x, width === undefined ? undefined : x + width));
}

export function classes(style: Style): string {
  const names: string[] = [];
  if (style.fg) names.push("t-f-" + style.fg);
  if (style.bg) names.push("t-b-" + style.bg);
  if (style.bold) names.push("t-bo");
  if (style.dim) names.push("t-di");
  if (style.italic) names.push("t-it");
  if (style.underline) names.push("t-un");
  if (style.strike) names.push("t-st");
  return names.join(" ");
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// Outside ASCII a font may lack the glyph and fall back to a wider one; a one-cell box keeps the grid.
const cell = (s: string) => escapeHtml(s).replace(/[^\x00-\x7e]/gu, ch => '<span class="t-w">' + ch + "</span>");

export function toHtml(grid: Grid): string {
  return grid
    .map(row => {
      let html = "";
      let current = "";
      let text = "";
      const flush = () => {
        if (text) html += current ? '<span class="' + current + '">' + cell(text) + "</span>" : cell(text);
        text = "";
      };
      for (const cell of row) {
        const name = classes(cell.style);
        if (name !== current) {
          flush();
          current = name;
        }
        text += cell.ch;
      }
      flush();
      return html;
    })
    .join("\n");
}

/** The background most cells share, so the frame's padding matches the screen. */
export function ground(grid: Grid): string | undefined {
  const counts = new Map<string | undefined, number>();
  for (const row of grid) for (const c of row) counts.set(c.style.bg, (counts.get(c.style.bg) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

export function toText(grid: Grid): string {
  return grid.map(row => row.map(c => c.ch).join("").trimEnd()).join("\n").replace(/\n+$/, "");
}

// Colours become classes, not style attributes, so the CSP needs no hash per colour.
export function colorCss(grids: Grid[], scope = ".sg-terminal"): string {
  const fg = new Set<string>();
  const bg = new Set<string>();
  for (const grid of grids) for (const row of grid) for (const { style } of row) {
    if (style.fg) fg.add(style.fg);
    if (style.bg) bg.add(style.bg);
  }
  const value = (c: string) => {
    if (c === "fg") return "var(--sg-term-ink)";
    if (c === "bg") return "var(--sg-term)";
    const n = /^a(\d+)$/.exec(c)?.[1];
    return n ? "var(--sg-term-ansi-" + n + ", #" + ANSI16[Number(n)] + ")" : "#" + c;
  };
  return [
    ...[...fg].sort().map(c => scope + " .t-f-" + c + "{color:" + value(c) + "}"),
    ...[...bg].sort().map(c => scope + " .t-b-" + c + "{background-color:" + value(c) + "}"),
  ].join("\n");
}
