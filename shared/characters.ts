// Check context without rewriting the address or the delivered message.
export function hiddenCharacters(text: string) {
  const visible = text
    .replace(/(?<=\p{Extended_Pictographic}\p{Emoji_Modifier}?[\uFE0E\uFE0F]?)\u200D(?=\p{Extended_Pictographic})/gu, "")
    .replace(/(?<=\p{Extended_Pictographic})[\uFE0E\uFE0F]/gu, "")
    .replace(/(?<=\p{Script=Arabic})[\u200C\u200D](?=\p{Script=Arabic})/gu, "")
    .replace(/(?<=[\u094D\u09CD\u0A4D\u0ACD\u0B4D\u0BCD\u0C4D\u0CCD\u0D4D])[\u200C\u200D](?=\p{L})/gu, "");
  return /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\u2800]/u.test(visible);
}
