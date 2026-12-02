import { describe, expect, it } from 'vitest';
import { type Held, type Line, relation, type Span, sharedMoney, verdicts } from './repeats';

const DAY = '2026-01-05';
const span = (ref: string, days: [string, string], opening: number, closing: number): Span => ({
  ref,
  fromDate: days[0],
  toDate: days[1],
  opening,
  closing,
});
const coffee = { key: 'coffee', amount: -1000 };

describe('how two statements stand on a day both have a line on', () => {
  it('runs on: the second opens where the first closed, so a line both say is two movements', () => {
    const morning = span('AM', [DAY, DAY], 10000, 9000);
    const afternoon = span('PM', [DAY, DAY], 9000, 8000);
    const shared = sharedMoney([coffee], [coffee]);
    expect(relation(afternoon, morning, DAY, shared)).toBe('apart');
    // Imported the other way round, the same.
    expect(relation(morning, afternoon, DAY, shared)).toBe('apart');
  });

  it('overlaps: the money between the balances is that of the lines both have', () => {
    const first = span('A', ['2026-01-01', DAY], 10000, 8000);
    const second = span('B', [DAY, '2026-01-20'], 9000, 7000);
    expect(relation(second, first, DAY, sharedMoney([coffee], [coffee]))).toBe('same');
  });

  it('can’t tell when the lines both have add up to nothing and the balances run on', () => {
    const first = span('A', ['2026-01-01', DAY], 10000, 9000);
    const second = span('B', [DAY, '2026-01-20'], 9000, 8000);
    const both = [
      { key: 'in', amount: 1000 },
      { key: 'out', amount: -1000 },
    ];
    expect(relation(second, first, DAY, sharedMoney(both, both))).toBe('unclear');
  });

  it('can’t tell when neither the run-on nor the overlap fits', () => {
    const first = span('A', ['2026-01-01', DAY], 10000, 9000);
    const second = span('B', [DAY, '2026-01-20'], 5000, 4000);
    expect(relation(second, first, DAY, sharedMoney([coffee], [coffee]))).toBe('unclear');
  });

  it('is the same where one has the whole day or both start or end on it', () => {
    const month = span('M', ['2026-01-01', '2026-01-10'], 10000, 7000);
    const extract = span('X', [DAY, '2026-01-08'], 9000, 8000);
    expect(relation(extract, month, DAY, 0n)).toBe('same');
    expect(relation(month, extract, DAY, 0n)).toBe('same');
  });
});

describe('a statement’s lines against the lines other statements brought', () => {
  const line = (occurrence: number, referenced = false): Line => ({
    day: DAY,
    key: 'coffee',
    occurrence,
    amount: -1000,
    referenced,
  });
  const held = (statement: string): Held => ({ statement, day: DAY, key: 'coffee', amount: -1000 });

  it('repeats as many as the statements that are the same hold, and the rest are new', () => {
    const decided = verdicts([line(0), line(1)], [held('A')], () => 'same');
    expect(decided).toEqual(['repeat', 'new']);
  });

  it('keeps a line of a statement it runs on from as a movement of its own', () => {
    expect(verdicts([line(0)], [held('A')], () => 'apart')).toEqual(['new']);
  });

  it('says what it can’t tell, and only as far as the others could be it', () => {
    expect(verdicts([line(0), line(1)], [held('A')], () => 'unclear')).toEqual(['unclear', 'new']);
  });

  it('takes a line with a reference for the one stored under its hash, whatever the balances say', () => {
    expect(verdicts([line(0, true)], [held('A')], () => 'apart')).toEqual(['repeat']);
  });

  it('counts two identical lines of one statement as two movements', () => {
    expect(verdicts([line(0), line(1)], [], () => 'same')).toEqual(['new', 'new']);
  });
});
