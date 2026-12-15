/** Emoji in a message's text: where they are, and when a message is only a few of them. */
import { describe, expect, it } from 'vitest';
import { EMOJI, emojiOnlyCount, hasEmoji, splitEmoji } from './emoji.js';

const emojiOf = (text: string) =>
  splitEmoji(text)
    .filter((p) => p.emoji)
    .map((p) => p.text);

describe('splitEmoji', () => {
  it('finds every emoji of the picker as one whole', () => {
    for (const e of EMOJI) expect(emojiOf(`a${e.char}b`), e.name).toEqual([e.char]);
  });

  it('keeps sequences whole: skin tones, joined people, flags, keycaps, tags', () => {
    for (const char of ['👍🏽', '👩‍💻', '👨‍👩‍👧‍👦', '❤️‍🔥', '🏃‍♀️', '🇳🇱', '1️⃣', '#️⃣', '🏴󠁧󠁢󠁳󠁣󠁴󠁿'])
      expect(emojiOf(`x ${char} y`), char).toEqual([char]);
    expect(emojiOf('🇳🇱🇧🇪')).toEqual(['🇳🇱', '🇧🇪']);
  });

  it('leaves symbols that are text by default as text', () => {
    expect(emojiOf('© 2026 Whombat™ · A ↔ B · ☀ · 5 € · #1')).toEqual([]);
    expect(emojiOf('sunny ☀️ today')).toEqual(['☀️']);
  });

  it('joins back into the text', () => {
    const text = 'Done ✅ — thanks 🙏🏻, see you 👋!';
    const parts = splitEmoji(text);
    expect(parts.map((p) => p.text).join('')).toBe(text);
    expect(parts.filter((p) => p.emoji).map((p) => p.text)).toEqual(['✅', '🙏🏻', '👋']);
    expect(splitEmoji('')).toEqual([]);
  });

  it('hasEmoji agrees with splitEmoji across plain ASCII, Dutch curly-quoted prose, symbols, and all emoji forms', () => {
    for (const plain of [
      '',
      'Plain ASCII 123 # * !',
      '“Geen probleem” — € 5 · 100% oké, zo’n terugkoppeling…',
      '© 2026 Whombat™ · A ↔ B · ☀ · #1',
    ]) {
      expect(hasEmoji(plain), plain).toBe(false);
      expect(splitEmoji(plain)).toEqual(plain ? [{ text: plain, emoji: false }] : []);
    }
    for (const withEmoji of ['👍', 'Step 1️⃣ done', 'Keycap 2\u20E3', '©️', '®️', '☀️', '🇳🇱', '👩‍💻', '🏴󠁧󠁢󠁳󠁣󠁴󠁿']) {
      expect(hasEmoji(withEmoji), withEmoji).toBe(true);
      expect(
        splitEmoji(withEmoji).some((p) => p.emoji),
        withEmoji,
      ).toBe(true);
    }
  });
});

describe('emojiOnlyCount', () => {
  it('counts a message of only a few emoji', () => {
    expect(emojiOnlyCount('👍')).toBe(1);
    expect(emojiOnlyCount(' 🎉 🎉 ')).toBe(2);
    expect(emojiOnlyCount('😂😂😂')).toBe(3);
    expect(emojiOnlyCount('👩‍💻')).toBe(1);
    expect(emojiOnlyCount('🇳🇱\n❤️')).toBe(2);
    expect(emojiOnlyCount('1️⃣ 2\u20E3 #️⃣')).toBe(3);
    expect(emojiOnlyCount('©️ ®️')).toBe(2);
  });

  it('is 0 for words, too many emoji, or nothing', () => {
    expect(emojiOnlyCount('ok 👍')).toBe(0);
    expect(emojiOnlyCount('😂😂😂😂')).toBe(0);
    expect(emojiOnlyCount('😂😂😂😂', 5)).toBe(4);
    expect(emojiOnlyCount('👍', 0)).toBe(0);
    expect(emojiOnlyCount('')).toBe(0);
    expect(emojiOnlyCount('©')).toBe(0);
    expect(emojiOnlyCount('1')).toBe(0);
    expect(emojiOnlyCount(`${'“Dutch prose” — '.repeat(2_000)}👍`)).toBe(0);
  });
});
