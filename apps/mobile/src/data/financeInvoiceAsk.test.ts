/**
 * *Add the invoice* on the phone (Whombat docs/decisions/finance.md, “Finance on the phone”): what could be the payment's
 * invoice comes first, the owner choosing when two could be; a new one from the camera, the photos or the files; and
 * the card after it, which pays it only on the owner's press. Facts (which answer, which body, which words' key).
 */
import type { BankPayItemChoice } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { mobileTranslator } from '../i18n/translate';
import { invoiceAddedCard, invoiceAskCard, invoiceAskOf } from './financeInvoiceAsk';

const { t } = mobileTranslator('en');

const ask = invoiceAskOf(
  {
    id: 'fbn_host',
    administrationId: 'fad_trade',
    bookingDate: '2026-11-14',
    amount: -4_840,
    currency: 'EUR',
    counterpartyName: 'Example Hosting B.V.',
    description: 'Hosting maandelijks',
  },
  'Example Hosting B.V.',
);

const choice = (over: Partial<BankPayItemChoice>): BankPayItemChoice => ({
  itemRef: 'item:1',
  side: 'payable',
  counterpartyId: null,
  counterpartyName: 'Example Hosting B.V.',
  invoiceNumber: null,
  dossierId: null,
  documentKind: 'purchase_invoice',
  documentDate: '2026-11-02',
  entryDate: '2026-11-02',
  dueDate: null,
  journalOpen: -4_840,
  open: -4_840,
  applied: 4_840,
  overpayment: 0,
  documentCount: 1,
  takenByDraft: null,
  lookReasons: [],
  readyNotes: [],
  ...over,
});

const draft = { id: 'fpr_1', version: 2 };
const ids = (answers: { id: string }[]) => answers.map((a) => a.id);

describe('Add the invoice from a payment', () => {
  it('offers the camera, the photos and the files when nothing in Finance could be it', () => {
    const card = invoiceAskCard(ask, { items: [], currentDraft: null }, 'en');
    expect(card.kind).toBe('invoice');
    expect(card.question).toBe(t('finance.inv.askNew'));
    expect(ids(card.answers)).toEqual(['invoice:camera', 'invoice:photos', 'invoice:files', 'invoice:later']);
    expect(card.answers[0]).toMatchObject({
      main: true,
      answer: { kind: 'invoice_file', from: 'camera', ask },
    });
  });

  it('puts the one that could be it first, drawn as the likely answer', () => {
    const card = invoiceAskCard(ask, { items: [choice({ itemRef: 'item:a' })], currentDraft: draft }, 'en');
    expect(card.answers[0]).toMatchObject({
      id: 'doc:item:a',
      main: true,
      answer: { kind: 'pay_item', bankLineId: 'fbn_host', body: { itemRef: 'item:a', replacesDraft: draft } },
    });
    expect(card.answers.filter((a) => a.main)).toHaveLength(1);
  });

  it('asks which of two alike from one supplier and draws neither as the answer', () => {
    const card = invoiceAskCard(
      ask,
      {
        items: [
          choice({ itemRef: 'item:a', invoiceNumber: 'EH-1001' }),
          choice({ itemRef: 'item:b', invoiceNumber: 'EH-1002' }),
          choice({ itemRef: 'item:other', counterpartyName: 'Another Company Ltd' }),
        ],
        currentDraft: null,
      },
      'en',
    );
    expect(card.question).toBe(t('finance.inv.askWhich'));
    expect(ids(card.answers).filter((id) => id.startsWith('doc:'))).toEqual(['doc:item:a', 'doc:item:b']);
    expect(card.answers.some((a) => a.main)).toBe(false);
    expect(card.notes).toContain(t('finance.inv.whichLine'));
  });
});

describe('the card after an invoice was added', () => {
  const read = {
    supplier: 'Example Hosting B.V.',
    invoiceNumber: 'EH-2026-0412',
    paymentReference: null,
    totalGross: 4_840,
    currency: 'EUR',
  };

  it('pays it only on the owner’s press once it can', () => {
    const own = choice({ itemRef: 'item:new', dossierId: 'fds_new' });
    const card = invoiceAddedCard({
      ask,
      step: { step: 'pick', already: false, choice: own },
      photo: false,
      read,
      dossierId: 'fds_new',
      currentDraft: null,
      locale: 'en',
    });
    expect(card.kind).toBe('invoice_added');
    expect(card.answers[0]).toMatchObject({
      id: 'invoice:pays',
      main: true,
      answer: { kind: 'pay_item', body: { itemRef: 'item:new', dossierId: 'fds_new' } },
    });
    expect(card.facts[0]).toContain('EH-2026-0412');
  });

  it('says it waits for approval, what doesn’t fit, and that nothing was added twice', () => {
    const card = invoiceAddedCard({
      ask,
      step: { step: 'approve', already: true },
      photo: false,
      read: { ...read, supplier: 'Another Company Ltd', totalGross: 9_900 },
      dossierId: 'fds_old',
      currentDraft: null,
      locale: 'en',
    });
    expect(card.question).toBe(t('finance.inv.step.approve'));
    expect(card.facts).toHaveLength(3);
    expect(card.notes).toContain(t('finance.inv.already'));
    expect(ids(card.answers)).toEqual(['invoice:done', 'web', 'invoice:another']);
    expect(card.answers[1]?.answer).toEqual({
      kind: 'web',
      path: '/finance/documents/fds_old?admin=fad_trade&payment=fbn_host&from=todo',
    });
    expect(card.answers.some((a) => a.answer.kind === 'pay_item')).toBe(false);
  });

  it('calls a photo a receipt to type', () => {
    const card = invoiceAddedCard({
      ask,
      step: { step: 'approve', already: false },
      photo: true,
      read: null,
      dossierId: 'fds_bon',
      currentDraft: null,
      locale: 'en',
    });
    expect(card.question).toBe(t('finance.inv.step.receipt'));
    expect(card.answers.find((a) => a.id === 'invoice:another')?.answer).toEqual({
      kind: 'add_invoice',
      ask,
    });
  });
});
