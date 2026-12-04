import type { FinanceProposal, ProposalLine } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { VatLine } from './model';
import {
  actLeavesTodo,
  bookedLines,
  canSayNoVat,
  checkChips,
  choosingLeavesTodo,
  draftParty,
  draftTitle,
  enterIsThePages,
  shownBoxes,
  stepOf,
  titleWords,
  todoDocuments,
  vatHero,
} from './pageModel';
import {
  finishTodoDocument,
  forgetTodoOrder,
  keepTodoOrder,
  keptTodoOrder,
  noteTodoAnswers,
  todoOpen,
  todoOrderOf,
} from './todoOrder';

const line = (accountCode: string, amount: number, extra: Partial<ProposalLine> = {}): ProposalLine => ({
  accountCode,
  debit: amount > 0 ? amount : 0,
  credit: amount < 0 ? -amount : 0,
  description: '',
  vatCode: null,
  vatRate: null,
  vatBase: null,
  sourceCurrency: null,
  sourceAmount: null,
  fxRate: null,
  fxSource: null,
  counterpartyId: null,
  itemRef: null,
  documentId: null,
  bankLineId: null,
  ...extra,
});

const draft = (
  kind: FinanceProposal['kind'],
  lines: ProposalLine[],
  description = 'Acme Supplies B.V. · 2026-0412',
  invoiceNumber: string | null = '2026-0412',
) => ({ kind, description, invoiceNumber, lines });

const words = (key: string, vars: { party: string }) => `${key}(${vars.party})`;

describe('a draft’s title', () => {
  it('tells an invoice from the bank line that pays it', () => {
    const invoice = draft('purchase', [line('4300', 115000), line('1520', 24150), line('1600', -139150)]);
    const payment = draft('bank', [line('1600', 139150), line('1100', -139150, { bankLineId: 'fbn_1' })]);
    expect(draftTitle(invoice)).toEqual({
      key: 'fin.title.purchase',
      party: 'Acme Supplies B.V.',
      number: '2026-0412',
    });
    expect(draftTitle(payment)).toMatchObject({ key: 'fin.title.paid', party: 'Acme Supplies B.V.' });
    expect(titleWords(draftTitle(payment), words)).toBe('fin.title.paid(Acme Supplies B.V.) · 2026-0412');
  });

  it('says money in as From, by the bank line’s amount when it is known', () => {
    const received = draft('bank', [line('1100', 302500, { bankLineId: 'fbn_2' }), line('1300', -302500)]);
    expect(draftTitle(received).key).toBe('fin.title.from');
    expect(draftTitle(received, { amount: -5 }).key).toBe('fin.title.paid');
    const unnamed = draft('bank', [line('1600', 1240), line('1100', -1240)]);
    expect(draftTitle(unnamed).key).toBeNull();
    expect(draftTitle(unnamed, { bankCodes: new Set(['1100']) }).key).toBe('fin.title.paid');
    expect(draftTitle(received, { party: 'Example Customer B.V.' })).toMatchObject({
      party: 'Example Customer B.V.',
    });
  });

  it('names a sale, and a credit note by the side its open item is on', () => {
    expect(draftTitle(draft('sales', [line('1300', 100), line('8000', -100)])).key).toBe('fin.title.sales');
    const fromSupplier = draft('credit_note', [line('1600', 100, { itemRef: 'c:1' }), line('4300', -100)]);
    const toCustomer = draft('credit_note', [line('8000', 100), line('1300', -100, { itemRef: 'c:2' })]);
    expect(draftTitle(fromSupplier).key).toBe('fin.title.creditFrom');
    expect(draftTitle(toCustomer).key).toBe('fin.title.creditTo');
  });

  it('keeps the description of anything else', () => {
    const memo = draft('memorial', [line('4610', 100), line('1100', -100)], 'Bank costs October', null);
    expect(titleWords(draftTitle(memo), words)).toBe('Bank costs October');
    expect(draftParty({ description: '2026-0412', invoiceNumber: '2026-0412' })).toBeNull();
    expect(draftParty({ description: 'Bank costs', invoiceNumber: null })).toBe('Bank costs');
  });
});

