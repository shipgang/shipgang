import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fontace } from "fontace";
import { test } from "node:test";
import { classes, crop, parse, toHtml, toText, xterm256 } from "../src/terminal/ansi.ts";
import { frames } from "../src/captures/frames.ts";
import { terminalColors } from "../scripts/terminal-colors.mjs";

const dir = new URL("../src/captures/", import.meta.url);
const geometry = JSON.parse(readFileSync(new URL("frames.json", dir), "utf8"));

test("SGR state carries across cells and lines, other escapes are dropped", () => {
  const grid = parse("\x1b[1;38;2;215;119;87mA\x1b[0mb\x1b]8;;file:///x\x07c\n\x1b[7md", 3, 2);
  assert.deepEqual(grid[0].map(c => c.ch).join(""), "Abc");
  assert.deepEqual(grid[0][0].style, { fg: "d77757", bold: true });
  assert.deepEqual(grid[0][1].style, {});
  assert.deepEqual(grid[1][0].style, { fg: "bg", bg: "fg" });
  assert.equal(grid[1].length, 3);
});

test("base colours stay theme names, 256 and true colours become hex", () => {
  assert.equal(parse("\x1b[34mx", 1)[0][0].style.fg, "a4");
  assert.equal(parse("\x1b[38;5;12mx", 1)[0][0].style.fg, "a12");
  assert.equal(xterm256(196), "ff0000");
  assert.equal(xterm256(244), "808080");
  assert.equal(classes({ fg: "a4", bold: true, dim: true }), "t-f-a4 t-bo t-di");
});

test("crop keeps a window of the grid and HTML is escaped", () => {
  const grid = parse("ab<d\nefgh", 4, 2);
  assert.equal(toText(crop(grid, { x: 1, width: 2, height: 1 })), "b<");
  assert.equal(toHtml(parse("\x1b[31m<&>", 3)), '<span class="t-f-a1">&lt;&amp;&gt;</span>');
});

test("every capture has words, a size and the colours it uses", () => {
  const ansi = readdirSync(dir).filter(f => f.endsWith(".ansi")).map(f => f.slice(0, -5)).sort();
  assert.deepEqual(ansi, Object.keys(geometry).sort());
  assert.deepEqual(Object.keys(frames).sort(), ansi);
  for (const [name, text] of Object.entries(frames)) if ("view" in text && text.view === "pane") assert.ok(geometry[name].dock, name);
  assert.equal(readFileSync(new URL("colors.css", dir), "utf8"), terminalColors(), "rerun node scripts/terminal-colors.mjs");
});

test("captures hold sample data only", () => {
  for (const name of Object.keys(geometry)) {
    const text = toText(parse(readFileSync(new URL(name + ".ansi", dir), "utf8"), geometry[name].cols, geometry[name].rows));
    assert.doesNotMatch(text, /\/Users\/|\/private\/|\/tmp\//, name);
    assert.doesNotMatch(text, /Claude Code v\d|Usage Billing|▐▛███▛█/, name + " shows the Claude Code banner");
    assert.doesNotMatch(text, /claude-(opus|sonnet|haiku|fable)|\b(Opus|Sonnet|Haiku|Fable) \d/, name + " names a model");
  }
});

test("the frame font has every character the captures use, in both weights, under 30 KB", () => {
  const fonts = new URL("../src/fonts/", import.meta.url);
  const used = new Set<number>();
  for (const name of readdirSync(dir).filter(f => f.endsWith(".ansi"))) {
    for (const ch of readFileSync(new URL(name, dir), "utf8").replace(/\x1b\[[0-9;:?]*[A-Za-z]/g, "")) {
      if (ch !== "\n") used.add(ch.codePointAt(0)!);
    }
  }
  let bytes = 0;
  for (const weight of ["regular", "bold"]) {
    const file = readFileSync(new URL(`shipgang-term-${weight}.woff2`, fonts));
    bytes += file.length;
    const font = fontace(file);
    assert.equal(font.format, "woff2");
    // fontace defaults to every code point for a missing cmap and includes the format 4 end marker.
    assert.notEqual(font.unicodeRange, "U+0-10FFFF");
    const ranges = font.unicodeRangeArray.map(range => range.slice(2).split("-").map(n => parseInt(n, 16)));
    const missing = [...used].filter(c => c === 0xffff || !ranges.some(([start, end = start]) => start <= c && c <= end))
      .map(c => String.fromCodePoint(c) + " U+" + c.toString(16).toUpperCase());
    assert.deepEqual(missing, [], `${weight} lacks characters; run scripts/term-font.py`);
  }
  assert.ok(bytes < 30_000, `frame fonts are ${bytes} bytes`);
});
