import { describe, expect, it } from 'vitest';
import { type Bounds, endsBefore, firstOf, lastBefore, lastOf, rowBounds } from './order';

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

describe('the statement before another', () => {
  const next = { fromDate: '2026-01-06', fromAt: null };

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
    const later = { ...st(8000, 7000), fromDate: next.fromDate, toDate: next.fromDate };
    expect(lastBefore([later, st(10000, 9000)], next).item?.closing).toBe(9000);
    expect(lastBefore([later], next)).toEqual({ item: undefined, known: true });
  });

  it('is the same day’s statement that ends by the bank’s times before it starts, over the day before', () => {
    const yesterday = { ...st(10000, 10000, [0, 23]), fromDate: '2026-01-04', toDate: '2026-01-04' };
    const morning = st(10000, 9000, [0, 11]);
    const afternoon = { ...st(9000, 8000, [12, 23]) };
    const from = { fromDate: DAY, fromAt: afternoon.fromAt };
    expect(endsBefore(morning, from)).toBe(true);
    expect(lastBefore([yesterday, morning], from)).toEqual({ item: morning, known: true });
    // The first of the day follows the day before; one that ends after the start overlaps and isn't before it.
    expect(lastBefore([yesterday, morning, afternoon], { fromDate: DAY, fromAt: morning.fromAt })).toEqual({
      item: yesterday,
      known: true,
    });
    expect(endsBefore(st(10000, 9000, [0, 13]), from)).toBe(false);
  });

  it('keeps the day before when either of the two gives no times', () => {
    const yesterday = { ...st(10000, 10000), fromDate: '2026-01-04', toDate: '2026-01-04' };
    const morning = st(10000, 9000, [0, 11]);
    expect(lastBefore([yesterday, morning], { fromDate: DAY, fromAt: null }).item).toBe(yesterday);
    expect(lastBefore([yesterday, st(10000, 9000)], { fromDate: DAY, fromAt: at(12) }).item).toBe(yesterday);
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
