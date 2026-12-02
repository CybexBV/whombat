/** How large a message of only a few emoji is drawn. Pure, so the message rows only call it. */

import { emojiOnlyCount } from '@whombat/core';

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
