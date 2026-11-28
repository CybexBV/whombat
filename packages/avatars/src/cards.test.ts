import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CARD_HEIGHT,
  CARD_RATIO,
  CARD_SCREEN,
  CARD_WIDTH,
  cardScreenBox,
  DUSTY_CARDS,
  isDustyCard,
} from './cards';
import { CARD_URLS, cardSrcSet } from './cardUrls';

/** A WebP file's picture size, from its VP8L (lossless) or VP8X (extended) header. */
function webpSize(file: string): [number, number] {
  const b = readFileSync(file);
  expect(b.toString('ascii', 0, 4)).toBe('RIFF');
  expect(b.toString('ascii', 8, 12)).toBe('WEBP');
  const chunk = b.toString('ascii', 12, 16);
  if (chunk === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
  if (chunk === 'VP8L') {
    const bits = b.readUInt32LE(21);
    return [1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff)];
  }
  if (chunk === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  throw new Error(`unknown WebP chunk ${chunk}`);
}

describe('Dusty’s cards', () => {
  it('are 36:17, 360 × 170 on the web', () => {
    expect(CARD_RATIO).toBeCloseTo(828 / 391, 3);
    expect(CARD_WIDTH / CARD_HEIGHT).toBeCloseTo(CARD_RATIO, 6);
  });

  it('knows its ids', () => {
    for (const card of DUSTY_CARDS) expect(isDustyCard(card)).toBe(true);
    expect(isDustyCard('robot')).toBe(false);
  });

  it('has the screen where the master has it', () => {
    expect(CARD_SCREEN.left * 828).toBeCloseTo(593, 6);
    expect(CARD_SCREEN.top * 391).toBeCloseTo(184, 6);
    expect((CARD_SCREEN.left + CARD_SCREEN.width) * 828).toBeCloseTo(779, 6);
    expect((CARD_SCREEN.top + CARD_SCREEN.height) * 391).toBeCloseTo(303, 6);
  });

  it('draws the mark at about half the screen’s height', () => {
    const box = cardScreenBox(360);
    expect(box.left).toBeCloseTo(257.8, 1);
    expect(box.top).toBeCloseTo(80, 0);
    expect(box.height).toBeCloseTo(51.7, 1);
    expect(box.mark).toBe(27);
  });

  it('has both files of every card, at 720 × 340 and 1080 × 510', () => {
    expect(Object.keys(CARD_URLS)).toEqual([...DUSTY_CARDS]);
    for (const card of DUSTY_CARDS) {
      expect(webpSize(fileURLToPath(CARD_URLS[card].x2))).toEqual([720, 340]);
      expect(webpSize(fileURLToPath(CARD_URLS[card].x3))).toEqual([1080, 510]);
      expect(cardSrcSet(card)).toBe(`${CARD_URLS[card].x2} 2x, ${CARD_URLS[card].x3} 3x`);
    }
  });
});
