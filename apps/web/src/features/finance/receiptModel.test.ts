/**
 * Receipts on the web: what the form sends and what it says about the VAT, the own-money row's buttons and line, and
 * which payments Book all books right after their receipt. Facts (kinds, keys, ids, cents), not sentences.
 */
import type { FinanceItemAsk, FinanceProposal, FinanceTodoItem } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  bookAllFollowers,
  itemAnswerActions,
  itemAnswerBody,
  itemAnswerLabel,
  itemAskLine,
  readReceiptForm,
  receiptFormFrom,
  receiptOutcomeKey,
  receiptQuestions,
  waitsOnlyFor,
} from './receiptModel';
import { type TodoContext, todoRow } from './todoModel';

const words = {
  t: (key: string, values?: Record<string, string | number>) =>
    values ? `${key} ${JSON.stringify(values)}` : key,
  dayShort: (d: string) => d,
  money: (c: number) => String(c),
};

const form = (over: Partial<ReturnType<typeof receiptFormFrom>> = {}) => ({
  ...receiptFormFrom({}),
  shop: 'Kantoorhandel Voorbeeld',
  date: '2027-03-05',
  total: '48,40',
  vat: '8,40',
  ...over,
});

const ask = (over: Partial<FinanceItemAsk> = {}): FinanceItemAsk => ({
  itemRef: 'cp_1:bon',
  dossierId: 'fds_bon',
  documentKind: 'receipt',
  counterpartyName: 'Bakkerij Voorbeeld',
  invoiceNumber: null,
  documentDate: '2027-03-21',
  dueDate: null,
  open: 1815,
  currency: 'EUR',
  ownMoney: { role: 'current_account', accountCode: '0700', accountName: 'Rekening-courant directie' },
  ownMoneyBlocked: null,
  cashAccount: null,
  canNotReceipt: true,
  fuelVat: null,
  putOff: false,
  ...over,
});

describe('the receipt form', () => {
  it('starts from the bank line it pays: its amount and day', () => {
    const start = receiptFormFrom({
      bankLine: { amount: -2420, bookingDate: '2027-03-06', counterpartyName: 'Tankstation Voorbeeld' },
    });
    expect(start).toMatchObject({ total: '24.20', date: '2027-03-06', shop: 'Tankstation Voorbeeld' });
    expect(start).toMatchObject({ shopAddress: true, abroad: false, vatKind: 'amounts', rate: '21' });
  });

  it('sends what was typed, with the seconds it took and only the chosen kind’s questions', () => {
    const read = readReceiptForm(form({ bought: 'food_drink', horeca: true, giftFor: 'staff' }), 75.4);
    expect(read).toEqual({
      ok: true,
      receipt: expect.objectContaining({
        total: 4840,
        vat: { kind: 'amounts', parts: [{ rate: '21', vat: 840 }] },
        bought: 'food_drink',
        horeca: true,
        typingSeconds: 75,
      }),
    });
    if (read.ok) expect(read.receipt.giftFor).toBeUndefined();
    const two = readReceiptForm(form({ second: { rate: '9', vat: '0,50' } }), 4000);
    expect(two.ok && two.receipt.vat).toEqual({
      kind: 'amounts',
      parts: [
        { rate: '21', vat: 840 },
        { rate: '9', vat: 50 },
      ],
    });
    expect(two.ok && two.receipt.typingSeconds).toBe(3600);
  });

  it('says what is missing or doesn’t read as money', () => {
    expect(readReceiptForm(form({ shop: ' ' }), 1)).toEqual({ ok: false, problem: 'missing' });
    expect(readReceiptForm(form({ total: 'twelve' }), 1)).toEqual({ ok: false, problem: 'amount' });
    expect(readReceiptForm(form({ vat: 'x' }), 1)).toEqual({ ok: false, problem: 'amount' });
  });

  it('asks a choice’s own questions', () => {
    expect(receiptQuestions({ bought: 'food_drink', horeca: true })).toMatchObject({
      horeca: true,
      deduct: false,
    });
    expect(receiptQuestions({ bought: 'food_drink', horeca: false })).toMatchObject({ deduct: true });
    expect(receiptQuestions({ bought: 'hotel', horeca: false })).toMatchObject({
      hotel: true,
      giftFor: false,
    });
    expect(receiptQuestions({ bought: 'gift', horeca: false })).toMatchObject({
      giftFor: true,
      deduct: true,
    });
  });

  it('says ahead what happens to the VAT, as the box decides it', () => {
    expect(receiptOutcomeKey(form(), 'returns')).toBe('fin.rc.outcome.yes');
    expect(receiptOutcomeKey(form({ bought: 'food_drink', horeca: true }), 'returns')).toBe(
      'fin.rc.outcome.horeca',
    );
    expect(receiptOutcomeKey(form({ abroad: true }), 'returns')).toBe('fin.rc.outcome.abroad');
    expect(receiptOutcomeKey(form(), 'kor')).toBe('fin.rc.outcome.no_returns');
    expect(receiptOutcomeKey(form({ total: '121,00', vat: '21,00' }), 'returns')).toBe(
      'fin.rc.outcome.over_100',
    );
    expect(receiptOutcomeKey(form({ shop: '' }), 'returns')).toBeNull();
  });
});

