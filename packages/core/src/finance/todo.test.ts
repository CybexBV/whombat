import { describe, expect, it } from 'vitest';
import {
  paysInvoice,
  placeTodo,
  relatedInvoice,
  relatedPayment,
  type TodoBankLineFacts,
  type TodoDossierFacts,
  type TodoDraftFacts,
  type TodoFacts,
  type TodoInvoiceFacts,
  type TodoPaymentFacts,
  type TodoQuestionFacts,
  todoCounts,
  todoPage,
} from './todo.js';

const A = 'fad_a';
const question = (id: string, over: Partial<TodoQuestionFacts> = {}): TodoQuestionFacts => ({
  id,
  reason: 'check_fields',
  administrationId: A,
  dossierId: null,
  bankLineId: null,
  createdAt: '2027-03-01T10:00:00.000Z',
  ...over,
});
const dossier = (id: string, over: Partial<TodoDossierFacts> = {}): TodoDossierFacts => ({
  id,
  administrationId: A,
  status: 'needs_review',
  issueDate: '2027-02-01',
  createdAt: '2027-02-02T10:00:00.000Z',
  checksOk: true,
  ...over,
});
const draft = (id: string, over: Partial<TodoDraftFacts> = {}): TodoDraftFacts => ({
  id,
  administrationId: A,
  dossierId: null,
  bankLineId: null,
  entryDate: '2027-02-01',
  problems: [],
  ...over,
});
const line = (id: string, over: Partial<TodoBankLineFacts> = {}): TodoBankLineFacts => ({
  id,
  administrationId: A,
  status: 'new',
  proposalId: null,
  bookingDate: '2027-02-05',
  ...over,
});
const facts = (over: Partial<TodoFacts>): TodoFacts => ({
  questions: [],
  dossiers: [],
  drafts: [],
  bankLines: [],
  differences: [],
  ...over,
});
const placed = (f: TodoFacts) => placeTodo(f).items.map((i) => [i.key, i.group, i.kind]);

