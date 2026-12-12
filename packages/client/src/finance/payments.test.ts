/**
 * What the web and the phone read the same way of a party's waiting payments (Whombat finance.md, “Payment groups and
 * rules”): which groups show, the answer offered first and whether one press gives it, what that press sends for the
 * payments still ticked, whether the owner's rule can go with it, the menu's order, a group's party and months.
 */
import type {
  BankPayItemChoice,
  DossierStatus,
  FinanceBankLine,
  FinancePaymentGroup,
  FinancePaymentHint,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  answerKey,
  answerName,
  cardShopName,
  groupAnswerTarget,
  groupMonths,
  groupName,
  groupOneTap,
  groupSuggestion,
  invoiceAsks,
  invoiceFit,
  invoiceUploadStep,
  likelyInvoices,
  oneTapBody,
  paymentGroupsShown,
  rememberOffered,
  suggestedFirst,
} from './payments';

const LINE: FinanceBankLine = {
  id: 'fbn_1',
  administrationId: 'fad_1',
  bankAccountId: 'fba_1',
  statementId: 'fsm_1',
  bookingDate: '2026-11-14',
  valueDate: '2026-11-14',
  amount: -7_636,
  currency: 'EUR',
  counterpartyName: 'Voorbeeld Telecom B.V.',
  counterpartyIban: 'NL02ABNA0123456789',
  description: 'Abonnement',
  endToEndId: null,
  status: 'new',
  proposalId: null,
};
const CARD =
  'VOORBEELD PRINT        UTRECHT      NLD 04-11-2026 10:42 TERMINALID: Q1W2E3R4 CARD NO: 4000 12** **** 0001 TRANSACTION NO.: I1';
const COST = { answer: 'no_receipt_kind' as const, accountCode: '4400' };

const hint = (over: Partial<FinancePaymentHint> = {}): FinancePaymentHint => ({
  bankLineId: LINE.id,
  last: null,
  rule: null,
  invoice: null,
  ...over,
});

const group = (over: Partial<FinancePaymentGroup> = {}): FinancePaymentGroup => ({
  key: 'fad_1|out|EUR|iban:NL02ABNA0123456789',
  administrationId: 'fad_1',
  name: 'Voorbeeld Telecom B.V.',
  direction: 'out',
  currency: 'EUR',
  waiting: 3,
  total: -22_908,
  from: '2026-01-14',
  to: '2026-11-14',
  line: LINE,
  lines: [
    { id: 'fbn_a', bookingDate: '2026-01-14', amount: -7_636, description: 'Abonnement' },
    { id: 'fbn_b', bookingDate: '2026-06-14', amount: -7_636, description: 'Abonnement' },
    { id: 'fbn_1', bookingDate: '2026-11-14', amount: -7_636, description: 'Abonnement' },
  ],
  hint: hint({ last: { answer: COST, accountName: 'Phone and internet', on: '2026-10-14' } }),
  ...over,
});

describe('which groups show', () => {
  it('only beside everything or one business, on a box that sends them', () => {
    const first = [{}, { paymentGroups: [group()] }];
    expect(paymentGroupsShown(first, {}, true)).toHaveLength(1);
    expect(paymentGroupsShown(first, {}, false)).toEqual([]);
    expect(paymentGroupsShown(first, { reason: 'choose_administration' }, true)).toEqual([]);
    expect(paymentGroupsShown(first, { only: 'bank' }, true)).toEqual([]);
    expect(paymentGroupsShown(first, { needs: 'vat' }, true)).toEqual([]);
  });
});

describe('an answer by its name', () => {
  it('names a cost by its category and the rest by their own key', () => {
    const word = (key: string) => `w:${key}`;
    expect(answerName(COST, 'Phone and internet', word)).toBe('Phone and internet');
    expect(answerName(COST, null, word)).toBe('w:no_receipt_kind');
    expect(answerName({ answer: 'own_transfer' }, 'ignored', word)).toBe('w:own_transfer');
    expect(answerKey({ answer: 'payroll', part: 'net_salary' })).toBe('payroll.net_salary');
  });
});

