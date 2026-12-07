/**
 * Which of To do's questions a card may show, and the documents it is about: a card's by its kind and key, a row's by
 * its own key; *Book all*, a supplier whose choice is made and a row nothing settles now are no question.
 */
import {
  FINANCE_QUESTION_CARD_DOCUMENTS_MAX,
  type FinanceBusinessGroup,
  type FinanceInvoiceGroup,
  type FinancePaymentGroup,
  type FinanceReceiptGroup,
  type FinanceSetupFact,
  type FinanceSupplierCard,
  type FinanceTodoItem,
} from '@whombat/core';
import {
  BOOK_ALL_KEY,
  groupEntryKey,
  invoiceGroupEntryKey,
  paymentGroupEntryKey,
  receiptGroupEntryKey,
  setupEntryKey,
  supplierEntryKey,
} from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { questionIn } from './show-question';

const as = <T>(x: unknown) => x as T;
const ids = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);

const group = as<FinanceBusinessGroup>({
  by: 'addressee',
  key: 'addressee:j de vries',
  name: 'J. de Vries',
  waiting: 2,
  dossiers: [{ id: 'fds_g1' }, { id: 'fds_g2' }],
});
const supplier = as<FinanceSupplierCard>({
  administrationId: 'fad_biz',
  counterpartyId: 'fcp_energy',
  chosen: null,
  dossiers: [
    { id: 'fds_s1', version: 1 },
    { id: 'fds_s2', version: 3 },
  ],
});
const chosen = as<FinanceSupplierCard>({
  administrationId: 'fad_biz',
  counterpartyId: 'fcp_print',
  chosen: { choice: 'office', accountCode: null, accountName: null },
  dossiers: [{ id: 'fds_p1', version: 1 }],
});
const receipts = as<FinanceReceiptGroup>({
  administrationId: 'fad_biz',
  count: 2,
  receipts: [{ dossierId: 'fds_r1' }, { dossierId: 'fds_r2' }],
});
const invoices = as<FinanceInvoiceGroup>({
  administrationId: 'fad_biz',
  counterpartyId: 'fcp_host',
  count: 2,
  invoices: [{ dossierId: 'fds_i1' }, { dossierId: 'fds_i2' }],
});
const payments = as<FinancePaymentGroup>({ key: 'fad_biz|out|EUR|name:shop' });
const setup = as<FinanceSetupFact>({
  administrationId: 'fad_biz',
  key: 'opening_balance',
  kind: 'opening_balance',
});
const row = (over: Partial<FinanceTodoItem>) =>
  as<FinanceTodoItem>({ group: 'choice', kind: 'question', dossier: null, related: null, ...over });

const todo = {
  items: [
    row({ key: 'q:fqu_1', dossier: as({ id: 'fds_q1' }) }),
    row({ key: 'b:fbl_1', kind: 'bank_line', related: { dossier: as({ id: 'fds_paid' }), bankLine: null } }),
    row({ key: 'i:fds_x', kind: 'item', itemAsk: as({ dossierId: 'fds_x' }) }),
    row({ key: 'o:fds_late', kind: 'overdue_invoice', group: 'look', dossier: as({ id: 'fds_late' }) }),
  ],
  supplierCards: [supplier, chosen],
  businessGroups: [group],
  paymentGroups: [payments],
  receiptGroups: [receipts],
  invoiceGroups: [invoices],
  setup: [setup],
};

describe('a question a card may show', () => {
  it('finds each card by its key with the documents it is about', () => {
    expect(questionIn(todo, groupEntryKey(group))).toEqual({ dossierIds: ['fds_g1', 'fds_g2'] });
    expect(questionIn(todo, supplierEntryKey(supplier))).toEqual({ dossierIds: ['fds_s1', 'fds_s2'] });
    expect(questionIn(todo, receiptGroupEntryKey(receipts))).toEqual({ dossierIds: ['fds_r1', 'fds_r2'] });
    expect(questionIn(todo, invoiceGroupEntryKey(invoices))).toEqual({ dossierIds: ['fds_i1', 'fds_i2'] });
    expect(questionIn(todo, paymentGroupEntryKey(payments))).toEqual({ dossierIds: [] });
    expect(questionIn(todo, setupEntryKey(setup))).toEqual({ dossierIds: [] });
  });

  it('finds a row by its own key with its document, the one it asks about or the invoice a payment pays', () => {
    expect(questionIn(todo, 'q:fqu_1')).toEqual({ dossierIds: ['fds_q1'] });
    expect(questionIn(todo, 'i:fds_x')).toEqual({ dossierIds: ['fds_x'] });
    expect(questionIn(todo, 'b:fbl_1')).toEqual({ dossierIds: ['fds_paid'] });
  });

  it('finds nothing for what no longer asks or never did', () => {
    expect(questionIn(todo, supplierEntryKey(chosen))).toBeNull();
    expect(questionIn(todo, 'o:fds_late')).toBeNull();
    expect(questionIn(todo, BOOK_ALL_KEY)).toBeNull();
    expect(questionIn(todo, `${BOOK_ALL_KEY}:2`)).toBeNull();
    expect(questionIn(todo, 'business_group:gone')).toBeNull();
    expect(questionIn(todo, 'q:fqu_answered')).toBeNull();
    expect(questionIn({ items: [] }, groupEntryKey(group))).toBeNull();
  });

  it('keeps each document once, at most as many as a card holds', () => {
    const big = as<FinanceBusinessGroup>({
      ...group,
      key: 'supplier:many',
      dossiers: [...ids('fds_', FINANCE_QUESTION_CARD_DOCUMENTS_MAX + 5), 'fds_1'].map((id) => ({ id })),
    });
    const found = questionIn({ items: [], businessGroups: [big] }, groupEntryKey(big));
    expect(found?.dossierIds).toHaveLength(FINANCE_QUESTION_CARD_DOCUMENTS_MAX);
    expect(new Set(found?.dossierIds).size).toBe(FINANCE_QUESTION_CARD_DOCUMENTS_MAX);
  });
});
