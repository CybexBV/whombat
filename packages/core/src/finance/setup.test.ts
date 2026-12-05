import { describe, expect, it } from 'vitest';
import {
  booksInPeriod,
  type DaySpan,
  nextVatReturn,
  type SetupBusiness,
  setupFacts,
  type TodoDatedPlace,
  todoBookingSpan,
  vatLineCounts,
} from './setup.js';

const A = 'fad_a';
const B = 'fad_b';
const place = (over: Partial<TodoDatedPlace>): TodoDatedPlace => ({
  kind: 'dossier',
  administrationId: A,
  date: '2026-11-03',
  dossierId: null,
  bankLineId: null,
  ...over,
});

describe('the period filter', () => {
  const days = new Map<string, DaySpan | null>([
    // A late purchase dated in Q3 that arrived in Q4 books in Q4.
    ['late', { from: '2026-10-02', to: '2026-10-02' }],
    // One whose arrival is still asked may fall in Q3 or Q4.
    ['asked', { from: '2026-09-20', to: '2026-10-05' }],
    // One dated before its business's first day books in none of its returns.
    ['before', null],
  ]);

  it('dates a document as the return does, everything else by its own day', () => {
    expect(todoBookingSpan(place({ dossierId: 'late', date: '2026-09-28' }), days)).toEqual({
      from: '2026-10-02',
      to: '2026-10-02',
    });
    // One the server couldn't date keeps the item's own day.
    expect(todoBookingSpan(place({ dossierId: 'undated', date: '2026-09-28' }), days)).toEqual({
      from: '2026-09-28',
      to: '2026-09-28',
    });
    expect(todoBookingSpan(place({ kind: 'overdue_invoice' }), days)).toBeNull();
    expect(todoBookingSpan(place({ kind: 'deadline' }), days)).toBeNull();
    expect(todoBookingSpan(place({ kind: 'item' }), days)).toBeNull();
  });

  it('dates what is about a payment by the payment’s day, also when it names an invoice', () => {
    // April's payment of a March invoice: a question about it and its draft book in April.
    const march = new Map<string, DaySpan | null>([['inv', { from: '2026-03-10', to: '2026-03-10' }]]);
    const asked = place({ kind: 'question', dossierId: 'inv', bankLineId: 'l1', date: '2026-04-08' });
    expect(todoBookingSpan(asked, march)).toEqual({ from: '2026-04-08', to: '2026-04-08' });
    const drafted = place({ kind: 'draft', dossierId: 'inv', bankLineId: 'l1', date: '2026-04-08' });
    expect(booksInPeriod(drafted, '2026-Q1', march)).toBe(false);
    expect(booksInPeriod(drafted, '2026-Q2', march)).toBe(true);
    // The invoice's own item stays on its day.
    expect(booksInPeriod(place({ dossierId: 'inv', date: null }), '2026-Q1', march)).toBe(true);
  });

  it('leaves a document from before the books out of every period, also its draft someone dated later', () => {
    // Someone's draft of a 28 December invoice, dated in the books' Q4: the invoice still books in no return.
    for (const kind of ['dossier', 'draft', 'question'] as const) {
      const item = place({ kind, dossierId: 'before', date: '2026-11-05' });
      expect(todoBookingSpan(item, days)).toBeNull();
      expect(booksInPeriod(item, '2026-Q4', days)).toBe(false);
    }
    // A payment about it still books on the payment's day.
    const paid = place({ kind: 'question', dossierId: 'before', bankLineId: 'l1', date: '2026-11-05' });
    expect(booksInPeriod(paid, '2026-Q4', days)).toBe(true);
    expect(vatLineCounts([place({ dossierId: 'before' })], A, '2026-Q4', days).documents).toBe(0);
  });

  it('keeps what books in the period, the days an asked arrival may fall on included', () => {
    const q4 = (p: TodoDatedPlace) => booksInPeriod(p, '2026-Q4', days);
    expect(q4(place({ dossierId: 'late', date: '2026-09-28' }))).toBe(true);
    expect(q4(place({ dossierId: 'asked', date: '2026-09-20' }))).toBe(true);
    expect(booksInPeriod(place({ dossierId: 'asked' }), '2026-Q3', days)).toBe(true);
    expect(q4(place({ kind: 'bank_line', bankLineId: 'l1', date: '2026-12-31' }))).toBe(true);
    expect(q4(place({ kind: 'bank_line', bankLineId: 'l1', date: '2027-01-01' }))).toBe(false);
    expect(q4(place({ kind: 'draft', bankLineId: 'l1', date: '2026-09-30' }))).toBe(false);
    expect(q4(place({ kind: 'deadline', date: '2026-11-01' }))).toBe(false);
  });

  it('counts a business’s documents, bank lines and other items in its return’s period', () => {
    const places = [
      place({ dossierId: 'late' }),
      place({ dossierId: 'asked' }),
      place({ kind: 'question', dossierId: 'x', date: '2026-12-01' }),
      place({ kind: 'bank_line', bankLineId: 'l1', date: '2026-11-11' }),
      place({ kind: 'draft', bankLineId: 'l2', date: '2026-10-11' }),
      place({ kind: 'bank_line', bankLineId: 'l3', date: '2026-07-11' }),
      place({ kind: 'bank_line', bankLineId: 'l4', date: '2026-11-11', administrationId: B }),
      place({ kind: 'difference', date: '2026-12-31' }),
    ];
    expect(vatLineCounts(places, A, '2026-Q4', days)).toEqual({ documents: 3, bankLines: 2, others: 1 });
    expect(vatLineCounts(places, B, '2026-Q4', days)).toEqual({ documents: 0, bankLines: 1, others: 0 });
  });
});

