import type {
  FinanceBusinessGroup,
  FinanceItemAsk,
  FinanceSetupFact,
  FinanceSupplierCard,
  FinanceTodoCounts,
  FinanceTodoItem,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  BOOK_ALL_KEY,
  FOLD_FIRST,
  foldShown,
  invoiceGroupAnswers,
  invoiceGroupEntryKey,
  invoiceGroupFacts,
  invoiceGroupItems,
  itemAnswerChoices,
  localDay,
  type ReviewEntry,
  receiptGroupItems,
  reviewEntries,
  reviewLater,
  reviewOrder,
  reviewProgress,
  reviewStart,
  reviewStep,
  supplierAdvice,
  supplierEntryKey,
  todoCountsShown,
  todoTotal,
  vatUrgent,
  waitingOnlyForBank,
} from './review';

const HOLD = 'fad_0000000000000000000001';
const TRADE = 'fad_0000000000000000000002';

const counts: FinanceTodoCounts = { ready: 3, choice: 10, look: 4, reading: 2 };

it('only suggests waiting for the bank if the owner has nothing else to check', () => {
  const wait = {
    waitingForBank: true,
    unexplainedPayments: 0,
    waitingDocuments: 0,
    reviewLines: 0,
    differencesOpen: 0,
  };
  expect(waitingOnlyForBank(wait, false)).toBe(true);
  expect(waitingOnlyForBank({ ...wait, setAsidePayments: 1 }, false)).toBe(false);
  expect(waitingOnlyForBank({ ...wait, setAsidePayments: 1 }, true)).toBe(true);
  expect(waitingOnlyForBank({ ...wait, unroutedDocuments: 1 }, true)).toBe(false);
  expect(waitingOnlyForBank({ ...wait, differencesOpen: 1 }, false)).toBe(false);
});

function item(
  key: string,
  group: FinanceTodoItem['group'],
  date: string | null,
  extra: Partial<FinanceTodoItem> = {},
) {
  return {
    key,
    group,
    kind: 'question',
    administrationId: HOLD,
    date,
    ...extra,
  } as FinanceTodoItem;
}

function card(id: string, documents: number, extra: Partial<FinanceSupplierCard> = {}): FinanceSupplierCard {
  return {
    administrationId: HOLD,
    counterpartyId: id,
    name: id,
    documents,
    firstDay: '2026-03-01',
    lastDay: '2026-11-01',
    chosen: null,
    suggested: null,
    suggestedAccountCode: null,
    options: [],
    ...extra,
  } as FinanceSupplierCard;
}

function group(key: string, waiting: number, day = '2026-05-01'): FinanceBusinessGroup {
  return {
    by: 'supplier',
    key,
    name: key,
    waiting,
    dossiers: [{ id: `fds_${key}`, issueDate: day } as FinanceBusinessGroup['dossiers'][number]],
  };
}

const fact = (key: string, administrationId = HOLD) =>
  ({ administrationId, key }) as unknown as FinanceSetupFact;

describe('todoCountsShown', () => {
  it('counts each card once, on top of the box’s rows', () => {
    const shown = todoCountsShown(
      {
        counts,
        supplierCards: [card('a', 24), card('b', 3, { chosen: {} as never })],
        businessGroups: [group('g1', 3), group('g2', 2)],
        beforeStart: [{ administrationId: HOLD } as never],
        setup: [fact('opening_balance'), fact('earlier_returns:2026-Q3')],
        bankLinks: [{} as never],
        yearEnd: [{} as never, {} as never],
        receiptGroups: [{ administrationId: TRADE, count: 4, receipts: [] } as never],
      },
      {
        supplierCards: true,
        businessGroups: true,
        beforeStart: true,
        setup: true,
        bankLinks: true,
        yearEnd: true,
        receiptGroups: true,
      },
    );
    // One waiting supplier card (the chosen one is rows again), two groups, one receipts' card, two setup facts: six
    // more choices.
    expect(shown).toEqual({ ready: 3, choice: 16, look: 8, reading: 2 });
    expect(todoTotal(shown as FinanceTodoCounts)).toBe(27);
  });

  it('counts a supplier’s invoices’ card as one choice, only where the app shows it', () => {
    const list = {
      counts,
      invoiceGroups: [
        { administrationId: HOLD, counterpartyId: 'fcp_a', count: 7, invoices: [] },
        { administrationId: HOLD, counterpartyId: 'fcp_b', count: 2, invoices: [] },
      ] as never,
    };
    expect(todoCountsShown(list, { invoiceGroups: true })).toEqual({ ...counts, choice: 12 });
    expect(todoCountsShown(list, {})).toBe(counts);
  });

  it('leaves out what this app doesn’t show, and adds other parts’ cards', () => {
    const list = { counts, businessGroups: [group('g1', 3)], setup: [fact('x')] };
    expect(todoCountsShown(list, {})).toBe(counts);
    expect(todoCountsShown(list, { setup: true }, { choice: 2, look: 1 })).toEqual({
      ...counts,
      choice: 13,
      look: 5,
    });
    expect(todoCountsShown(null, { setup: true })).toBeNull();
  });
});

