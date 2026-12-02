import { describe, expect, it } from 'vitest';
import { largeEmojiSize } from './emojiText';

describe('largeEmojiSize', () => {
  it('draws one to three emoji larger, the fewer the larger', () => {
    const one = largeEmojiSize('👍');
    const two = largeEmojiSize('🎉 🎉');
    const three = largeEmojiSize('❤️👩‍💻🇳🇱');
    expect(one?.size).toBeGreaterThan(two?.size ?? 0);
    expect(two?.size).toBeGreaterThan(three?.size ?? 0);
    expect(three?.size).toBeGreaterThan(15.5);
    expect(one?.lh).toBeGreaterThanOrEqual(1);
  });

  it('keeps the usual size for text, four emoji or nothing', () => {
    expect(largeEmojiSize('ok 👍')).toBeNull();
    expect(largeEmojiSize('👍👍👍👍')).toBeNull();
    expect(largeEmojiSize('')).toBeNull();
    expect(largeEmojiSize('©')).toBeNull();
  });
});
