import { describe, expect, it } from 'vitest';
import { base64Data } from '../src/base64.js';
import { HOME_SEALED_PIECE_BYTES, SealedData } from '../src/v2/index.js';

describe('base64 data', () => {
  const piece = (bytes: number) => Buffer.alloc(bytes, 7).toString('base64');

  it('takes what Node writes, up to the piece size and no further', () => {
    for (const bytes of [1, 2, 3, 4, 5, HOME_SEALED_PIECE_BYTES - 1, HOME_SEALED_PIECE_BYTES])
      expect(SealedData.safeParse(piece(bytes)).success, `${bytes}`).toBe(true);
    expect(SealedData.safeParse(piece(HOME_SEALED_PIECE_BYTES + 1)).success).toBe(false);
    expect(SealedData.safeParse('').success).toBe(false);
  });

  it('refuses an unpadded string that would decode past the piece size', () => {
    const unpadded = piece(HOME_SEALED_PIECE_BYTES + 1).replace(/=+$/, '');
    expect(unpadded.length).toBe(43_692);
    expect(Buffer.from(unpadded, 'base64').length).toBe(HOME_SEALED_PIECE_BYTES + 1);
    expect(SealedData.safeParse(unpadded).success).toBe(false);
  });

  it('reads only whole groups of four, padded at the end, with no stray bits', () => {
    const data = base64Data(16);
    for (const ok of ['', 'AAEC', 'AA==', 'AAA=', 'e30K', 'UEsFBg==', '+/+/'])
      expect(data.safeParse(ok).success, ok).toBe(true);
    for (const bad of [
      'A',
      'AA',
      'AAA',
      'AAECA',
      'A===',
      'AA=A',
      '=AAA',
      'AB==',
      'AAB=',
      'AA==AAAA',
      'AA-_',
      'AA A',
    ])
      expect(data.safeParse(bad).success, bad).toBe(false);
  });
});
