/** Keeps only the picture of a WebP from Chrome: it adds a colour profile, and published pictures carry no metadata. */
export function pictureOnly(webp) {
  const chunks = new Map();
  for (let at = 12; at + 8 <= webp.length; ) {
    const size = webp.readUInt32LE(at + 4);
    const end = at + 8 + size + (size & 1);
    chunks.set(webp.toString("latin1", at, at + 4), webp.subarray(at, end));
    at = end;
  }
  const picture = chunks.get("VP8 ");
  if (!picture) throw new Error("no lossy picture chunk in the WebP from Chrome");
  const kept = [picture];
  const alpha = chunks.get("ALPH");
  if (alpha) {
    // Transparency needs the extended header; of its flags only "has alpha" stays set.
    const header = Buffer.from(chunks.get("VP8X"));
    header[8] = 0x10;
    kept.unshift(header, alpha);
  }
  const head = Buffer.alloc(12);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(4 + kept.reduce((sum, chunk) => sum + chunk.length, 0), 4);
  head.write("WEBP", 8, "latin1");
  return Buffer.concat([head, ...kept]);
}
