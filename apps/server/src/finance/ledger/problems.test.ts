import { describe, expect, it } from 'vitest';
import { type ProblemFacts, proposalProblems } from './problems';

const facts = (over: Partial<ProblemFacts> = {}): ProblemFacts => ({
  entryDate: '2027-05-02',
  startDate: '2027-01-01',
  accounts: new Map(
    (
      [
        ['4200', 'expense', null, null, null],
        ['1600', 'liability', null, null, '2027-04-30'],
        ['1610', 'liability', null, '2027-05-01', null],
        ['1990', 'asset', 'suspense', null, null],
        ['1100', 'asset', 'bank', null, null],
        ['1520', 'asset', 'vat_receivable', null, null],
        ['1530', 'liability', 'vat_reverse_charge', null, null],
        ['1500', 'liability', 'vat_payable', null, null],
        ['1300', 'asset', 'receivables', null, null],
        ['8000', 'revenue', null, null, null],
      ] as const
    ).map(([code, type, role, activeFrom, activeUntil]) => [
      code,
      { id: `fac_${code}`, code, type, role, activeFrom, activeUntil },
    ]),
  ),
  closed: false,
  baseCurrency: 'EUR',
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

  it('holds back a purchase under reverse charge whose VAT pair no longer fits it', () => {
    const rc = (accountCode: string, debit: number, credit: number, vatBase: number) => ({
      ...line(accountCode, debit, credit, 'eu_services'),
      vatRate: '21',
      vatBase,
    });
    const fits = [rc('4200', 10000, 0, 10000), rc('1520', 2100, 0, 10000), rc('1530', 0, 2100, 10000)];
    expect(proposalProblems([...fits, line('1610', 0, 10000)], facts())).toEqual([]);
    // The purchase went up to €200 and its VAT stayed at €21.
    const stale = [
      { ...rc('4200', 20000, 0, 10000), vatBase: null },
      ...fits.slice(1),
      line('1610', 0, 20000),
    ];
    expect(proposalProblems(stale, facts())).toEqual(['vat_review']);
  });

  it('holds a line’s euros to its foreign amount at its rate', () => {
    const usd = (
      accountCode: string,
      debit: number,
      credit: number,
      sourceAmount: number,
      fxRate = '0.9',
    ) => ({
      ...line(accountCode, debit, credit),
      sourceCurrency: 'USD',
      sourceAmount,
      fxRate,
      fxSource: 'manual' as const,
    });
    expect(proposalProblems([usd('4200', 9000, 0, 10000), usd('1610', 0, 9000, 10000)], facts())).toEqual([]);
    // A zero rate, a rate without where it came from, or euros that aren't $100 at 0.9.
    expect(proposalProblems([usd('4200', 9000, 0, 10000, '0'), line('1610', 0, 9000)], facts())).toEqual([
      'unbalanced',
    ]);
    const unsourced = { ...usd('4200', 9000, 0, 10000), fxSource: null };
    expect(proposalProblems([unsourced, line('1610', 0, 9000)], facts())).toEqual(['unbalanced']);
    expect(proposalProblems([usd('4200', 20000, 0, 10000), line('1610', 0, 20000)], facts())).toEqual([
      'unbalanced',
    ]);
    // A reverse-charge pair whose dollars agree, its euros both €21.00 where $21.00 at 0.9 is €18.90.
    const rc = (accountCode: string, debit: number, credit: number, sourceAmount: number) => ({
      ...usd(accountCode, debit, credit, sourceAmount),
      vatCode: 'eu_services' as const,
      vatRate: '21',
      vatBase: 9000,
    });
    const purchase = [rc('4200', 9000, 0, 10000), line('1610', 0, 9000)];
    expect(
      proposalProblems([...purchase, rc('1520', 1890, 0, 2100), rc('1530', 0, 1890, 2100)], facts()),
    ).toEqual([]);
    // Its euros aren't its dollars at its rate, and so its VAT isn't the purchase's either.
    expect(
      proposalProblems([...purchase, rc('1520', 2100, 0, 2100), rc('1530', 0, 2100, 2100)], facts()),
    ).toEqual(['unbalanced', 'vat_review']);
    // At another rate than the purchase's, its euros are its dollars at its own rate, but not the purchase's VAT.
    const at = (l: ReturnType<typeof rc>) => ({ ...l, fxRate: '1.00' });
    expect(
      proposalProblems([...purchase, at(rc('1520', 2100, 0, 2100)), at(rc('1530', 0, 2100, 2100))], facts()),
    ).toEqual(['vat_review']);
    // A pair kept in euros is 21% of the €90.00 the purchase books, whatever base its lines name.
    const named = { vatCode: 'eu_services' as const, vatRate: '21', vatBase: 10000 };
    const claimed = [{ ...rc('4200', 9000, 0, 10000), vatBase: 10000 }, line('1610', 0, 9000)];
    expect(
      proposalProblems(
        [...claimed, { ...line('1520', 2100, 0), ...named }, { ...line('1530', 0, 2100), ...named }],
        facts(),
      ),
    ).toEqual(['vat_review']);
    expect(
      proposalProblems(
        [...claimed, { ...line('1520', 1890, 0), ...named }, { ...line('1530', 0, 1890), ...named }],
        facts(),
      ),
    ).toEqual([]);
  });

  it('holds back a VAT code where the return can’t count it', () => {
    const sale = [
      line('1300', 12100, 0),
      line('8000', 0, 10000, 'nl_high'),
      line('1500', 0, 2100, 'nl_high'),
    ];
    expect(proposalProblems(sale, facts())).toEqual([]);
    // The same sale's turnover parked on suspense: 1a would get its VAT and no turnover.
    const parked = [
      line('1300', 12100, 0),
      line('1990', 0, 10000, 'nl_high'),
      line('1500', 0, 2100, 'nl_high'),
    ];
    expect(proposalProblems(parked, facts())).toEqual(['vat_review']);
    // While it is Whombat's own guess, choosing the account comes first.
    const guessed = parked.map((l) => (l.accountCode === '1990' ? { ...l, placeholder: true } : l));
    expect(proposalProblems(guessed, facts())).toEqual(['choose_account']);
    // A code on the bank would count a payment as a purchase.
    expect(proposalProblems([line('1100', 1000, 0, 'eu_services'), line('1300', 0, 1000)], facts())).toEqual([
      'vat_review',
    ]);
    // An expense the chart gives the bank role (a bank account books on it) is the bank too.
    const accounts = new Map(facts().accounts);
    accounts.set('4300', {
      id: 'fac_4300',
      code: '4300',
      type: 'expense',
      role: 'bank',
      activeFrom: null,
      activeUntil: null,
    });
    expect(
      proposalProblems([line('4300', 1000, 0, 'nl_high'), line('1610', 0, 1000)], facts({ accounts })),
    ).toEqual(['vat_review']);
  });

  it('holds back a sale at 21% or 9% whose VAT isn’t its rate of the turnover, and lets a purchase through', () => {
    // €100 of turnover at 21% with no VAT, and with €10.50: 1a would count €0 or €10.50 of VAT on it.
    expect(proposalProblems([line('1300', 10000, 0), line('8000', 0, 10000, 'nl_high')], facts())).toEqual([
      'vat_review',
    ]);
    expect(
      proposalProblems(
        [line('1300', 11050, 0), line('8000', 0, 10000, 'nl_high'), line('1500', 0, 1050, 'nl_high')],
        facts(),
      ),
    ).toEqual(['vat_review']);
    // A credit note is the same the other way round.
    expect(
      proposalProblems(
        [line('8000', 10000, 0, 'nl_high'), line('1500', 2100, 0, 'nl_high'), line('1300', 0, 12100)],
        facts(),
      ),
    ).toEqual([]);
    // An invoice of ten lines may round each line's VAT: four cents off fit only when its dossier says so.
    const rounded = [
      line('1300', 149310, 0),
      line('8000', 0, 123400, 'nl_high'),
      line('1500', 0, 25910, 'nl_high'),
    ];
    expect(proposalProblems(rounded, facts())).toEqual(['vat_review']);
    expect(proposalProblems(rounded, facts({ invoiceLines: () => 10 }))).toEqual([]);
    // A purchase's VAT is what its supplier charged: the return lists it, posting lets it through.
    expect(
      proposalProblems(
        [line('4200', 10000, 0, 'nl_high'), line('1520', 2000, 0, 'nl_high'), line('1610', 0, 12000)],
        facts(),
      ),
    ).toEqual([]);
  });

  it('refuses sums past what a number holds exactly', () => {
    const big = Number.MAX_SAFE_INTEGER;
    expect(
      proposalProblems([line('4200', big, 0), line('4200', big, 0), line('1610', 0, 1)], facts()),
    ).toContain('unbalanced');
  });
});
