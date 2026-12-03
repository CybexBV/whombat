import { describe, expect, it } from 'vitest';
import {
  type ClearingMemorialLineInput,
  isSuspenseUnclearedAsOf,
  pairSuspenseClearing,
  type SuspenseEntryInput,
} from './suspense-clearing';

const entry = (overrides: Partial<SuspenseEntryInput> = {}): SuspenseEntryInput => ({
  entryId: 'fen_1',
  entryNumber: 1,
  entryDate: '2026-01-15',
  accountId: 'fac_susp',
  accountCode: '1990',
  accountName: 'Vraagposten',
  net: 10_000,
  bankLineId: 'fbl_1',
  counterpartyName: 'Shop',
  description: 'Payment',
  answer: 'for_accountant',
  isFallback: false,
  ...overrides,
});

const memorial = (overrides: Partial<ClearingMemorialLineInput> = {}): ClearingMemorialLineInput => ({
  entryId: 'fen_m1',
  entryNumber: 10,
  entryDate: '2026-02-05',
  lineId: 'fln_m1',
  lineNo: 1,
  accountId: 'fac_susp',
  accountCode: '1990',
  accountName: 'Vraagposten',
  signed: -10_000,
  description: 'Clear suspense',
  ...overrides,
});

describe('pairSuspenseClearing', () => {
  it('clears the February line matching the memorial while leaving the January €80 line open', () => {
    const out = pairSuspenseClearing(
      [
        entry({
          entryId: 'fen_jan',
          entryNumber: 1,
          entryDate: '2026-01-10',
          net: 8_000,
          bankLineId: 'fbl_jan',
        }),
        entry({
          entryId: 'fen_feb',
          entryNumber: 2,
          entryDate: '2026-02-10',
          net: 12_000,
          bankLineId: 'fbl_feb',
        }),
      ],
      [memorial({ entryId: 'fen_m', entryNumber: 5, entryDate: '2026-02-20', signed: -12_000 })],
    );
    expect(out.unpairedMemorials).toHaveLength(0);
    expect(out.pairedByAmount).toBe(true);
    const jan = out.entries.find((e) => e.entryId === 'fen_jan');
    const feb = out.entries.find((e) => e.entryId === 'fen_feb');
    expect(jan?.clearedOn).toBeNull();
    expect(feb?.clearedOn).toBe('2026-02-20');
  });

  it('clears the oldest of two equal lines first', () => {
    const out = pairSuspenseClearing(
      [
        entry({ entryId: 'fen_1', entryNumber: 1, entryDate: '2026-01-10', net: 5_000 }),
        entry({ entryId: 'fen_2', entryNumber: 2, entryDate: '2026-01-20', net: 5_000 }),
      ],
      [memorial({ entryDate: '2026-02-01', signed: -5_000 })],
    );
    expect(out.entries[0]?.clearedOn).toBe('2026-02-01');
    expect(out.entries[1]?.clearedOn).toBeNull();
  });

  it('keeps an April memorial clearing a March line paired overall, yet uncleared for Q1 cutoff', () => {
    const out = pairSuspenseClearing(
      [entry({ entryId: 'fen_mar', entryDate: '2026-03-20', net: 10_000 })],
      [memorial({ entryId: 'fen_apr', entryDate: '2026-04-05', signed: -10_000 })],
    );
    expect(out.unpairedMemorials).toHaveLength(0);
    const mar = out.entries[0];
    if (!mar) throw new Error('expected first entry');
    expect(isSuspenseUnclearedAsOf(mar, '2026-03-31')).toBe(true);
    expect(isSuspenseUnclearedAsOf(mar, '2026-04-30')).toBe(false);
  });

  it('marks a memorial as unpaired when its suspense line has no open match', () => {
    const out = pairSuspenseClearing([], [memorial({ entryId: 'fen_orphan', signed: -10_000 })]);
    expect(out.unpairedMemorials).toHaveLength(1);
    expect(out.unpairedMemorials[0]?.entryId).toBe('fen_orphan');
  });

  it('clears three lines with one memorial holding three lines, while one total line clears none', () => {
    const three = [
      entry({ entryId: 'fen_1', entryNumber: 1, entryDate: '2026-01-05', net: 1_000 }),
      entry({ entryId: 'fen_2', entryNumber: 2, entryDate: '2026-01-06', net: 2_000 }),
      entry({ entryId: 'fen_3', entryNumber: 3, entryDate: '2026-01-07', net: 3_000 }),
    ];
    const splitClear = pairSuspenseClearing(three, [
      memorial({ entryId: 'fen_m', lineId: 'l1', lineNo: 1, signed: -1_000 }),
      memorial({ entryId: 'fen_m', lineId: 'l2', lineNo: 2, signed: -2_000 }),
      memorial({ entryId: 'fen_m', lineId: 'l3', lineNo: 3, signed: -3_000 }),
    ]);
    expect(splitClear.entries.every((e) => e.clearedOn !== null)).toBe(true);
    expect(splitClear.unpairedMemorials).toHaveLength(0);

    const lumpClear = pairSuspenseClearing(three, [
      memorial({ entryId: 'fen_lump', lineId: 'l1', lineNo: 1, signed: -6_000 }),
    ]);
    expect(lumpClear.entries.every((e) => e.clearedOn === null)).toBe(true);
    expect(lumpClear.unpairedMemorials).toHaveLength(1);
  });

  it('never lets €100 in and €100 out clear each other, nor a memorial dated before the bank line', () => {
    const inOut = pairSuspenseClearing(
      [
        entry({ entryId: 'fen_out', entryNumber: 1, entryDate: '2026-01-10', net: 10_000 }),
        entry({ entryId: 'fen_in', entryNumber: 2, entryDate: '2026-01-12', net: -10_000 }),
      ],
      [],
    );
    expect(inOut.entries.every((e) => e.clearedOn === null)).toBe(true);

    const tooEarly = pairSuspenseClearing(
      [entry({ entryId: 'fen_late', entryDate: '2026-02-15', net: 10_000 })],
      [memorial({ entryDate: '2026-02-10', signed: -10_000 })],
    );
    expect(tooEarly.entries[0]?.clearedOn).toBeNull();
    expect(tooEarly.unpairedMemorials).toHaveLength(1);
  });
});
