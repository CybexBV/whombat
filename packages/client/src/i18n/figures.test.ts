import { describe, expect, it } from 'vitest';
import { monoFigureParts } from './figures';

const plain = (text: string) =>
  monoFigureParts(text)
    .filter((p) => p.plain)
    .map((p) => p.text);

describe('monoFigureParts', () => {
  it('draws a decimal comma and a zero on its own plain, and nothing else', () => {
    expect(plain('21,4°')).toEqual([',']);
    expect(plain('0 kWh')).toEqual(['0']);
    expect(plain('2,45 kWh')).toEqual([',']);
    expect(plain('00:00')).toEqual([]);
    expect(plain('10 W')).toEqual([]);
    expect(plain('a0f3')).toEqual([]);
    expect(plain('Away, Home')).toEqual([]);
    expect(
      monoFigureParts('0,71 kWh')
        .map((p) => p.text)
        .join(''),
    ).toBe('0,71 kWh');
  });
});
