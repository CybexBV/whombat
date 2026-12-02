/**
 * Emoji in the message box and in a message: where a picked emoji goes in what is being typed, and how large a message
 * of only a few emoji is drawn. Pure, so the composer and the message rows only call them.
 */

import { emojiOnlyCount } from '@whombat/core';

/** What is typed after putting `insert` in place of the selection, and where the caret goes: right after it. */
export function insertAtSelection(
  text: string,
  selection: { start: number; end: number },
  insert: string,
): { text: string; caret: number } {
  // The field reports its selection a moment late, so it may still point past the end of a text that just got
  // shorter (a send clears it), or come backwards from a drag.
  const a = Math.min(Math.max(0, selection.start), text.length);
  const b = Math.min(Math.max(0, selection.end), text.length);
  const start = Math.min(a, b);
  const end = Math.max(a, b);
  return { text: text.slice(0, start) + insert + text.slice(end), caret: start + insert.length };
}

/** Font size and line height (a factor of the size) of a message's text, as `RichText` takes them. */
export interface MessageTextSize {
  size: number;
  lh: number;
}

/** One emoji is the largest, three still large enough to read as pictures; a line height that fits them. */
const LARGE_EMOJI_SIZES: readonly number[] = [40, 34, 30];
const LARGE_EMOJI_LINE = 1.2;

/** A message that is only one to three emoji is drawn large, as chat apps do; any other text keeps the usual size. */
export function largeEmojiSize(text: string): MessageTextSize | null {
  const count = emojiOnlyCount(text, LARGE_EMOJI_SIZES.length);
  const size = count > 0 ? LARGE_EMOJI_SIZES[count - 1] : undefined;
  return size === undefined ? null : { size, lh: LARGE_EMOJI_LINE };
}
