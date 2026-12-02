import { describe, expect, it } from 'vitest';
import { type Bounds, firstOf, lastBefore, lastOf, rowBounds } from './order';

const DAY = '2026-01-05';
const at = (h: number) => Date.UTC(2026, 0, 5, h);
const st = (opening: number, closing: number, times?: [number, number]): Bounds => ({
  fromDate: DAY,
  toDate: DAY,
  fromAt: times ? at(times[0]) : null,
  toAt: times ? at(times[1]) : null,
  opening,
  closing,
});

describe('which statement of a day starts first and which ends last', () => {
  it('goes by the bank’s times, wherever the list puts them', () => {
    const afternoon = st(9000, 8000, [12, 23]);
    const morning = st(10000, 9000, [0, 11]);
    expect(firstOf([afternoon, morning])).toEqual({ item: morning, known: true });
    expect(lastOf([afternoon, morning])).toEqual({ item: afternoon, known: true });
  });

  it('goes by the balances without times: the one that opens where the other closed comes after it', () => {
    const afternoon = st(9000, 8000);
    const morning = st(10000, 9000);
    expect(firstOf([afternoon, morning])).toEqual({ item: morning, known: true });
    expect(lastOf([afternoon, morning])).toEqual({ item: afternoon, known: true });
  });

  it('says when neither tells, and doesn’t mind where the figures are the same', () => {
    // Three exports of one day from the same start, without times: all open at €100, each closes elsewhere.
    const exports = [st(10000, 9000), st(10000, 7000), st(10000, 6500)];
    expect(firstOf(exports).known).toBe(true);
    expect(lastOf(exports).known).toBe(false);
  });

  it('takes the later day over any time', () => {
    const later = { ...st(9000, 8000), fromDate: '2026-01-06', toDate: '2026-01-06' };
    expect(lastOf([later, st(10000, 9000, [0, 23])])).toEqual({ item: later, known: true });
  });
});

describe('the statement before a day', () => {
  const next = '2026-01-06';

  it('is the one of the day before that ends last, by times or balances, whatever came in first', () => {
    const afternoon = st(9000, 8000, [12, 23]);
    const morning = st(10000, 9000, [0, 11]);
    expect(lastBefore([afternoon, morning], next)).toEqual({ item: afternoon, known: true });
    expect(lastBefore([st(9000, 8000), st(10000, 9000)], next).item?.closing).toBe(8000);
  });

  it('can’t be told when statements of that day close elsewhere in no known order', () => {
    expect(lastBefore([st(10000, 9000), st(10000, 7000)], next).known).toBe(false);
  });

  it('leaves out the day itself and later ones, and is none when nothing ends before', () => {
    const later = { ...st(8000, 7000), fromDate: next, toDate: next };
    expect(lastBefore([later, st(10000, 9000)], next).item?.closing).toBe(9000);
    expect(lastBefore([later], next)).toEqual({ item: undefined, known: true });
  });
});

describe('a stored statement as ordering weighs it', () => {
  it('keeps its row and gives its times in milliseconds', () => {
    const row = {
      id: 'fst_1',
      fromDate: DAY,
      toDate: DAY,
      fromAt: new Date(at(0)),
      toAt: null,
      openingBalance: 100,
      closingBalance: 90,
    };
    expect(rowBounds(row)).toEqual({
      row,
      fromDate: DAY,
      toDate: DAY,
      fromAt: at(0),
      toAt: null,
      opening: 100,
      closing: 90,
    });
  });
});
