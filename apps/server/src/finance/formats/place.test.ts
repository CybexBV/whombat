import { ImportProblem } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { PLACE_MAX, placeAt } from './place';

describe('a problem’s place', () => {
  it('says a short name whole', () => {
    expect(placeAt`account ${'8000'} open items`).toBe('account 8000 open items');
    expect(placeAt`statement ${'S-1'} line ${3}`).toBe('statement S-1 line 3');
  });

  it('shortens a long code inside its own label, keeping the words around it', () => {
    const code = `1300-${'X'.repeat(85)}`;
    const at = placeAt`account ${code} open items`;
    expect(at).toHaveLength(PLACE_MAX);
    expect(at.startsWith('account 1300-X')).toBe(true);
    expect(at.endsWith('… open items')).toBe(true);
    expect(ImportProblem.safeParse({ code: 'balance_mismatch', at, blocking: false }).success).toBe(true);
  });

  it('keeps the line a long reference’s problem is about', () => {
    const ref = 'R'.repeat(80);
    expect(placeAt`statement ${ref} line ${12}`.endsWith('… line 12')).toBe(true);
    expect(placeAt`statement ${ref} line ${12}`).not.toBe(placeAt`statement ${ref} line ${13}`);
  });

  it('shortens the longest name first and leaves a short one whole', () => {
    const at = placeAt`journal ${'70'} transaction ${'9'.repeat(120)} date`;
    expect(at).toHaveLength(PLACE_MAX);
    expect(at.startsWith('journal 70 transaction 999')).toBe(true);
    expect(at.endsWith('… date')).toBe(true);
  });

  it('never splits a character in two', () => {
    const at = placeAt`account ${'😀'.repeat(60)}`;
    expect(at.length).toBeLessThanOrEqual(PLACE_MAX);
    expect(at).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });
});
