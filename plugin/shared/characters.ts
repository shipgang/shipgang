// Marks that shape what is drawn: emoji sequences, and joiners within Arabic and Indic words.
const SHAPING = String.raw`(?<=\p{Extended_Pictographic}\p{Emoji_Modifier}?[\uFE0E\uFE0F]?)\u200D(?=\p{Extended_Pictographic})`
  + String.raw`|(?<=\p{Extended_Pictographic})[\uFE0E\uFE0F]`
  + String.raw`|(?<=[0-9#*])\uFE0F(?=\u20E3)`
  + String.raw`|(?<=\p{Script=Arabic})[\u200C\u200D](?=\p{Script=Arabic})`
  + String.raw`|(?<=[\u094D\u09CD\u0A4D\u0ACD\u0B4D\u0BCD\u0C4D\u0CCD\u0D4D])[\u200C\u200D](?=\p{L})`;
const HIDDEN = new RegExp("(" + SHAPING + ")|[\\p{Default_Ignorable_Code_Point}\\p{Cf}\\p{Cs}\\p{Zl}\\p{Zp}\\u2800]", "gu");

/** The text without what a reader cannot see, keeping the marks that shape what is drawn. */
export const withoutHidden = (text: string) => text.replace(HIDDEN, (_, shaping?: string) => shaping ?? "");

// Check context without rewriting the address or the delivered message.
export const hiddenCharacters = (text: string) => withoutHidden(text) !== text;