describe('vatUrgent', () => {
  it('keeps a return due within two weeks, or overdue, on top', () => {
    expect(vatUrgent('2027-01-31', '2027-01-17')).toBe(true);
    expect(vatUrgent('2027-01-31', '2027-01-16')).toBe(false);
    expect(vatUrgent('2027-01-31', '2027-02-03')).toBe(true);
    expect(vatUrgent(null, '2027-02-03')).toBe(false);
    expect(localDay(new Date(2027, 0, 5, 23, 30))).toBe('2027-01-05');
  });
});

describe('foldShown', () => {
  it('shows the first five until all are asked for', () => {
    const many = Array.from({ length: 12 }, (_, i) => i);
    expect(foldShown(many, false)).toEqual({ shown: many.slice(0, FOLD_FIRST), hidden: 7 });
    expect(foldShown(many, true)).toEqual({ shown: many, hidden: 0 });
    expect(foldShown([1, 2, 3], false)).toEqual({ shown: [1, 2, 3], hidden: 0 });
  });
});

describe('reviewOrder', () => {
  const items = [
    item('b:old', 'choice', '2026-01-10', { kind: 'bank_line' }),
    item('d:q4', 'choice', '2026-11-02'),
    item('d:look-q4', 'look', '2026-10-05'),
    item('d:look-old', 'look', '2026-02-01'),
    item('d:undated', 'choice', null),
    item('p:r1', 'ready', '2026-11-03'),
    item('p:r2', 'ready', '2026-11-01'),
    item('o:late', 'look', '2026-09-01', { kind: 'overdue_invoice' }),
    item('d:trade-q4', 'choice', '2026-10-20', { administrationId: TRADE }),
  ];
  const entries = reviewEntries({
    items,
    bookAll: { keys: ['p:r1', 'p:r2'], count: 2 },
    supplierCards: [card('small', 2), card('big', 24, { payments: 3 })],
    businessGroups: [group('g', 23)],
    setup: [fact('opening_balance')],
  });
  const vat = [
    { administrationId: HOLD, period: '2026-Q4', due: '2027-01-31' },
    { administrationId: TRADE, period: '2026-10', due: '2026-11-30' },
  ];

  it('books what is ready as one card, then the cards that clear the most, then the return’s, then the rest', () => {
    expect(reviewOrder(entries, vat).map((e) => e.key)).toEqual([
      BOOK_ALL_KEY,
      supplierEntryKey(card('big', 24)),
      'business_group:g',
      supplierEntryKey(card('small', 2)),
      // Trading's October return is due first.
      'd:trade-q4',
      'setup:' + `${HOLD}|opening_balance`,
      'd:look-q4',
      'd:q4',
      // The rest: questions before what needs a look, oldest first, undated last.
      'b:old',
      'd:undated',
      'd:look-old',
    ]);
  });

  it('leaves out what only a later statement settles, and counts what one answer clears', () => {
    expect(entries.some((e) => e.key === 'o:late')).toBe(false);
    expect(entries.find((e) => e.kind === 'supplier' && e.clears === 27)).toBeDefined();
    expect(entries.find((e) => e.key === BOOK_ALL_KEY)?.date).toBe('2026-11-01');
  });

  it('keeps a lone ready row as itself, first', () => {
    const lone = reviewEntries({
      items: [item('d:a', 'choice', '2026-01-01'), item('p:r', 'ready', '2026-12-01')],
      bookAll: { keys: ['p:r'], count: 1 },
    });
    expect(reviewOrder(lone).map((e) => e.key)).toEqual(['p:r', 'd:a']);
  });
});