describe('a party', () => {
  it('is a card payment’s shop and place, else the name the box gave', () => {
    expect(cardShopName({ counterpartyName: null, description: CARD })).toBe('Voorbeeld Print, Utrecht');
    expect(cardShopName({ counterpartyName: 'Voorbeeld Print B.V.', description: CARD })).toBeNull();
    const card = group({
      name: 'VOORBEELD PRINT UTRECHT',
      line: { ...LINE, counterpartyName: null, description: CARD },
    });
    expect(groupName(card)).toBe('Voorbeeld Print, Utrecht');
    expect(groupName(group())).toBe('Voorbeeld Telecom B.V.');
    expect(groupName(group({ name: null }))).toBeNull();
  });

  it('spans its months, across a year too', () => {
    const w = { monthShort: (m: string) => `m${m.slice(5, 7)}` };
    expect(groupMonths('2026-01-14', '2026-11-14', w)).toBe('m01–m11');
    expect(groupMonths('2026-11-02', '2026-11-30', w)).toBe('m11');
    expect(groupMonths('2025-11-02', '2026-02-01', w)).toBe('m11 2025–m02 2026');
  });

  it('waits two weeks for its invoice, then asks', () => {
    const invoice = { name: 'Voorbeeld Hosting B.V.', asksOn: '2026-12-01' };
    expect(invoiceAsks(invoice, '2026-11-30')).toBe(false);
    expect(invoiceAsks(invoice, '2026-12-01')).toBe(true);
  });
});

describe('the answer offered first', () => {
  it('is the rule’s before the last answer', () => {
    const last = { answer: COST, accountName: 'Phone', on: '2026-10-14' };
    const rule = {
      id: 'frl_1',
      answer: { answer: 'for_accountant' as const },
      accountName: null,
      waits: 'amount' as const,
    };
    expect(groupSuggestion(hint({ last, rule }))).toMatchObject({
      answer: { answer: 'for_accountant' },
      from: 'rule',
    });
    expect(groupSuggestion(hint({ last }))).toMatchObject({
      answer: COST,
      accountName: 'Phone',
      from: 'last',
    });
    expect(groupSuggestion(hint())).toBeNull();
  });

  it('goes in one press only when it needs nothing more', () => {
    expect(oneTapBody({ answer: 'receipt_lost', accountCode: '4400' })).toEqual({
      answer: 'receipt_lost',
      accountCode: '4400',
      expectedDraft: null,
    });
    expect(oneTapBody({ answer: 'for_accountant' })).toEqual({
      answer: 'for_accountant',
      expectedDraft: null,
    });
    expect(oneTapBody({ answer: 'vat' })).toBeNull();
    expect(oneTapBody({ answer: 'current_account' })).toBeNull();
  });

  it('comes first in the menu, the rest in the box’s order', () => {
    const choices = [{ answer: 'vat' }, { answer: 'for_accountant' }, { answer: 'no_receipt_kind' }];
    expect(suggestedFirst(choices, { answer: 'no_receipt_kind' }).map((c) => c.answer)).toEqual([
      'no_receipt_kind',
      'vat',
      'for_accountant',
    ]);
    expect(suggestedFirst(choices, null)).toEqual(choices);
  });
});

