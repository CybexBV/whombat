import { describe, expect, it } from 'vitest';
import { insertAtSelection, largeEmojiSize } from './emojiText';

describe('insertAtSelection', () => {
  it('puts the emoji at the caret and the caret after it', () => {
    expect(insertAtSelection('hi there', { start: 2, end: 2 }, '👋')).toEqual({
      text: 'hi👋 there',
      caret: 4,
    });
  });

  it('replaces a selection', () => {
    expect(insertAtSelection('I love it', { start: 2, end: 6 }, '❤️')).toEqual({ text: 'I ❤️ it', caret: 4 });
  });

  it('adds to an empty box', () => {
    expect(insertAtSelection('', { start: 0, end: 0 }, '🎉')).toEqual({ text: '🎉', caret: 2 });
  });

  it('keeps a stale or backwards selection inside the text', () => {
    expect(insertAtSelection('ok', { start: 9, end: 9 }, '👍')).toEqual({ text: 'ok👍', caret: 4 });
    expect(insertAtSelection('abcd', { start: 3, end: 1 }, '✅')).toEqual({ text: 'a✅d', caret: 2 });
    expect(insertAtSelection('ab', { start: -1, end: -1 }, '✅')).toEqual({ text: '✅ab', caret: 1 });
  });
});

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
