import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { councilElders, ELDER_POSES, ELDERS, elderAt, elderMakerOf, elderMarkSvg } from './elders';
import { COUNCIL_ROOM_URL, ELDER_FACE_URLS, ELDER_URLS } from './elderUrls';

/** A WebP file's picture size and whether it has transparency, from its VP8X (extended) header. */
function webpOf(file: string): { size: [number, number]; alpha: boolean } {
  const b = readFileSync(fileURLToPath(file));
  expect(b.toString('ascii', 0, 4)).toBe('RIFF');
  expect(b.toString('ascii', 8, 12)).toBe('WEBP');
  if (b.toString('ascii', 12, 16) !== 'VP8X') return { size: [0, 0], alpha: false };
  return {
    size: [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)],
    alpha: (b.readUInt8(20) & 0x10) === 0x10,
  };
}

describe('the council’s elders', () => {
  it('seats the four elders in turn and starts again after the fourth', () => {
    expect([0, 1, 2, 3, 4, 5].map(elderAt)).toEqual([
      'scholar',
      'tinker',
      'weaver',
      'wanderer',
      'scholar',
      'tinker',
    ]);
    expect(elderAt(-1)).toBe('wanderer');
  });

  it('dresses each member in its maker’s colours, a second of one maker in a free elder', () => {
    expect(['Claude', 'Codex', 'Gemini', 'Muse Code'].map((p) => elderMakerOf(p))).toEqual([
      'claude',
      'openai',
      'gemini',
      null,
    ]);
    expect(elderMakerOf(null, 'Fusebox', 'GPT 6.2 Sol')).toBe('openai');
    expect(councilElders(['claude', 'openai', 'gemini'])).toEqual(['weaver', 'tinker', 'scholar']);
    expect(councilElders(['claude', 'claude', null])).toEqual(['weaver', 'wanderer', 'scholar']);
    expect(councilElders([null, 'gemini', 'openai', 'claude'])).toEqual([
      'wanderer',
      'scholar',
      'tinker',
      'weaver',
    ]);
  });

  it('has a painting of every elder in every pose, square on transparency, in both sizes', () => {
    expect(Object.keys(ELDER_URLS)).toEqual([...ELDERS]);
    for (const elder of ELDERS) {
      expect(Object.keys(ELDER_URLS[elder])).toEqual([...ELDER_POSES]);
      for (const pose of ELDER_POSES) {
        expect(webpOf(ELDER_URLS[elder][pose].x2), `${elder}-${pose}`).toEqual({
          size: [300, 300],
          alpha: true,
        });
        expect(webpOf(ELDER_URLS[elder][pose].x3), `${elder}-${pose}`).toEqual({
          size: [450, 450],
          alpha: true,
        });
      }
    }
  });

  it('has each elder’s face and the burrow’s wall', () => {
    for (const elder of ELDERS)
      expect(webpOf(ELDER_FACE_URLS[elder])).toEqual({ size: [96, 96], alpha: true });
    expect(readFileSync(fileURLToPath(COUNCIL_ROOM_URL)).toString('ascii', 8, 12)).toBe('WEBP');
  });

  it('draws thought dots while one thinks and a z while one rests, nothing else', () => {
    expect(elderMarkSvg('thinking')).toContain('data-elder="dot3"');
    expect(elderMarkSvg('resting')).toContain('data-elder="z2"');
    for (const pose of ['waiting', 'answered', 'agrees', 'doubts'] as const)
      expect(elderMarkSvg(pose)).toBeNull();
  });
});
