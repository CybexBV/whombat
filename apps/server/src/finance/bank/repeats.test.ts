import { describe, expect, it } from 'vitest';
import {
  byHours,
  type Held,
  isReferenced,
  type Line,
  otherWords,
  refConflicts,
  relation,
  type Span,
  sharedInOtherWords,
  sharedLines,
  verdicts,
} from './repeats';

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
    const shared = sharedLines([coffee], [coffee]);
    expect(relation(afternoon, morning, DAY, shared)).toBe('apart');
    // Imported the other way round, the same.
    expect(relation(morning, afternoon, DAY, shared)).toBe('apart');
  });

  it('runs on through the statements between them: the morning and the evening of a day are apart', () => {
    const morning = span('AM', [DAY, DAY], 10000, 9000);
    const midday = span('MD', [DAY, DAY], 9000, 8000);
    const evening = span('PM', [DAY, DAY], 8000, 7000);
    const shared = sharedLines([coffee], [coffee]);
    expect(relation(evening, morning, DAY, shared)).toBe('apart');
    expect(relation(evening, morning, DAY, shared, [midday])).toBe('apart');
    expect(relation(morning, evening, DAY, shared, [midday])).toBe('apart');
    // A re-export of the morning under another reference holds the same hours.
    expect(relation(span('AM-2', [DAY, DAY], 10000, 9000), morning, DAY, shared)).toBe('same');
  });

  it('overlaps: the money between the balances is that of the lines both have', () => {
    const first = span('A', ['2026-01-01', DAY], 10000, 8000);
    const second = span('B', [DAY, '2026-01-20'], 9000, 7000);
    expect(relation(second, first, DAY, sharedLines([coffee], [coffee]))).toBe('same');
  });

  it('can’t tell when the lines both have add up to nothing and the balances run on', () => {
    const first = span('A', ['2026-01-01', DAY], 10000, 9000);
    const second = span('B', [DAY, '2026-01-20'], 9000, 8000);
    const both = [
      { key: 'in', amount: 1000 },
      { key: 'out', amount: -1000 },
    ];
    expect(relation(second, first, DAY, sharedLines(both, both))).toBe('unclear');
  });

  it('is apart when no set of the lines both have makes the money between their balances: a gap', () => {
    const first = span('A', ['2026-01-01', DAY], 10000, 9000);
    const second = span('B', [DAY, '2026-01-20'], 5000, 4000);
    expect(relation(second, first, DAY, sharedLines([coffee], [coffee]))).toBe('apart');
  });

  it('can’t tell when only some of the lines both have make that money', () => {
    const first = span('A', ['2026-01-01', DAY], 10000, 8500);
    const second = span('B', [DAY, '2026-01-20'], 9000, 7500);
    const both = [coffee, { key: 'tea', amount: -500 }];
    expect(relation(second, first, DAY, sharedLines(both, both))).toBe('unclear');
  });

  it('can’t tell when a smaller set of the shared lines makes that money too: a debit and its refund left out', () => {
    // Two exports share a €10 fee; each also holds a €5 debit and a €5 refund that read alike, on its own side.
    const first = span('A', [DAY, DAY], 10000, 9000);
    const second = span('B', [DAY, DAY], 10000, 9000);
    const shared = sharedLines(
      [
        { key: 'fee', amount: -1000 },
        { key: 'debit', amount: -500 },
        { key: 'refund', amount: 500 },
      ],
      [
        { key: 'debit', amount: -500 },
        { key: 'refund', amount: 500 },
        { key: 'fee', amount: -1000 },
      ],
    );
    expect(relation(second, first, DAY, shared)).toBe('unclear');
    // The fee alone is the same line.
    expect(relation(second, first, DAY, [-1000])).toBe('same');
  });

  it('takes the bank’s times where both give them: hours that don’t meet, or one inside the other', () => {
    const at = (h: number) => Date.UTC(2026, 0, 5, h);
    const timed = (ref: string, from: number, to: number, opening: number, closing: number): Span => ({
      ...span(ref, [DAY, DAY], opening, closing),
      fromAt: at(from),
      toAt: at(to),
    });
    const shared = sharedLines([coffee], [coffee]);
    // The balances alone would call these the same: both open at €100 and close at €90.
    expect(relation(timed('PM', 13, 23, 10000, 9000), timed('AM', 0, 12, 10000, 9000), DAY, shared)).toBe(
      'apart',
    );
    // A later export of the day holds an earlier one's hours, whatever the lines it doesn't list.
    expect(relation(timed('ALL', 0, 23, 10000, 6500), timed('AM', 0, 12, 10000, 9000), DAY, shared)).toBe(
      'same',
    );
    // Hours that cross leave it to the balances.
    expect(relation(timed('B', 10, 23, 10000, 8000), timed('A', 0, 12, 10000, 9000), DAY, shared)).toBe(
      relation(span('B', [DAY, DAY], 10000, 8000), span('A', [DAY, DAY], 10000, 9000), DAY, shared),
    );
  });

  it('takes one statement’s end before the other’s start as apart, whatever times are left out', () => {
    const at = (h: number) => Date.UTC(2026, 0, 5, h);
    // The morning gives only its end, the afternoon only its start: those two say the hours don't meet.
    const morning: Span = { ...span('AM', [DAY, DAY], 10000, 9000), toAt: at(11) };
    const afternoon: Span = { ...span('PM', [DAY, DAY], 10000, 9000), fromAt: at(12) };
    expect(byHours(afternoon, morning)).toBe('apart');
    expect(relation(afternoon, morning, DAY, sharedLines([coffee], [coffee]))).toBe('apart');
    // Hours that may meet say nothing without all four.
    expect(byHours({ ...afternoon, fromAt: at(10) }, morning)).toBeNull();
  });

  it('can’t weigh the balances without every line the other statement holds that day', () => {
    const first = span('A', ['2026-01-01', DAY], 10000, 8000);
    const second = span('B', [DAY, '2026-01-20'], 9000, 7000);
    expect(relation(second, first, DAY, null)).toBe('unclear');
  });

  it('is the same where one has the whole day or both start or end on it', () => {
    const month = span('M', ['2026-01-01', '2026-01-10'], 10000, 7000);
    const extract = span('X', [DAY, '2026-01-08'], 9000, 8000);
    expect(relation(extract, month, DAY, [])).toBe('same');
    expect(relation(month, extract, DAY, [])).toBe('same');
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

  it('counts a movement once however many statements hold it, and can’t tell past what one of them holds', () => {
    // A brought the coffee; B holds it too (a longer export of the same morning) and brought nothing of its own.
    const members = [held('A'), held('B')];
    expect(verdicts([line(0), line(1)], [held('A')], () => 'same', members)).toEqual(['repeat', 'new']);
    // B is the same but A can't be told: B says its coffee is one stored, so the line can't be new.
    expect(
      verdicts([line(0)], [held('A')], (statement) => (statement === 'B' ? 'same' : 'unclear'), members),
    ).toEqual(['unclear']);
    expect(
      verdicts([line(0)], [held('A')], (statement) => (statement === 'B' ? 'same' : 'apart'), members),
    ).toEqual(['unclear']);
  });
});