describe('placeTodo', () => {
  it('puts each question in the group of its answer', () => {
    expect(
      placed(
        facts({
          questions: [
            question('1', { reason: 'choose_administration', administrationId: null }),
            question('2', { reason: 'possible_duplicate' }),
            question('3', { reason: 'amounts_mismatch' }),
            question('4', { reason: 'paid_by_other', bankLineId: 'l1' }),
            question('5', { status: 'answered' }),
          ],
        }),
      ),
    ).toEqual([
      ['q:1', 'choice', 'question'],
      ['q:2', 'choice', 'question'],
      ['q:3', 'look', 'question'],
      ['q:4', 'look', 'question'],
    ]);
  });

  it('asks a choice of a dossier whose fields all pass, a look otherwise, and counts what is still read', () => {
    const out = placeTodo(
      facts({
        dossiers: [
          dossier('ok'),
          dossier('failing', { checksOk: false }),
          dossier('broken', { status: 'error', problem: true }),
          dossier('reading', { status: 'new' }),
          dossier('unreadable', { status: 'new', problem: true }),
          dossier('booked', { status: 'booked' }),
          dossier('aside', { status: 'not_invoice', setAside: true }),
          dossier('copy', { status: 'duplicate' }),
        ],
      }),
    );
    expect(out.items.map((i) => [i.key, i.group])).toEqual([
      ['d:ok', 'choice'],
      ['d:broken', 'look'],
      ['d:failing', 'look'],
      ['d:unreadable', 'look'],
    ]);
    expect(out.reading).toBe(1);
  });

  it('shows one item per subject: a question hides its dossier and draft, a draft stands for its dossier and line', () => {
    expect(
      placed(
        facts({
          questions: [
            question('q1', { dossierId: 'd1' }),
            question('q2', { reason: 'paid_by_other', bankLineId: 'l2' }),
          ],
          dossiers: [dossier('d1', { status: 'proposed' }), dossier('d3', { status: 'proposed' })],
          drafts: [
            draft('p1', { dossierId: 'd1' }),
            draft('p2', { bankLineId: 'l2' }),
            draft('p3', { dossierId: 'd3' }),
            draft('p4', { bankLineId: 'l4' }),
          ],
          bankLines: [
            line('l2'),
            line('l4', { status: 'proposed', proposalId: 'p4' }),
            line('l5', { status: 'booked' }),
            line('l6', { status: 'ignored' }),
          ],
        }),
      ),
    ).toEqual([
      ['p:p3', 'ready', 'draft'],
      ['p:p4', 'ready', 'draft'],
      ['q:q1', 'look', 'question'],
      ['q:q2', 'look', 'question'],
    ]);
  });

  it('books in one press only a draft without problems whose document passes its checks', () => {
    expect(
      placed(
        facts({
          dossiers: [dossier('d1', { status: 'proposed', checksOk: false })],
          drafts: [
            draft('ok'),
            draft('problems', { problems: ['vat_review'] }),
            draft('fields', { dossierId: 'd1' }),
            draft('gone', { status: 'rejected' }),
          ],
        }),
      ),
    ).toEqual([
      ['p:ok', 'ready', 'draft'],
      ['p:fields', 'look', 'draft'],
      ['p:problems', 'look', 'draft'],
    ]);
  });

  it('places drafts with live look reasons or refusals, and blocked bank lines, in look', () => {
    expect(
      placed(
        facts({
          drafts: [
            draft('clean'),
            draft('refused', { refuses: true, lookReasons: [{ code: 'item_not_in_books' }] }),
            draft('note', { refuses: false, lookReasons: [{ code: 'another_draft_first' }] }),
          ],
          bankLines: [
            line('open'),
            line('before_id'),
            line('closed_note', { notes: [{ code: 'closed_period' }] }),
            line('settled_note', { notes: [{ code: 'settled_reference' }] }),
            line('batch_note', { notes: [{ code: 'batch_line' }] }),
          ],
          blockedBankLineIds: new Set(['before_id']),
        }),
      ),
    ).toEqual([
      ['p:clean', 'ready', 'draft'],
      ['b:batch_note', 'choice', 'bank_line'],
      ['b:open', 'choice', 'bank_line'],
      ['b:settled_note', 'choice', 'bank_line'],
      ['p:note', 'look', 'draft'],
      ['p:refused', 'look', 'draft'],
      ['b:before_id', 'look', 'bank_line'],
      ['b:closed_note', 'look', 'bank_line'],
    ]);
  });

  it('asks a choice of a bank line without a draft, and a look when its invoice waits first', () => {
    const out = placeTodo(
      facts({
        bankLines: [line('free'), line('paysInvoice')],
        relatedDossierOf: new Map([['paysInvoice', 'd9']]),
      }),
    );
    expect(out.items.map((i) => [i.key, i.group, i.relatedDossierId])).toEqual([
      ['b:free', 'choice', null],
      ['b:paysInvoice', 'look', 'd9'],
    ]);
  });

  it('counts a payment under its invoice while that invoice waits in To do, and lists it once it doesn’t', () => {
    const waiting = facts({
      questions: [question('q1', { reason: 'amounts_mismatch', dossierId: 'dAsked' })],
      dossiers: [
        dossier('dAsked', { checksOk: false }),
        dossier('dChecked'),
        dossier('dDrafted', { status: 'ready' }),
        dossier('dBooked', { status: 'booked' }),
      ],
      drafts: [draft('pInvoice', { dossierId: 'dDrafted' })],
      bankLines: [
        line('toAsked'),
        line('toChecked'),
        line('toChecked2'),
        line('toDrafted'),
        line('toBooked'),
      ],
      relatedDossierOf: new Map([
        ['toAsked', 'dAsked'],
        ['toChecked', 'dChecked'],
        ['toChecked2', 'dChecked'],
        ['toDrafted', 'dDrafted'],
        ['toBooked', 'dBooked'],
      ]),
      paymentsUnderInvoice: true,
    });
    const out = placeTodo(waiting).items;
    expect(out.map((i) => [i.key, i.paymentsHere ?? 0])).toEqual([
      ['p:pInvoice', 1],
      ['d:dChecked', 2],
      ['q:q1', 1],
      // A booked invoice has no item of its own: its payment is listed, pointing to it.
      ['b:toBooked', 0],
    ]);
    expect(out.find((i) => i.key === 'b:toBooked')?.relatedDossierId).toBe('dBooked');
    // Without the option (an older app) every payment keeps its own row.
    const older = placeTodo({ ...waiting, paymentsUnderInvoice: false }).items;
    expect(older.filter((i) => i.kind === 'bank_line')).toHaveLength(5);
    expect(older.every((i) => i.paymentsHere === undefined)).toBe(true);
  });

  it('keeps a payment in its own row when a filter leaves its invoice out', () => {
    const f = facts({
      dossiers: [dossier('dSeptember', { issueDate: '2026-09-20' })],
      bankLines: [line('october', { bookingDate: '2026-10-05' })],
      relatedDossierOf: new Map([['october', 'dSeptember']]),
      paymentsUnderInvoice: true,
    });
    const inQ4 = (i: { date: string | null }) => (i.date ?? '') >= '2026-10-01';
    const q4 = placeTodo({ ...f, shows: inQ4 }).items;
    expect(q4.map((i) => [i.key, i.paymentsHere ?? 0])).toEqual([
      ['d:dSeptember', 0],
      ['b:october', 0],
    ]);
    // Beside a filter that shows the invoice, the payment waits under it as without one.
    const q3 = placeTodo({ ...f, shows: (i) => !inQ4(i) }).items;
    expect(q3.map((i) => [i.key, i.paymentsHere ?? 0])).toEqual([['d:dSeptember', 1]]);
    expect(placeTodo(f).items.map((i) => i.key)).toEqual(['d:dSeptember']);
  });

  it('keeps the payment a booked invoice points to under that item’s row', () => {
    const f = facts({
      bankLines: [
        line('paid', { bookingDate: '2026-11-04' }),
        line('drafted', { status: 'proposed', proposalId: 'pFee' }),
        line('other'),
      ],
      drafts: [draft('pFee', { bankLineId: 'drafted', entryDate: '2026-11-05' })],
      itemAsks: [
        {
          key: 'i:dBooked',
          administrationId: A,
          dossierId: 'dBooked',
          date: '2026-11-03',
          paymentLineId: 'paid',
        },
        // A line shown as its draft keeps that row: the item only points to it.
        {
          key: 'i:dOther',
          administrationId: A,
          dossierId: 'dOther',
          date: '2026-11-01',
          paymentLineId: 'drafted',
        },
      ],
      paymentsUnderInvoice: true,
    });
    const out = placeTodo(f).items;
    expect(out.map((i) => [i.key, i.group, i.kind, i.paymentsHere ?? 0])).toEqual([
      ['p:pFee', 'ready', 'draft', 0],
      ['i:dOther', 'choice', 'item', 0],
      ['i:dBooked', 'choice', 'item', 1],
      ['b:other', 'choice', 'bank_line', 0],
    ]);
    // An older app, the bank lines' own list, and a filter that leaves the item out keep the payment's row.
    expect(placeTodo({ ...f, paymentsUnderInvoice: false }).items.map((i) => i.key)).toContain('b:paid');
    expect(placeTodo({ ...f, shows: (i) => i.kind !== 'item' }).items.map((i) => i.key)).toContain('b:paid');
  });

  it('lets an invoice it names claim a payment before an item that only points to it', () => {
    const out = placeTodo(
      facts({
        dossiers: [dossier('dNamed')],
        bankLines: [line('paid')],
        relatedDossierOf: new Map([['paid', 'dNamed']]),
        itemAsks: [
          { key: 'i:dBooked', administrationId: A, dossierId: 'dBooked', date: null, paymentLineId: 'paid' },
        ],
        paymentsUnderInvoice: true,
      }),
    ).items;
    expect(out.map((i) => [i.key, i.paymentsHere ?? 0])).toEqual([
      ['d:dNamed', 1],
      ['i:dBooked', 0],
    ]);
  });

  it('keeps the payments of invoices a supplier’s card stands for under that card', () => {
    const f = facts({
      bankLines: [
        line('l1', { bookingDate: '2026-10-05' }),
        line('l2', { bookingDate: '2026-07-03' }),
        line('l3', { bookingDate: '2026-10-08' }),
      ],
      relatedDossierOf: new Map([
        ['l1', 'dCovered'],
        ['l2', 'dSpring'],
        ['l3', 'dElsewhere'],
      ]),
      cardDossiers: [
        { dossierId: 'dCovered', administrationId: A, date: '2026-10-01', card: `${A}|fcp_print` },
        { dossierId: 'dSpring', administrationId: A, date: '2026-04-01', card: `${A}|fcp_print` },
      ],
      paymentsUnderInvoice: true,
    });
    const all = placeTodo(f);
    // The invoice with no row and no card waits in look beside its payment, as before.
    expect(all.items.map((i) => [i.key, i.group])).toEqual([['b:l3', 'look']]);
    expect([...all.underCards]).toEqual([[`${A}|fcp_print`, 2]]);
    // Beside the filter to Q4, only the payment of the card's Q4 invoice waits under it.
    const q4 = placeTodo({ ...f, shows: (i) => (i.date ?? '') >= '2026-10-01' });
    expect(q4.items.map((i) => i.key)).toEqual(['b:l2', 'b:l3']);
    expect([...q4.underCards]).toEqual([[`${A}|fcp_print`, 1]]);
    // An older app keeps every row.
    const older = placeTodo({ ...f, paymentsUnderInvoice: false });
    expect(older.items).toHaveLength(3);
    expect(older.underCards.size).toBe(0);
  });

  it('shows a ready dossier without a draft and a difference as a look', () => {
    expect(
      placed(
        facts({
          dossiers: [dossier('d1', { status: 'ready' })],
          differences: [{ id: 'f1', administrationId: A, period: '2026-Q4' }],
        }),
      ),
    ).toEqual([
      ['f:f1', 'look', 'difference'],
      ['d:d1', 'look', 'dossier'],
    ]);
  });

  it('orders by group, then the oldest day, then the key, and dates a question by its invoice', () => {
    const out = placeTodo(
      facts({
        questions: [
          question('late', { dossierId: 'dq' }),
          question('early', { createdAt: '2026-01-05T00:00:00Z' }),
        ],
        dossiers: [dossier('dq', { issueDate: '2027-05-01', checksOk: false })],
        drafts: [draft('b', { entryDate: '2027-01-02' }), draft('a', { entryDate: '2027-01-02' })],
        bankLines: [line('l', { bookingDate: '2026-12-30' })],
      }),
    );
    expect(out.items.map((i) => [i.key, i.date])).toEqual([
      ['p:a', '2027-01-02'],
      ['p:b', '2027-01-02'],
      ['b:l', '2026-12-30'],
      ['q:early', '2026-01-05'],
      ['q:late', '2027-05-01'],
    ]);
    expect(todoCounts(out.items, out.reading)).toEqual({ ready: 2, choice: 1, look: 2, reading: 0 });
  });

  it('dates a question about a payment by the payment’s day, not by the invoice it names', () => {
    const out = placeTodo(
      facts({
        questions: [
          question('here', { reason: 'paid_by_other', dossierId: 'march', bankLineId: 'l1' }),
          // Another business's line, outside the list: the box gives its day with the question.
          question('there', {
            reason: 'paid_by_other',
            dossierId: 'march2',
            bankLineId: 'other',
            bankLineDate: '2027-04-08',
          }),
        ],
        dossiers: [
          dossier('march', { status: 'booked', issueDate: '2027-03-10' }),
          dossier('march2', { status: 'booked', issueDate: '2027-03-11' }),
        ],
        bankLines: [line('l1', { bookingDate: '2027-04-02' })],
      }),
    );
    expect(out.items.map((i) => [i.key, i.date])).toEqual([
      ['q:here', '2027-04-02'],
      ['q:there', '2027-04-08'],
    ]);
  });
});