describe('what gets booked', () => {
  const chart = [
    { code: '4300', name: 'Office costs', role: null },
    { code: '1520', name: 'VAT to claim back', role: 'vat_receivable' as const },
    { code: '1600', name: 'Creditors', role: 'payables' as const },
  ];

  it('puts the amount to pay last and names its lines from the chart', () => {
    const lines = bookedLines(
      [line('1600', -139150), line('4300', 115000, { vatCode: 'review' }), line('1520', 24150)],
      chart,
    );
    expect(lines.map((l) => [l.code, l.item, l.index])).toEqual([
      ['4300', null, 1],
      ['1520', null, 2],
      ['1600', 'pay', 0],
    ]);
    expect(lines[0]).toMatchObject({ name: 'Office costs', amount: 115000, review: true });
  });

  it('finds the open item by its reference too, and a debited one is to receive', () => {
    const lines = bookedLines([line('1300', 302500, { itemRef: 'c:VH-018' }), line('8000', -302500)], []);
    expect(lines.at(-1)).toMatchObject({ code: '1300', item: 'receive', name: '1300' });
  });
});

describe('the checks as chips', () => {
  it('shows the four always and any other only when it fails', () => {
    const chips = checkChips([
      { id: 'required', ok: true },
      { id: 'sums', ok: true },
      { id: 'vat_per_rate', ok: false },
      { id: 'dates', ok: true },
      { id: 'iban', ok: true },
      { id: 'vat_id', ok: false },
    ]);
    expect(chips.map((c) => [c.id, c.ok, c.key])).toEqual([
      ['sums', true, 'fin.dos.chip.sums'],
      ['vat_per_rate', false, 'fin.ck.vatOff'],
      ['dates', true, 'fin.dos.chip.dates'],
      ['required', true, 'fin.dos.chip.required'],
      ['vat_id', false, 'fin.ck.vatIdOff'],
    ]);
  });
});

