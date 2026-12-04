/**
 * Figures in the mono font (DM Mono) with the two marks it draws badly for numbers: its comma takes a whole letter's
 * width, so a decimal comma reads as a gap (“21 , 4”), and its zero is slashed, so a zero on its own reads as “Ø”
 * (“Ø kWh”). Those two are drawn in the sans font instead; every other letter stays mono.
 */
export interface MonoFigurePart {
  text: string;
  /** Drawn in the sans font. */
  plain: boolean;
}

const DIGIT = /[0-9]/;
// What a zero stands beside when it is part of a word or a longer number.
const NEAR_ZERO = /[0-9A-Za-z\u00C0-\u024F.,]/;

/** The parts of a mono text, with a decimal comma and a lone zero marked to draw plain; one part when there are none. */
export function monoFigureParts(text: string): MonoFigurePart[] {
  const parts: MonoFigurePart[] = [];
  let at = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    const before = text[i - 1] ?? '';
    const after = text[i + 1] ?? '';
    // A comma between two digits, or a zero with no letter, digit or mark of a number beside it.
    const mark =
      (ch === ',' && DIGIT.test(before) && DIGIT.test(after)) ||
      (ch === '0' && !NEAR_ZERO.test(before) && !NEAR_ZERO.test(after));
    if (!mark) continue;
    if (i > at) parts.push({ text: text.slice(at, i), plain: false });
    parts.push({ text: ch, plain: true });
    at = i + 1;
  }
  if (at < text.length || parts.length === 0) parts.push({ text: text.slice(at), plain: false });
  return parts;
}
