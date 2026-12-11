import { describe, expect, it } from 'vitest';
import { readLastBox, sameLastBox, whereToStart, writeLastBox } from './last-box';

describe('whereToStart', () => {
  const web = { allWithSeveral: true } as const;
  const phone = { allWithSeveral: false } as const;

  it('opens All Whombats on the web with two or more Whombats, whatever was used last', () => {
    expect(
      whereToStart({ ...web, whombats: ['wb-a', 'wb-b'], homes: ['h1'], last: { kind: 'home', box: 'h1' } }),
    ).toEqual({ kind: 'all' });
  });

  it('opens the home used last when there are fewer than two Whombats', () => {
    expect(
      whereToStart({ ...web, whombats: ['wb-a'], homes: ['h1'], last: { kind: 'home', box: 'h1' } }),
    ).toEqual({ kind: 'home', box: 'h1' });
  });

  it('opens the Whombat used last, by the record or by the registry', () => {
    expect(
      whereToStart({
        ...phone,
        whombats: ['wb-a', 'wb-b'],
        homes: ['h1'],
        last: { kind: 'whombat', device: 'wb-b' },
      }),
    ).toEqual({ kind: 'whombat', device: 'wb-b' });
    expect(
      whereToStart({ ...phone, whombats: ['wb-a', 'wb-b'], homes: [], last: null, lastWhombat: 'wb-b' }),
    ).toEqual({ kind: 'whombat', device: 'wb-b' });
  });

  it('keeps the phone on the box used last, also with several Whombats', () => {
    expect(
      whereToStart({
        ...phone,
        whombats: ['wb-a', 'wb-b'],
        homes: ['h1'],
        last: { kind: 'home', box: 'h1' },
      }),
    ).toEqual({ kind: 'home', box: 'h1' });
  });

  it('skips a box the device no longer has', () => {
    expect(
      whereToStart({
        ...web,
        whombats: ['wb-a'],
        homes: ['h2'],
        last: { kind: 'home', box: 'h1' },
        lastWhombat: 'wb-x',
      }),
    ).toEqual({ kind: 'whombat', device: 'wb-a' });
  });

  it('lands someone with only homes in their home', () => {
    expect(whereToStart({ ...web, whombats: [], homes: ['h1', 'h2'], last: null })).toEqual({
      kind: 'home',
      box: 'h1',
    });
    expect(
      whereToStart({ ...phone, whombats: [], homes: ['h1', 'h2'], last: { kind: 'home', box: 'h2' } }),
    ).toEqual({ kind: 'home', box: 'h2' });
  });

  it('shows the list with nothing to open', () => {
    expect(whereToStart({ ...web, whombats: [], homes: [], last: { kind: 'home', box: 'h1' } })).toEqual({
      kind: 'list',
    });
  });
});

describe('the stored record', () => {
  it('reads back what it wrote', () => {
    for (const last of [
      { kind: 'home', box: 'h1' },
      { kind: 'whombat', device: 'wb-a' },
    ] as const)
      expect(readLastBox(JSON.parse(writeLastBox(last)))).toEqual(last);
  });

  it('reads nothing from what isn’t a record', () => {
    for (const raw of [null, 'h1', 3, {}, { kind: 'home' }, { kind: 'home', box: '' }, { kind: 'all' }])
      expect(readLastBox(raw)).toBeNull();
  });

  it('compares records', () => {
    expect(sameLastBox({ kind: 'home', box: 'h1' }, { kind: 'home', box: 'h1' })).toBe(true);
    expect(sameLastBox({ kind: 'home', box: 'h1' }, { kind: 'whombat', device: 'h1' })).toBe(false);
    expect(sameLastBox(null, null)).toBe(true);
  });
});
