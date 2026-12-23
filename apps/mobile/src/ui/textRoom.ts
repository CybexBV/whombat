/**
 * How wide words are in the app's font, so a row knows before it is drawn whether a button has room beside its name.
 * React Native breaks a word that doesn't fit in the middle, and says a text's width only after the first frame.
 *
 *   const room = useTextRoom();
 *   room.beside({ inset: 58, lead: 56, end: room.button('Connect'), words: [{ text: 'HomeWizard', size: 16 }] })
 */
import { useWindowDimensions } from 'react-native';
import { usePageFrame } from './screenShape';

/** As far as the app's text grows with the person's size (`theme/Text.tsx`). */
export const MAX_TEXT_SCALE = 1.6;

/**
 * Bricolage Grotesque's letters from the space to `~`, in hundredths of the size: the widest of the four weights, so the
 * answer is never too narrow. `textRoom.test.ts` holds this to the font's own file.
 */
export const LETTERS = [
  26, 30, 36, 63, 65, 98, 76, 18, 33, 32, 44, 53, 20, 36, 24, 37, 67, 35, 61, 61, 63, 61, 66, 51, 66, 66, 25,
  22, 53, 53, 53, 43, 99, 70, 69, 68, 70, 63, 60, 73, 73, 30, 38, 69, 51, 94, 78, 73, 65, 73, 68, 66, 58, 73,
  68, 99, 70, 65, 58, 33, 36, 32, 58, 59, 29, 59, 64, 57, 64, 59, 40, 61, 64, 28, 29, 60, 28, 95, 64, 61, 64,
  64, 44, 55, 40, 63, 58, 87, 57, 61, 53, 36, 28, 35, 53,
] as const;
/** A curly quote, a middle dot; anything else unknown counts as a wide letter. */
const OTHERS: Readonly<Record<string, number>> = {
  '’': 21,
  '‘': 21,
  '·': 26,
  '“': 40,
  '”': 40,
  '…': 77,
  '−': 53,
};
const WIDE = 80;

/** The width of a line of words at `size`, before the person's text size. */
export function textWidth(text: string, size: number): number {
  let sum = 0;
  for (const letter of text.normalize('NFD').replace(/\p{M}/gu, ''))
    sum += LETTERS[(letter.codePointAt(0) ?? 0) - 32] ?? OTHERS[letter] ?? WIDE;
  return (sum * size) / 100;
}

/** The widest piece that can't be broken: a word, or its part up to a hyphen before a letter. */
export const widestWord = (text: string, size: number): number =>
  Math.max(0, ...text.split(/\s+|(?<=-)(?=\p{L})/u).map((word) => textWidth(word, size)));

export interface RowWords {
  text: string | null | undefined;
  size: number;
}
export interface RowRoom {
  /** What the page, the card and the row keep free at both sides together. */
  inset: number;
  /** Before the words: a logo and its gap. */
  lead: number;
  /** After them, without its gap. */
  end: number;
  gap?: number;
  words: readonly RowWords[];
}
/** Fewer letters than this on a line read badly, even when each word fits. */
const LEAST = 84;
/** More lines than this in a column beside a button read better across the whole row. */
const MOST_LINES = 5;
/** What the ends of lines leave empty where words wrap. */
const RAGGED = 1.15;
/** A hair for rounding, and for a phone that draws bold text. */
const SLACK = 1.04;

/** Whether the words read well, and unbroken, with what is after them beside them on a page `width` wide. */
export function fitsBeside(
  width: number,
  scale: number,
  { inset, lead, end, gap = 12, words }: RowRoom,
): boolean {
  const room = width - inset - lead - gap - end;
  const widest = Math.max(...words.map(({ text, size }) => (text ? widestWord(text, size) : 0)));
  if (room < Math.max(widest * SLACK, LEAST) * scale) return false;
  const lines = words.reduce(
    (sum, { text, size }) => sum + (text ? Math.ceil((textWidth(text, size) * RAGGED * scale) / room) : 0),
    0,
  );
  return lines <= MOST_LINES;
}
/** A button's width with its own sides (16) and border, at the size buttons have. */
export const buttonWidth = (label: string, scale: number, size = 15, sides = 34): number =>
  textWidth(label, size) * scale + sides;

/** The room there is on the page this is drawn on, at the person's text size. */
export function useTextRoom() {
  const window = useWindowDimensions();
  const page = usePageFrame();
  const width = page.right - page.left || window.width;
  const scale = Math.min(window.fontScale, MAX_TEXT_SCALE);
  return {
    width,
    scale,
    button: (label: string, size?: number, sides?: number) => buttonWidth(label, scale, size, sides),
    beside: (row: RowRoom) => fitsBeside(width, scale, row),
  };
}
export type TextRoom = ReturnType<typeof useTextRoom>;