describe('todoPage', () => {
  it('pages the list without skipping or repeating an item', () => {
    const { items } = placeTodo(
      facts({ bankLines: Array.from({ length: 5 }, (_, i) => line(`l${i}`, { bookingDate: '2027-01-01' })) }),
    );
    const first = todoPage(items, undefined, 2);
    const second = todoPage(items, first.nextCursor, 2);
    const third = todoPage(items, second.nextCursor, 2);
    expect([...first.items, ...second.items, ...third.items].map((i) => i.key)).toEqual(
      items.map((i) => i.key),
    );
    expect(third.nextCursor).toBeNull();
  });
});

describe('the other half of a payment', () => {
  const invoice = (id: string, over: Partial<TodoInvoiceFacts> = {}): TodoInvoiceFacts => ({
    id,
    administrationId: A,
    kind: 'purchase_invoice',
    status: 'needs_review',
    totalGross: 12_100,
    currency: 'EUR',
    invoiceNumber: '2027-0412',
    counterpartyName: 'Acme Supplies B.V.',
    ...over,
  });
  const payment = (over: Partial<TodoPaymentFacts> = {}): TodoPaymentFacts => ({
    id: 'l1',
    administrationId: A,
    amount: -12_100,
    currency: 'EUR',
    counterpartyName: null,
    counterpartyIban: null,
    description: 'Factuur 2027-0412',
    endToEndId: null,
    ...over,
  });

  it('pairs exactly the total moving the right way with the invoice number or the party', () => {
    expect(paysInvoice(payment(), invoice('d1'))).toBe(true);
    expect(paysInvoice(payment({ description: 'x', counterpartyName: 'ACME Supplies' }), invoice('d1'))).toBe(
      true,
    );
    expect(paysInvoice(payment({ amount: -12_000 }), invoice('d1'))).toBe(false);
    expect(paysInvoice(payment({ amount: 12_100 }), invoice('d1'))).toBe(false);
    expect(paysInvoice(payment({ description: 'Huur' }), invoice('d1'))).toBe(false);
    expect(paysInvoice(payment({ administrationId: 'fad_b' }), invoice('d1'))).toBe(false);
    expect(paysInvoice(payment(), invoice('d1', { status: 'booked' }))).toBe(false);
    expect(paysInvoice(payment(), invoice('d1', { setAside: true }))).toBe(false);
    expect(paysInvoice(payment({ amount: 12_100 }), invoice('d1', { kind: 'purchase_credit_note' }))).toBe(
      true,
    );
    expect(paysInvoice(payment({ amount: 12_100 }), invoice('d1', { kind: 'sales_invoice' }))).toBe(true);
  });

  it('names the other half only when exactly one fits', () => {
    expect(relatedInvoice(payment(), [invoice('d1'), invoice('d2', { invoiceNumber: '2027-0500' })])).toBe(
      'd1',
    );
    expect(relatedInvoice(payment(), [invoice('d1'), invoice('d2')])).toBeNull();
    expect(relatedPayment(invoice('d1'), [payment(), payment({ id: 'l2', amount: -1 })])).toBe('l1');
    expect(relatedPayment(invoice('d1'), [payment(), payment({ id: 'l2' })])).toBeNull();
  });

  it('lets the number decide between a supplier’s same-amount bills', () => {
    const named = { counterpartyName: 'Acme Supplies B.V.' };
    const monthly = [invoice('d1'), invoice('d2', { invoiceNumber: '2027-0500' })];
    // Both bills fit by name and amount; the payment's number names the first.
    expect(relatedInvoice(payment(named), monthly)).toBe('d1');
    expect(relatedInvoice(payment({ ...named, description: 'Factuur 2027-0500' }), monthly)).toBe('d2');
    // Without a number nothing says which bill it pays.
    expect(relatedInvoice(payment({ ...named, description: 'Abonnement' }), monthly)).toBeNull();
    // The other way round: of two payments by name, the one with the bill's number.
    const other = payment({ ...named, id: 'l2', description: 'Abonnement' });
    expect(relatedPayment(invoice('d1'), [payment(named), other])).toBe('l1');
    expect(
      relatedPayment(invoice('d1'), [other, payment({ ...named, id: 'l3', description: 'Huur' })]),
    ).toBeNull();
  });

  it('never relates a bank line naming another of the business’s own bank accounts', () => {
    const checking = 'NL01BANK0000000001';
    const savings = 'NL02BANK0000000002';
    const ownMap = new Map([
      ['fba_checking', checking],
      ['fba_savings', savings],
    ]);
    const transfer = payment({
      bankAccountId: 'fba_checking',
      counterpartyIban: savings,
      description: 'Factuur 2027-0412',
    });
    expect(paysInvoice(transfer, invoice('d1'), ownMap)).toBe(false);
    expect(relatedInvoice(transfer, [invoice('d1')], ownMap)).toBeNull();
    expect(relatedPayment(invoice('d1'), [transfer], ownMap)).toBeNull();
    // Set form also excludes own IBANs (whitespace-insensitive).
    expect(paysInvoice(transfer, invoice('d1'), new Set(['NL02 BANK 0000 0000 02']))).toBe(false);
    // A line to a third-party IBAN still relates normally.
    const supplier = payment({
      bankAccountId: 'fba_checking',
      counterpartyIban: 'NL91ABNA0417164300',
    });
    expect(relatedInvoice(supplier, [invoice('d1')], ownMap)).toBe('d1');
    expect(relatedPayment(invoice('d1'), [transfer, supplier], ownMap)).toBe('l1');
  });
});