describe('a group’s answer', () => {
  it('goes to the newest payment still ticked, with the others ticked', () => {
    expect(groupAnswerTarget(group())).toMatchObject({
      line: { id: 'fbn_1' },
      bankLineIds: ['fbn_a', 'fbn_b', 'fbn_1'],
    });
    const left = groupAnswerTarget(group(), new Set(['fbn_1']));
    expect(left?.line).toMatchObject({ id: 'fbn_b', bookingDate: '2026-06-14' });
    expect(left?.bankLineIds).toEqual(['fbn_a', 'fbn_b']);
    expect(groupAnswerTarget(group(), new Set(['fbn_a', 'fbn_b', 'fbn_1']))).toBeNull();
  });

  it('sends the party’s answer for every payment in one press, and the rule only when ticked', () => {
    const tap = groupOneTap(group());
    expect(tap?.bankLineId).toBe('fbn_1');
    expect(tap?.body).toEqual({
      body: { answer: 'no_receipt_kind', accountCode: '4400', expectedDraft: null },
      bankLineIds: ['fbn_a', 'fbn_b', 'fbn_1'],
    });
    expect(tap?.remember).toBe(true);
    expect(groupOneTap(group(), new Set(), true)?.body.remember).toBe(true);
    expect(groupOneTap(group(), new Set(['fbn_1']))?.bankLineId).toBe('fbn_b');
  });

  it('has no one press without an answer that needs nothing more, or with nothing ticked', () => {
    expect(groupOneTap(group({ hint: hint() }))).toBeNull();
    const vat = hint({ last: { answer: { answer: 'vat' }, accountName: null, on: '2026-10-14' } });
    expect(groupOneTap(group({ hint: vat }))).toBeNull();
    expect(groupOneTap(group(), new Set(['fbn_a', 'fbn_b', 'fbn_1']))).toBeNull();
  });

  it('never keeps Decide later as a rule', () => {
    const later = hint({ last: { answer: { answer: 'decide_later' }, accountName: null, on: '2026-10-14' } });
    const tap = groupOneTap(group({ hint: later }), new Set(), true);
    expect(tap?.remember).toBe(false);
    expect(tap?.body.remember).toBeUndefined();
    expect(rememberOffered({ answer: 'decide_later' })).toBe(false);
    expect(rememberOffered({ answer: 'for_accountant' })).toBe(true);
  });
});

const PAYMENT = {
  amount: -12_100,
  currency: 'EUR',
  counterpartyName: 'Voorbeeld Hosting B.V.',
  description: 'Factuur 2026-0412 klant 88',
  expectedName: null,
};

const choice = (over: Partial<BankPayItemChoice> = {}): BankPayItemChoice => ({
  itemRef: 'item:1',
  side: 'payable',
  counterpartyId: 'fcp_1',
  counterpartyName: 'Voorbeeld Hosting',
  invoiceNumber: '2026-0399',
  dossierId: 'fds_1',
  documentKind: 'purchase_invoice',
  documentDate: '2026-11-02',
  entryDate: '2026-11-02',
  dueDate: null,
  journalOpen: -12_100,
  open: -12_100,
  applied: 12_100,
  overpayment: 0,
  documentCount: 1,
  takenByDraft: null,
  lookReasons: [],
  readyNotes: [],
  ...over,
});

describe('a document against the payment it may be the invoice of', () => {
  it('checks the supplier, the reference and the amount', () => {
    expect(
      invoiceFit(
        { counterpartyName: 'Voorbeeld Hosting', invoiceNumber: '2026-0412', amount: 12_100 },
        PAYMENT,
      ),
    ).toEqual({ supplier: 'same', reference: 'same', amount: 'same' });
    expect(
      invoiceFit({ counterpartyName: 'Ander Bedrijf', invoiceNumber: 'X9', amount: 9_900 }, PAYMENT),
    ).toEqual({ supplier: 'differs', reference: 'unknown', amount: 'differs' });
  });

  it('reads the supplier Whombat expects as well as the bank’s name', () => {
    const card = { ...PAYMENT, counterpartyName: null, expectedName: 'Voorbeeld Hosting' };
    expect(
      invoiceFit({ counterpartyName: 'Voorbeeld Hosting B.V.', invoiceNumber: null, amount: null }, card),
    ).toEqual({
      supplier: 'same',
      reference: 'unknown',
      amount: 'unknown',
    });
  });

  it('never counts another currency’s amount', () => {
    expect(
      invoiceFit({ counterpartyName: null, invoiceNumber: null, amount: 12_100, currency: 'USD' }, PAYMENT)
        .amount,
    ).toBe('unknown');
  });
});

