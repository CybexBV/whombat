import { describe, expect, it } from 'vitest';
import { type ProblemFacts, proposalProblems } from './problems';

const facts = (over: Partial<ProblemFacts> = {}): ProblemFacts => ({
  entryDate: '2027-05-02',
  startDate: '2027-01-01',
  accounts: new Map([
    ['4200', { id: 'fac_a', code: '4200', role: null, activeFrom: null, activeUntil: null }],
    ['1600', { id: 'fac_b', code: '1600', role: null, activeFrom: null, activeUntil: '2027-04-30' }],
    ['1610', { id: 'fac_c', code: '1610', role: null, activeFrom: '2027-05-01', activeUntil: null }],
    ['1990', { id: 'fac_d', code: '1990', role: 'suspense', activeFrom: null, activeUntil: null }],
    ['1100', { id: 'fac_e', code: '1100', role: 'bank', activeFrom: null, activeUntil: null }],
    ['1520', { id: 'fac_f', code: '1520', role: 'vat_receivable', activeFrom: null, activeUntil: null }],
  ]),
  closed: false,
  ...over,
});

const line = (
  accountCode: string,
  debit: number,
  credit: number,
  vatCode: string | null = null,
  placeholder?: boolean,
) => ({
  accountCode,
  debit,
  credit,
  vatCode: vatCode as never,
  ...(placeholder === undefined ? {} : { placeholder }),
});

describe('what keeps a booking from being posted', () => {
  it('finds nothing in a good booking', () => {
    expect(proposalProblems([line('4200', 1000, 0), line('1610', 0, 1000)], facts())).toEqual([]);
  });

  it('finds each problem once, in a fixed order', () => {
    expect(
      proposalProblems(
        [line('4200', 1000, 0, 'review'), line('1610', 0, 900), line('9999', 5, 5), line('4200', 0, 0)],
        facts({ closed: true, entryDate: '2026-12-31' }),
      ),
    ).toEqual([
      'unbalanced',
      'unknown_account',
      'inactive_account',
      'closed_period',
      'before_start',
      'vat_review',
      'both_sides',
      'zero_line',
    ]);
    expect(proposalProblems([line('4200', 1000, 0)], facts())).toEqual(['unbalanced', 'too_few_lines']);
  });

  it('holds back a line Whombat put on suspense until a person chooses its account', () => {
    const guessed = [line('1990', 1000, 0, null, true), line('1610', 0, 1000)];
    expect(proposalProblems(guessed, facts())).toEqual(['choose_account']);
    // Moved to another account, or saved on suspense on purpose, it may be posted.
    expect(proposalProblems([line('4200', 1000, 0, null, true), line('1610', 0, 1000)], facts())).toEqual([]);
    expect(proposalProblems([line('1990', 1000, 0), line('1610', 0, 1000)], facts())).toEqual([]);
  });

  it('asks for the VAT of a bank line’s money moved to or from a VAT account', () => {
    const fromBank = { bankLineId: 'fbn_refund' };
    // The tax office pays back VAT: without a code it would lower the input VAT of the return it lands in.
    const refund = [{ ...line('1100', 3000, 0), ...fromBank }, line('1520', 0, 3000)];
    expect(proposalProblems(refund, facts())).toEqual(['vat_review']);
    expect(proposalProblems([refund[0] as never, line('1520', 0, 3000, 'none')], facts())).toEqual([]);
    // Input VAT booked by hand, not from a bank line, still counts as it is.
    expect(proposalProblems([line('1100', 0, 3000), line('1520', 3000, 0)], facts())).toEqual([]);
  });

  it('takes a bank line’s booking from the proposal, whatever its lines say', () => {
    // The owner's or the assistant's lines carry no link of their own: the proposal's bank line and kind decide.
    const bare = [line('1100', 3000, 0), line('1520', 0, 3000)];
    expect(proposalProblems(bare, facts(), { kind: 'memorial', bankLineId: 'fbn_refund' })).toEqual([
      'vat_review',
    ]);
    expect(proposalProblems(bare, facts(), { kind: 'bank', bankLineId: null })).toEqual(['vat_review']);
    expect(proposalProblems(bare, facts(), { kind: 'memorial', bankLineId: null })).toEqual([]);
  });

  it('refuses sums past what a number holds exactly', () => {
    const big = Number.MAX_SAFE_INTEGER;
    expect(
      proposalProblems([line('4200', big, 0), line('4200', big, 0), line('1610', 0, 1)], facts()),
    ).toContain('unbalanced');
  });
});