describe('To do’s stepper', () => {
  const items = [
    { dossier: { id: 'fds_a' } },
    { dossier: null },
    { dossier: { id: 'fds_b' } },
    { dossier: { id: 'fds_a' } },
    { dossier: { id: 'fds_c' } },
  ] as never[];

  it('steps through the documents in To do’s order, each once', () => {
    const ids = todoDocuments(items);
    expect(ids).toEqual(['fds_a', 'fds_b', 'fds_c']);
    expect(stepOf(ids, ids, 'fds_b')).toEqual({
      at: 2,
      total: 3,
      prev: 'fds_a',
      next: 'fds_c',
      after: 'fds_c',
    });
  });

  it('after the last one goes to the first left, and with none left back to To do', () => {
    expect(stepOf(['fds_a', 'fds_b'], ['fds_a', 'fds_b'], 'fds_b').after).toBe('fds_a');
    expect(stepOf(['fds_b'], ['fds_b'], 'fds_b').after).toBeNull();
    expect(stepOf(['fds_a'], ['fds_a'], 'fds_x')).toMatchObject({ at: null, after: 'fds_a' });
  });

  it('keeps its order when a decision moves a document in To do, and skips what left it', () => {
    const order = ['fds_a', 'fds_b', 'fds_c', 'fds_d'];
    // B was answered and went first; C was put aside.
    expect(stepOf(order, ['fds_b', 'fds_a', 'fds_d'], 'fds_b')).toEqual({
      at: 2,
      total: 4,
      prev: 'fds_a',
      next: 'fds_d',
      after: 'fds_d',
    });
    expect(stepOf(order, ['fds_a', 'fds_d'], 'fds_d')).toMatchObject({ at: 4, prev: 'fds_a', next: null });
    // One that came into To do since (a full first page takes the next one in) waits for To do: the count stays.
    expect(stepOf(order, ['fds_a', 'fds_d', 'fds_e'], 'fds_d')).toMatchObject({
      total: 4,
      next: null,
      after: 'fds_a',
    });
    expect(stepOf(order, ['fds_e'], 'fds_d')).toMatchObject({ total: 4, next: null, after: null });
  });

  it('keeps To do’s order from the first document opened until To do opens again', () => {
    forgetTodoOrder();
    // A read being read again isn't kept.
    expect(keptTodoOrder('s', [['fds_a', 'fds_b']], 'fds_a', false)).toEqual(['fds_a', 'fds_b']);
    expect(keptTodoOrder('s', [['fds_b'], ['fds_a']], 'fds_a', true)).toEqual(['fds_b', 'fds_a']);
    expect(keptTodoOrder('s', [['fds_a', 'fds_b']], 'fds_b', true)).toEqual(['fds_b', 'fds_a']);
    // Gone from To do: still the kept order. Opened afresh while in To do: To do's order now.
    expect(keptTodoOrder('s', [['fds_a']], 'fds_x', true)).toEqual(['fds_b', 'fds_a']);
    expect(keptTodoOrder('s', [['fds_c', 'fds_b']], 'fds_c', true)).toEqual(['fds_c', 'fds_b']);
    // Another business's To do keeps its own.
    expect(keptTodoOrder('t', [['fds_z']], 'fds_z', true)).toEqual(['fds_z']);
    forgetTodoOrder();
    expect(keptTodoOrder('s', [['fds_a', 'fds_c']], 'fds_c', true)).toEqual(['fds_a', 'fds_c']);
  });

  it('takes the order To do showed, before the page has read To do itself', () => {
    forgetTodoOrder();
    expect(keptTodoOrder('s', null, 'fds_b', false)).toBeNull();
    keepTodoOrder('s', [['fds_a', 'fds_b', 'fds_c']]);
    expect(keptTodoOrder('s', null, 'fds_b', false)).toEqual(['fds_a', 'fds_b', 'fds_c']);
    // The page's own read, after a decision moved B to another section, doesn't move it.
    expect(keptTodoOrder('s', [['fds_a'], ['fds_b', 'fds_c']], 'fds_b', true)).toEqual([
      'fds_a',
      'fds_b',
      'fds_c',
    ]);
    // To do showing another business's documents forgets this one's.
    keepTodoOrder('t', [['fds_z']]);
    expect(keptTodoOrder('s', null, 'fds_b', false)).toBeNull();
  });

  it('keeps To do’s order as To do had it: each section’s first 200 and any row shown past them, never added to', () => {
    forgetTodoOrder();
    // To do shows 50 rows a section and reads each section's first 200 for the stepper.
    expect(
      todoOrderOf(
        [['fds_a', 'fds_b'], ['fds_c'], []],
        [['fds_a', 'fds_b', 'fds_b2'], ['fds_c', 'fds_c2'], ['fds_d']],
      ),
    ).toEqual(['fds_a', 'fds_b', 'fds_b2', 'fds_c', 'fds_c2', 'fds_d']);
    // Rows shown past a section's first 200 (Show more) come after them.
    expect(todoOrderOf([['fds_a', 'fds_b', 'fds_b3']], [['fds_a', 'fds_b']])).toEqual([
      'fds_a',
      'fds_b',
      'fds_b3',
    ]);
    keepTodoOrder('s', [['fds_a', 'fds_b', 'fds_c']]);
    // The page's own reads, the first one too, add nothing: the count stays.
    expect(
      keptTodoOrder(
        's',
        [
          ['fds_a', 'fds_b', 'fds_x'],
          ['fds_c', 'fds_y'],
        ],
        'fds_c',
        true,
      ),
    ).toEqual(['fds_a', 'fds_b', 'fds_c']);
  });

  it('fills in a section To do was still reading in its own place, once, before it says a place', () => {
    forgetTodoOrder();
    // The second section (choice) wasn't read in full when B was opened; Z waits in the section after it.
    keepTodoOrder('s', [['fds_a'], ['fds_b', 'fds_c'], ['fds_z']], [1]);
    // No order, so no place or count, until the page's read is current.
    expect(keptTodoOrder('s', null, 'fds_b', false)).toBeNull();
    expect(
      keptTodoOrder('s', [['fds_a'], ['fds_b', 'fds_c', 'fds_d'], ['fds_z']], 'fds_b', false),
    ).toBeNull();
    // The first current read adds the rest of that section after its rows kept, before the later section.
    const full = ['fds_a', 'fds_b', 'fds_c', 'fds_d', 'fds_e', 'fds_z'];
    expect(
      keptTodoOrder(
        's',
        [['fds_a', 'fds_x'], ['fds_d', 'fds_b', 'fds_c', 'fds_e'], ['fds_z']],
        'fds_b',
        true,
      ),
    ).toEqual(full);
    // Only once.
    expect(keptTodoOrder('s', [['fds_a'], ['fds_b', 'fds_f'], ['fds_z']], 'fds_b', true)).toEqual(full);
  });

  it('takes a document as gone only when every section is read in full, or this page finished it', () => {
    forgetTodoOrder();
    const order = ['fds_a', 'fds_b', 'fds_c'];
    keepTodoOrder('s', [order]);
    expect(keptTodoOrder('s', [['fds_a', 'fds_b', 'fds_c']], 'fds_b', true)).toEqual(order);
    // C is missing from a section's first 200 that has more: it may only have moved past them.
    expect(todoOpen('s', order, [['fds_a', 'fds_b']], false)).toEqual(order);
    // Read in full, C is missing: it left To do.
    expect(todoOpen('s', order, [['fds_a', 'fds_b']], true)).toEqual(['fds_a', 'fds_b']);
    finishTodoDocument('s', 'fds_c');
    expect(todoOpen('s', order, [['fds_a', 'fds_b']], false)).toEqual(['fds_a', 'fds_b']);
    // Before the page has read To do, only what it finished is out.
    expect(todoOpen('s', order, null, false)).toEqual(['fds_a', 'fds_b']);
    // A finished document a read from before its save still lists is gone, until each section is read again.
    noteTodoAnswers('s', [1, 1, 1]);
    finishTodoDocument('s', 'fds_a');
    expect(todoOpen('s', order, [['fds_a', 'fds_b']], true)).toEqual(['fds_b']);
    noteTodoAnswers('s', [2, 1, 2]);
    expect(todoOpen('s', order, [['fds_a', 'fds_b']], true)).toEqual(['fds_b']);
    noteTodoAnswers('s', [2, 2, 2]);
    expect(todoOpen('s', order, [['fds_a', 'fds_b']], true)).toEqual(['fds_a', 'fds_b']);
  });

  it('moves on after the decisions that take a document out of To do', () => {
    expect(
      ['private', 'not_invoice', 'duplicate', 'ready', 'not_duplicate', 'reopen'].filter(actLeavesTodo),
    ).toEqual(['private', 'not_invoice', 'duplicate']);
    // Choosing a business leaves To do only when To do showed none yet, or another business.
    expect(choosingLeavesTodo(undefined, 'fad_a')).toBe(false);
    expect(choosingLeavesTodo('fad_a', 'fad_a')).toBe(false);
    expect(choosingLeavesTodo('fad_b', 'fad_a')).toBe(true);
    expect(choosingLeavesTodo('staging', 'fad_a')).toBe(true);
  });

  it('leaves Enter to fields, buttons and rows that take it', () => {
    const host = document.createElement('div');
    host.innerHTML =
      '<input id="i"><button id="b">B</button><table><tr id="r" tabindex="0"><td>x</td></tr></table><p id="p">p</p>';
    document.body.append(host);
    const at = (id: string) => document.getElementById(id);
    expect(enterIsThePages(at('i'))).toBe(false);
    expect(enterIsThePages(at('b'))).toBe(false);
    expect(enterIsThePages(at('r'))).toBe(false);
    expect(enterIsThePages(at('p'))).toBe(true);
    expect(enterIsThePages(document.body)).toBe(true);
    host.remove();
  });
});