describe('the bank’s own reference', () => {
  const ref = (bankRef: string, key: string): Line => ({
    day: DAY,
    key,
    occurrence: 0,
    amount: -1000,
    referenced: true,
    bankRef,
  });

  it('is a reference; a payer’s end-to-end id alone or a placeholder isn’t', () => {
    expect(isReferenced({ bankRef: 'BANK-1' })).toBe(true);
    expect(isReferenced({ bankRef: null })).toBe(false);
    expect(isReferenced({ bankRef: 'NONREF' })).toBe(false);
  });

  it('conflicts only where another statement holds it with none of this line’s figures', () => {
    const other = (bankRef: string, key: string): Held => ({
      statement: 'A',
      day: DAY,
      key,
      amount: -1000,
      bankRef,
    });
    expect(
      refConflicts(
        [ref('R-1', 'r1-10'), ref('R-2', 'r2-10'), ref('R-3', 'r3-10')],
        [other('R-1', 'r1-12'), other('R-2', 'r2-10'), other('R-2', 'r2-20')],
      ),
    ).toEqual([true, false, false]);
  });
});

describe('a line another statement may hold in other words', () => {
  const said = (key: string, amount: number, occurrence = 0, bankRef: string | null = null): Line => ({
    day: DAY,
    key,
    occurrence,
    amount,
    referenced: bankRef !== null,
    bankRef,
  });
  const held = (key: string, amount: number, bankRef: string | null = null): Held => ({
    statement: 'A',
    day: DAY,
    key,
    amount,
    bankRef,
  });

  it('pairs lines of one day and amount past those said word for word, but never two bank references', () => {
    const mine = [said('parking', -1000), said('parking, ticket 42', -1000), said('refund 42', 1000)];
    const theirs = [held('parking', -1000), held('parking, other', -1000), held('refund', 1000)];
    expect(sharedInOtherWords(mine, theirs).sort()).toEqual([-1000, -1000, 1000].sort());
    expect(sharedLines(mine, theirs)).toEqual([-1000]);
    expect(sharedInOtherWords([said('r1', -1000, 0, 'BANK-1')], [held('r2', -1000, 'BANK-2')])).toEqual([]);
    // One with the bank's reference and one without may be one movement exported twice.
    expect(sharedInOtherWords([said('r1', -1000, 0, 'BANK-1')], [held('plain', -1000)])).toEqual([-1000]);
  });

  it('can’t tell a line called new where the other statement holds its day and amount in other words', () => {
    const lines = [said('parking, ticket 42', -1000), said('refund 42', 1000)];
    const others = new Map([['A', [held('parking', -1000), held('refund', 1000)]]]);
    expect(otherWords(lines, ['new', 'new'], lines, others, () => 'same')).toEqual(['unclear', 'unclear']);
    expect(otherWords(lines, ['new', 'new'], lines, others, () => 'unclear')).toEqual(['unclear', 'unclear']);
    // Statements that can't share a line keep it a movement of its own.
    expect(otherWords(lines, ['new', 'new'], lines, others, () => 'apart')).toEqual(['new', 'new']);
  });

  it('keeps a line new where the other statement’s line of that amount is said word for word by another', () => {
    // The other holds one €10 tea; this statement holds that tea and a €10 coffee of its own.
    const lines = [said('tea', -1000), said('coffee', -1000)];
    const others = new Map([['A', [held('tea', -1000)]]]);
    expect(otherWords(lines, ['repeat', 'new'], lines, others, () => 'same')).toEqual(['repeat', 'new']);
    // Two bank references that differ are two movements.
    const referenced = [said('r2', -1000, 0, 'BANK-2')];
    const byRef = new Map([['A', [held('r1', -1000, 'BANK-1')]]]);
    expect(otherWords(referenced, ['new'], referenced, byRef, () => 'same')).toEqual(['new']);
  });

  it('weighs the balances with such lines taken as one', () => {
    // A re-export of a day with days only and other words: the money between the balances is that of both lines.
    const first = span('A', [DAY, DAY], 10000, 9000);
    const again = span('B', [DAY, DAY], 10000, 9000);
    const mine = [said('coffee at the bakery', -1000)];
    const theirs = [held('coffee', -1000)];
    expect(relation(again, first, DAY, sharedLines(mine, theirs))).toBe('apart');
    expect(relation(again, first, DAY, sharedInOtherWords(mine, theirs))).toBe('same');
  });
});