describe('the documents already in Finance that could be it', () => {
  it('puts the one whose reference the payment carries first', () => {
    const plain = choice({ itemRef: 'item:plain', invoiceNumber: '2026-0399' });
    const named = choice({ itemRef: 'item:named', invoiceNumber: '2026-0412' });
    const out = likelyInvoices([plain, named], PAYMENT);
    expect(out.likely.map((c) => c.itemRef)).toEqual(['item:named', 'item:plain']);
    expect(out.ask).toBe(true);
  });

  it('asks which of two of the same amount from one supplier, and never picks one', () => {
    const a = choice({ itemRef: 'item:a', invoiceNumber: 'A-1001' });
    const b = choice({ itemRef: 'item:b', invoiceNumber: 'A-1002' });
    const out = likelyInvoices([a, b], { ...PAYMENT, description: 'Hosting' });
    expect(out.likely.map((c) => c.itemRef)).toEqual(['item:a', 'item:b']);
    expect(out.ask).toBe(true);
  });

  it('leaves out another supplier’s of the same amount, another amount and one another draft takes', () => {
    const other = choice({ itemRef: 'item:other', counterpartyName: 'Ander Bedrijf', invoiceNumber: null });
    const more = choice({ itemRef: 'item:more', open: -20_000, invoiceNumber: null });
    const taken = choice({
      itemRef: 'item:taken',
      takenByDraft: { proposalId: 'fpr_1', entryDate: '2026-11-03' },
    });
    const fits = choice({ itemRef: 'item:fits', invoiceNumber: null });
    const out = likelyInvoices([other, more, taken, fits], { ...PAYMENT, description: null });
    expect(out.likely.map((c) => c.itemRef)).toEqual(['item:fits']);
    expect(out.ask).toBe(false);
  });
});

describe('an invoice added for a payment', () => {
  const dossier = (status: DossierStatus, over: { duplicateOf?: string | null } = {}) => ({
    id: 'fds_new',
    status,
    duplicateOf: null,
    ...over,
  });

  it('goes up, is read, then waits for the owner’s approval', () => {
    expect(invoiceUploadStep({ sent: null, dossier: null, choices: null }).step).toBe('sending');
    expect(invoiceUploadStep({ sent: { duplicate: false }, dossier: null, choices: null }).step).toBe(
      'reading',
    );
    expect(invoiceUploadStep({ sent: { duplicate: false }, dossier: dossier('new'), choices: [] }).step).toBe(
      'reading',
    );
    expect(
      invoiceUploadStep({ sent: { duplicate: false }, dossier: dossier('needs_review'), choices: [] }),
    ).toEqual({ step: 'approve', already: false });
  });

  it('offers its own open item to the payment once booked, for the owner to say', () => {
    const own = choice({ dossierId: 'fds_new' });
    const step = invoiceUploadStep({
      sent: { duplicate: false },
      dossier: dossier('booked'),
      choices: [own],
    });
    expect(step).toEqual({ step: 'pick', already: false, choice: own });
  });

  it('says when Finance had the file or the invoice already, and offers that invoice', () => {
    const original = choice({ dossierId: 'fds_old' });
    const step = invoiceUploadStep({
      sent: { duplicate: false },
      dossier: dossier('duplicate', { duplicateOf: 'fds_old' }),
      choices: [original],
    });
    expect(step).toEqual({ step: 'pick', already: true, choice: original });
    expect(invoiceUploadStep({ sent: { duplicate: true }, dossier: dossier('booked'), choices: [] })).toEqual(
      { step: 'booked', already: true },
    );
  });

  it('says when it isn’t an invoice or couldn’t be read', () => {
    expect(
      invoiceUploadStep({ sent: { duplicate: false }, dossier: dossier('not_invoice'), choices: [] }).step,
    ).toBe('not_invoice');
    expect(
      invoiceUploadStep({ sent: { duplicate: false }, dossier: dossier('error'), choices: [] }).step,
    ).toBe('problem');
  });
});