describe('the VAT return', () => {
  const box = (rubric: string, base: number | null, vat: number | null, lineCount = 0): VatLine =>
    ({
      rubric,
      base,
      vat,
      lineCount,
      coverage: 'computed',
      zero: !base && !vat,
      strong: rubric === '5g',
    }) as VatLine;
  const lines = [
    box('1a', 12600, 2646, 3),
    box('1b', 0, 0),
    box('1c', 400, 36, 1),
    box('1e', 0, null),
    box('2a', 0, 0, 1),
    box('5a', null, 2682),
    box('5b', null, 0),
    box('5g', null, 2682),
  ];

  it('answers first: what to pay, the VAT on sales over what was sold, and what to claim back', () => {
    expect(vatHero(lines)).toEqual({ toPay: 2682, sales: 2682, sold: 13000, input: 0 });
  });

  it('folds the empty boxes away, keeping 5g and those with lines', () => {
    const { shown, empty } = shownBoxes(lines);
    expect(shown.map((l) => l.rubric)).toEqual(['1a', '1c', '2a', '5a', '5g']);
    expect(empty).toBe(3);
  });

  it('offers No VAT on it only on a cost or an asset whose VAT is missing or to review', () => {
    expect(canSayNoVat('no_code', 'expense')).toBe(true);
    expect(canSayNoVat('review_code', 'asset')).toBe(true);
    expect(canSayNoVat('no_code', 'revenue')).toBe(false);
    expect(canSayNoVat('vat_mismatch', 'expense')).toBe(false);
    expect(canSayNoVat('no_code', undefined)).toBe(false);
  });
});