describe('nextVatReturn', () => {
  const vat = (period: string, dueDate: string | null, doneAt: string | null = null) => ({
    kind: 'vat',
    period,
    dueDate,
    doneAt,
  });

  it('takes the earliest return begun by today and due today or later, not filed or done', () => {
    const dates = [vat('2026-Q3', '2026-10-31'), vat('2026-Q4', '2027-01-31'), vat('2027-Q1', '2027-04-30')];
    expect(nextVatReturn(dates, new Set(), '2026-12-05')).toEqual({ period: '2026-Q4', due: '2027-01-31' });
    // In January the quarter just ended is still the one due next.
    expect(nextVatReturn(dates, new Set(), '2027-01-10')).toEqual({ period: '2026-Q4', due: '2027-01-31' });
    expect(nextVatReturn(dates, new Set(['2026-Q4']), '2027-01-10')).toEqual({
      period: '2027-Q1',
      due: '2027-04-30',
    });
    expect(
      nextVatReturn([vat('2026-Q4', '2027-01-31', '2027-01-05T10:00:00Z')], new Set(), '2027-01-10'),
    ).toBeNull();
    expect(
      nextVatReturn([{ ...vat('2026', '2027-03-31'), kind: 'vpb' }], new Set(), '2026-12-05'),
    ).toBeNull();
    expect(nextVatReturn([vat('2026-Q4', null)], new Set(), '2026-12-05')).toBeNull();
  });
});

