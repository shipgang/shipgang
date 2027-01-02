# Builds the frames' monospace font: DejaVu Sans Mono cut down to the characters the captures use.
# DejaVu lacks two glyphs Claude Code prints, so they are drawn here from shapes the font already has.
# Run: uv run --with fonttools --with brotli python scripts/term-font.py <dejavu-fonts-ttf-2.37/ttf>
import re, sys
from pathlib import Path
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont

site = Path(__file__).resolve().parent.parent
captures = site / "src" / "captures"
out = site / "src" / "fonts"
FAMILY = "ShipGang Term"  # the Bitstream Vera licence forbids keeping "Vera" in a modified font's name

text = "".join(p.read_text(encoding="utf-8") for p in sorted(captures.glob("*.ansi")))
text += "é"  # Claude Code picks its closing word at random, and some say "Sautéed"
chars = sorted({ord(c) for c in re.sub(r"\x1b\[[0-9;:?]*[A-Za-z]", "", text) if c != "\n"})


def add(font, code, name, draw):
    pen = TTGlyphPen(font.getGlyphSet())
    draw(pen)
    glyph = pen.glyph()
    order = font.getGlyphOrder() + [name]
    font.setGlyphOrder(order)
    font["glyf"].setGlyphOrder(order)
    font["glyf"][name] = glyph
    font["hmtx"][name] = (font["hmtx"]["M"][0], 0)
    for table in font["cmap"].tables:
        if table.isUnicode():
            table.cmap[code] = name


def rect(pen, x0, y0, x1, y1):
    pen.moveTo((x0, y0)); pen.lineTo((x0, y1)); pen.lineTo((x1, y1)); pen.lineTo((x1, y0)); pen.closePath()


def build(source, style, bars):
    font = TTFont(source)
    cmap = font.getBestCmap()
    corner = cmap[0x2514]  # └ stands in for ⎿, the tree corner under each tool call
    add(font, 0x23BF, "uni23BF", lambda pen: font.getGlyphSet()[corner].draw(pen))
    advance = font["hmtx"]["M"][0]
    glyf = font["glyf"]
    glyf["H"].recalcBounds(glyf)
    cap = glyf["H"].yMax
    def pause(pen):
        for left in (0.22, 0.58):
            rect(pen, round(advance * left), 0, round(advance * (left + bars)), cap)
    add(font, 0x23F8, "uni23F8", pause)
    missing = [hex(c) for c in chars if c not in font.getBestCmap()]
    if missing:
        sys.exit(f"{source.name} lacks {' '.join(missing)}")
    names = font["name"]
    for record in list(names.names):
        if record.nameID in (16, 17, 18, 21, 22):
            names.removeNames(nameID=record.nameID)
    full = FAMILY if style == "Regular" else f"{FAMILY} {style}"
    for nid, value in {1: FAMILY, 2: style, 3: f"{FAMILY}:{style}", 4: full, 6: f"ShipGangTerm-{style}"}.items():
        names.setName(value, nid, 3, 1, 0x409)
        names.setName(value, nid, 1, 0, 0)
    options = Options()
    options.flavor = "woff2"
    options.layout_features = []
    options.hinting = False
    options.desubroutinize = True
    options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
    options.name_languages = [0x409, 0]
    subsetter = Subsetter(options)
    subsetter.populate(unicodes=chars)
    subsetter.subset(font)
    target = out / f"shipgang-term-{style.lower()}.woff2"
    font.flavor = "woff2"
    font.save(target)
    print(f"{target.name}: {len(chars)} characters, {target.stat().st_size} bytes")


ttf = Path(sys.argv[1])
build(ttf / "DejaVuSansMono.ttf", "Regular", 0.18)
build(ttf / "DejaVuSansMono-Bold.ttf", "Bold", 0.22)