describe('how an open receipt was paid', () => {
  it('offers own money, the cash box, not a receipt and later; own money twice for fuel', () => {
    expect(itemAnswerActions(ask(), 'fad_hold').map((a) => a.answer)).toEqual([
      'own_money',
      'cash',
      'not_receipt',
      'later',
    ]);
    const fuel = itemAnswerActions(ask({ fuelVat: 1050 }), 'fad_hold');
    expect(fuel.map((a) => [a.answer, a.keepVat ?? false])).toEqual([
      ['own_money', false],
      ['own_money', true],
      ['cash', false],
      ['not_receipt', false],
      ['later', false],
    ]);
    const invoice = itemAnswerActions(
      ask({
        documentKind: 'purchase_invoice',
        canNotReceipt: false,
        ownMoney: null,
        ownMoneyBlocked: 'form_unconfirmed',
      }),
      'fad_hold',
    );
    expect(invoice.map((a) => a.answer)).toEqual(['cash', 'later']);
    expect(itemAnswerLabel(invoice[1] as (typeof invoice)[number])).toBe('fin.item.notPaidYet');
  });

  it('sends the open amount as shown, and says why own money can’t be answered', () => {
    const [own] = itemAnswerActions(ask({ fuelVat: 1050 }), 'fad_hold');
    expect(own && itemAnswerBody(own)).toEqual({
      administrationId: 'fad_hold',
      dossierId: 'fds_bon',
      itemRef: 'cp_1:bon',
      answer: 'own_money',
      open: 1815,
    });
    expect(itemAskLine(ask({ fuelVat: 1050 }), words)).toContain('fin.item.fuelVat');
    expect(itemAskLine(ask({ ownMoney: null, ownMoneyBlocked: 'form_other' }), words)).toContain(
      'fin.item.blocked.form_other',
    );
  });

  it('is a To do row of its own, leading to its document', () => {
    const ctx: TodoContext = { ...words, period: (p) => p, admins: [], assistant: 'Dusty', receiptsOn: true };
    const row = todoRow(
      {
        key: 'i:fds_bon',
        group: 'choice',
        kind: 'item',
        administrationId: 'fad_hold',
        date: '2027-03-21',
        question: null,
        dossier: null,
        bankLine: null,
        proposal: null,
        difference: null,
        checksOk: null,
        suggestedAdministrationId: null,
        duplicateOf: null,
        related: null,
        itemAsk: ask(),
      },
      ctx,
    );
    expect(row).toMatchObject({ chip: 'receipt', target: { dossierId: 'fds_bon' }, amount: { cents: 1815 } });
    expect(row.actions.map((a) => (a.kind === 'item_answer' ? a.answer : a.kind))).toEqual([
      'own_money',
      'cash',
      'not_receipt',
      'later',
      'open',
    ]);
  });
});

describe('Book all and a receipt’s payment', () => {
  const draft = (id: string, reasons: FinanceProposal['lookReasons']): FinanceTodoItem =>
    ({
      key: `p:${id}`,
      group: 'look',
      kind: 'draft',
      proposal: { id, version: 2, problems: [], lookReasons: reasons },
    }) as unknown as FinanceTodoItem;

  it('books a payment right after the receipt it alone waits for', () => {
    const item = { itemRef: 'cp_1:bon', side: 'payable' } as const;
    const followers = bookAllFollowers([
      draft('fpr_pay', [{ code: 'item_not_in_books', ...item, waitsFor: 'fpr_bon' }]),
      draft('fpr_other', [
        { code: 'item_not_in_books', ...item, waitsFor: 'fpr_bon' },
        { code: 'vat_unconfirmed' },
      ]),
      draft('fpr_none', [{ code: 'item_not_in_books', ...item }]),
    ]);
    expect(followers.get('fpr_bon')).toEqual([{ id: 'fpr_pay', version: 2 }]);
    expect(followers.size).toBe(1);
    expect(waitsOnlyFor(null)).toBeNull();
  });
});