describe('setupFacts', () => {
  const business = (over: Partial<SetupBusiness> = {}): SetupBusiness => ({
    administrationId: A,
    startDate: '2026-01-01',
    returnPeriod: '2026-Q4',
    accounts: [],
    hasOpening: true,
    earlierReturns: [],
    dismissed: new Set(),
    ...over,
  });
  const keys = (b: SetupBusiness, today = '2026-12-05') => setupFacts(b, today).map((f) => f.key);

  it('names an account without statements and one whose statements stop early', () => {
    const b = business({
      accounts: [
        { id: 'fbk_none', name: 'Zakelijk', linked: false, hasStatements: false, stopsOn: null },
        { id: 'fbk_short', name: 'ING', linked: false, hasStatements: true, stopsOn: '2026-12-04' },
        { id: 'fbk_whole', name: 'Spaar', linked: false, hasStatements: true, stopsOn: null },
        { id: 'fbk_link', name: 'Linked', linked: true, hasStatements: false, stopsOn: null },
      ],
    });
    const facts = setupFacts(b, '2026-12-05');
    expect(facts.map((f) => f.key)).toEqual(['no_statements:fbk_none', 'statements_stop:fbk_short:2026-Q4']);
    expect(facts[1]).toMatchObject({
      kind: 'statements_stop',
      lastDay: '2026-12-04',
      periodEnd: '2026-12-31',
    });
    // Statements up to today leave nothing to import yet; without a return there is no period to reach.
    expect(keys(b, '2026-12-04')).toEqual(['no_statements:fbk_none']);
    expect(keys({ ...b, returnPeriod: null })).toEqual(['no_statements:fbk_none']);
  });

  it('asks once about the opening balance and about earlier returns nobody settled', () => {
    const b = business({
      hasOpening: false,
      earlierReturns: [
        { period: '2026-Q1', settled: false },
        { period: '2026-Q2', settled: true },
        { period: '2026-Q3', settled: false },
      ],
    });
    const facts = setupFacts(b, '2026-12-05');
    expect(facts.map((f) => f.key)).toEqual(['opening_balance', 'earlier_returns:2026-Q3']);
    expect(facts[1]).toMatchObject({ first: '2026-Q1', last: '2026-Q3', count: 2 });
  });

  it('asks a stopped business only about its earlier returns once nothing is left to file', () => {
    const b = business({
      endedOn: '2026-06-30',
      returnPeriod: null,
      hasOpening: false,
      accounts: [{ id: 'fbk_none', name: 'Zakelijk', linked: false, hasStatements: false, stopsOn: null }],
      earlierReturns: [{ period: '2026-Q1', settled: false }],
    });
    expect(keys(b)).toEqual(['earlier_returns:2026-Q1']);
    // While its last return is still to come, it needs the books up to its last day.
    expect(keys({ ...b, returnPeriod: '2026-Q2', earlierReturns: [] })).toEqual([
      'no_statements:fbk_none',
      'opening_balance',
    ]);
  });

  it('wants statements of a business that stops within the period only up to its last day', () => {
    const b = business({
      endedOn: '2026-11-15',
      accounts: [{ id: 'fbk_ing', name: 'ING', linked: false, hasStatements: true, stopsOn: '2026-11-15' }],
    });
    expect(keys(b)).toEqual([]);
    expect(
      keys({ ...b, accounts: [{ ...b.accounts[0], stopsOn: '2026-10-31' }] as SetupBusiness['accounts'] }),
    ).toEqual(['statements_stop:fbk_ing:2026-Q4']);
  });

  it('leaves out what the owner dismissed, and asks only about returns after those', () => {
    const b = business({
      hasOpening: false,
      accounts: [{ id: 'fbk_none', name: 'Zakelijk', linked: false, hasStatements: false, stopsOn: null }],
      earlierReturns: [
        { period: '2026-Q1', settled: false },
        { period: '2026-Q2', settled: false },
        { period: '2026-Q3', settled: false },
      ],
      dismissed: new Set(['opening_balance', 'no_statements:fbk_none', 'earlier_returns:2026-Q2']),
    });
    const facts = setupFacts(b, '2026-12-05');
    expect(facts.map((f) => f.key)).toEqual(['earlier_returns:2026-Q3']);
    expect(facts[0]).toMatchObject({ first: '2026-Q3', count: 1 });
    expect(
      setupFacts({ ...b, dismissed: new Set([...b.dismissed, 'earlier_returns:2026-Q3']) }, '2026-12-05'),
    ).toEqual([]);
  });
});