describe('the walk', () => {
  const order = ['a', 'b', 'c', 'd'];
  it('goes on after an answer and a skip, and Back brings the skipped one back', () => {
    let s = reviewStart(order);
    expect(s.at).toBe('a');
    s = reviewStep(s, { type: 'answered' });
    expect(s.at).toBe('b');
    s = reviewStep(s, { type: 'skip' });
    expect(s).toMatchObject({ at: 'c', done: ['a'], skipped: ['b'] });
    s = reviewStep(s, { type: 'back' });
    expect(s).toMatchObject({ at: 'b', skipped: [] });
    s = reviewStep(s, { type: 'skip' });
    s = reviewStep(s, { type: 'answered' });
    s = reviewStep(s, { type: 'answered' });
    expect(s).toMatchObject({ at: null, done: ['a', 'c', 'd'], skipped: ['b'] });
    s = reviewStep(s, { type: 'again' });
    expect(s).toMatchObject({ at: 'b', skipped: [] });
  });

  it('follows the lists: a card answered elsewhere goes, a new one joins at the end', () => {
    let s = reviewStart(order);
    s = reviewStep(s, { type: 'live', keys: ['b', 'c', 'd'] });
    expect(s).toMatchObject({ at: 'b', done: ['a'] });
    s = reviewStep(s, { type: 'live', keys: ['b', 'd', 'e'] });
    expect(s).toMatchObject({ at: 'b', done: ['a', 'c'], order: ['a', 'b', 'c', 'd', 'e'] });
    s = reviewStep(s, { type: 'answered' });
    expect(s.at).toBe('d');
    // The walk ended; a card that comes later is shown.
    s = reviewStep(reviewStep(s, { type: 'answered' }), { type: 'answered' });
    expect(s.at).toBeNull();
    s = reviewStep(s, { type: 'live', keys: ['f'] });
    expect(s.at).toBe('f');
  });

  it('keeps rows left out of Book all for later, as skipped ones that come back at the end', () => {
    let s = reviewStep(reviewStart(['all', 'q']), { type: 'answered' });
    s = reviewStep(s, { type: 'later', keys: ['r1', 'r2'] });
    expect(s).toMatchObject({ at: 'q', skipped: ['r1', 'r2'] });
    // The lists read again show them as rows of their own: still skipped, not shown now.
    s = reviewStep(s, { type: 'live', keys: ['q', 'r1', 'r2'] });
    expect(s).toMatchObject({ at: 'q', skipped: ['r1', 'r2'] });
    s = reviewStep(s, { type: 'answered' });
    expect(s.at).toBeNull();
    expect(reviewStep(s, { type: 'again' }).at).toBe('r1');
    // When one of them already showed (Book all's card went while it booked), it moves on.
    const shown = reviewStep(
      { order: ['r1', 'q'], at: 'r1', done: [], skipped: [] },
      { type: 'later', keys: ['r1'] },
    );
    expect(shown).toMatchObject({ at: 'q', skipped: ['r1'] });
  });

  it('says how far it is and about how long is left', () => {
    const entries = new Map<string, Pick<ReviewEntry, 'kind' | 'group'>>([
      ['a', { kind: 'book_all', group: null }],
      ['b', { kind: 'supplier', group: null }],
      ['c', { kind: 'row', group: 'choice' }],
      ['d', { kind: 'row', group: 'look' }],
    ]);
    let s = reviewStart(order);
    expect(reviewProgress(s, entries)).toEqual({ at: 1, about: 4, minutes: 3 });
    s = reviewStep(s, { type: 'answered' });
    // 40 + 20 + 60 seconds, and ten rows not read yet at 20 seconds each.
    expect(reviewProgress(s, entries, 10)).toEqual({ at: 2, about: 14, minutes: 6 });
    s = reviewStep(reviewStep(reviewStep(s, { type: 'skip' }), { type: 'answered' }), { type: 'answered' });
    expect(reviewProgress(s, entries)).toEqual({ at: 4, about: 4, minutes: 0 });
  });

  it('names what only a later statement or document settles', () => {
    const s = reviewStep(reviewStart(['a', 'b']), { type: 'skip' });
    const later = reviewLater(
      s,
      [
        item('o:1', 'look', null, { kind: 'overdue_invoice' }),
        item('p:2', 'look', null, { waitsOn: 'arrival_lookup' }),
      ],
      counts,
    );
    expect(later).toEqual({ skipped: 1, reading: 2, unpaid: 1, arriving: 1 });
  });
});

describe('a receipt’s “How was it paid?”', () => {
  const ask = (extra: Partial<FinanceItemAsk> = {}) => ({
    documentKind: 'receipt' as const,
    ownMoney: { role: 'current_account' as const, accountCode: '1800', accountName: 'Owner' },
    fuelVat: null,
    canNotReceipt: true,
    ...extra,
  });
  const answers = (list: ReturnType<typeof itemAnswerChoices>) =>
    list.map((c) => (c.keepVat ? `${c.answer}+vat` : c.answer));

  it('offers the business card first on a box that knows it, and only on a receipt', () => {
    expect(answers(itemAnswerChoices(ask(), true))).toEqual([
      'card',
      'own_money',
      'cash',
      'not_receipt',
      'later',
    ]);
    expect(answers(itemAnswerChoices(ask()))).toEqual(['own_money', 'cash', 'not_receipt', 'later']);
    expect(
      answers(itemAnswerChoices(ask({ documentKind: 'purchase_invoice', canNotReceipt: false }), true)),
    ).toEqual(['own_money', 'cash', 'later']);
  });

  it('puts what the owner already said first, and own money twice for fuel', () => {
    expect(answers(itemAnswerChoices(ask({ said: 'cash' }), true))[0]).toBe('cash');
    expect(answers(itemAnswerChoices(ask({ fuelVat: 1050, said: 'own_money' }), true))).toEqual([
      'own_money',
      'card',
      'own_money+vat',
      'cash',
      'not_receipt',
      'later',
    ]);
    // Own money it can't take yet is left out.
    expect(answers(itemAnswerChoices(ask({ ownMoney: null }), true))).not.toContain('own_money');
  });
});

