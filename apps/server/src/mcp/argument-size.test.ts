import { describe, expect, it } from 'vitest';
import { TOOL_ARGUMENT_VALUES_MAX, tooManyValues } from './argument-size';

describe('how many values a tool call may hold', () => {
  it('counts items and keys at every depth, up to the limit', () => {
    expect(tooManyValues({ a: [1, 2], b: { c: 3 } }, 5)).toBe(false);
    expect(tooManyValues({ a: [1, 2], b: { c: 3 } }, 4)).toBe(true);
    expect(
      tooManyValues(
        Array.from({ length: 10 }, () => [1]),
        19,
      ),
    ).toBe(true);
  });

  it('lets a big file and an honest table through, and nothing endless', () => {
    expect(tooManyValues({ name: 'x.png', contentBase64: 'A'.repeat(10_000_000) })).toBe(false);
    expect(tooManyValues({ rows: Array.from({ length: 2000 }, () => Array(20).fill('x')) })).toBe(false);
    expect(tooManyValues({ rows: Array(TOOL_ARGUMENT_VALUES_MAX + 1).fill(0) })).toBe(true);
    expect(tooManyValues(undefined)).toBe(false);
  });
});