describe('a receipts’ card', () => {
  it('sends each receipt it lists but those left out, with the open amount the card showed', () => {
    const receipt = (dossierId: string, open: number) => ({ dossierId, itemRef: `fcp_x:${dossierId}`, open });
    const group = { administrationId: HOLD, receipts: [receipt('fds_a', 1200), receipt('fds_b', 450)] };
    expect(receiptGroupItems(group as never)).toEqual([
      { administrationId: HOLD, dossierId: 'fds_a', itemRef: 'fcp_x:fds_a', open: 1200 },
      { administrationId: HOLD, dossierId: 'fds_b', itemRef: 'fcp_x:fds_b', open: 450 },
    ]);
    expect(receiptGroupItems(group as never, new Set(['fds_a'])).map((i) => i.dossierId)).toEqual(['fds_b']);
  });
});

describe('a supplier’s invoices’ card', () => {
  const own = { role: 'current_account' as const, accountCode: '1800', accountName: 'Owner' };
  const cashBox = { accountCode: '1000', accountName: 'Kas' };
  const invoice = (dossierId: string, documentDate: string | null, open: number, extra = {}) =>
    ({
      dossierId,
      itemRef: `fcp_h:${dossierId}`,
      documentDate,
      open,
      currency: 'EUR',
      ownMoney: own,
      cashAccount: null,
      ...extra,
    }) as unknown as FinanceItemAsk;
  const group = {
    administrationId: HOLD,
    counterpartyId: 'fcp_h',
    name: 'Hosting',
    count: 3,
    invoices: [
      invoice('fds_a', '2026-01-03', 1210),
      invoice('fds_b', '2026-04-03', 1210),
      invoice('fds_c', '2026-07-03', 1452),
    ],
  };

  it('sends each invoice it lists but those left out, with the open amount the card showed', () => {
    expect(invoiceGroupItems(group, new Set(['fds_b']))).toEqual([
      { administrationId: HOLD, dossierId: 'fds_a', itemRef: 'fcp_h:fds_a', open: 1210 },
      { administrationId: HOLD, dossierId: 'fds_c', itemRef: 'fcp_h:fds_c', open: 1452 },
    ]);
  });

  it('says their total and the days they span', () => {
    expect(invoiceGroupFacts(group)).toEqual({
      total: 3872,
      currency: 'EUR',
      from: '2026-01-03',
      to: '2026-07-03',
    });
  });

  it('offers own money, cash only where the business has a cash box, and Later', () => {
    const answers = (list: ReturnType<typeof invoiceGroupAnswers>) =>
      list.map((a) => (a.disabled ? `${a.answer}:off` : a.answer));
    expect(answers(invoiceGroupAnswers(group.invoices))).toEqual(['own_money', 'later']);
    expect(answers(invoiceGroupAnswers([invoice('fds_x', null, 1, { cashAccount: cashBox })]))).toEqual([
      'own_money',
      'cash',
      'later',
    ]);
    // One ticked invoice whose business can't take own money yet holds it back for all.
    expect(
      answers(invoiceGroupAnswers([...group.invoices, invoice('fds_y', null, 1, { ownMoney: null })])),
    ).toEqual(['own_money:off', 'later']);
  });

  it('is one card of the walk, which settles every invoice it lists', () => {
    const entries = reviewEntries({ items: [], bookAll: null, invoiceGroups: [group] });
    expect(entries).toEqual([
      {
        key: invoiceGroupEntryKey(group),
        kind: 'invoice_group',
        clears: 3,
        date: '2026-01-03',
        group: null,
        administrationId: HOLD,
      },
    ]);
  });
});

describe('supplierAdvice', () => {
  it('starts a card at Private only when the owner chose it for the supplier elsewhere', () => {
    expect(supplierAdvice({ suggested: 'private', suggestedFrom: 'other_business' })).toBe('private');
    // An older box suggests only the owner's own choice.
    expect(supplierAdvice({ suggested: 'private' })).toBe('private');
    expect(supplierAdvice({ suggested: 'private', suggestedFrom: 'known_supplier' })).toBeNull();
    // Any other guess stays a suggestion.
    expect(supplierAdvice({ suggested: 'phone_internet', suggestedFrom: 'known_supplier' })).toBe(
      'phone_internet',
    );
    expect(supplierAdvice({ suggested: null })).toBeNull();
  });
});
