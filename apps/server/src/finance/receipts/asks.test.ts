import { FINANCE_RECEIPT_GROUP_MAX } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { type ItemAskFound, memorialDay, receiptGroupsOf } from './asks';

describe('memorialDay', () => {
  it('dates an answer’s payment on the document’s day', () => {
    expect(memorialDay('2026-03-05', { startDate: '2026-01-01', closedMonths: new Set() })).toBe(
      '2026-03-05',
    );
  });

  it('dates it on the books’ first day for a document from before them', () => {
    expect(memorialDay('2025-12-20', { startDate: '2026-01-01', closedMonths: new Set() })).toBe(
      '2026-01-01',
    );
  });

  it('moves it to the first open month', () => {
    const bounds = { startDate: '2026-01-01', closedMonths: new Set(['2026-01', '2026-02']) };
    expect(memorialDay('2025-12-20', bounds)).toBe('2026-03-01');
    expect(memorialDay('2026-02-10', bounds)).toBe('2026-03-01');
  });
});

describe('receiptGroupsOf', () => {
  const found = (n: number): ItemAskFound => {
    const dossierId = `doc_${String(n).padStart(4, '0')}`;
    const date = `2026-03-${String((n % 28) + 1).padStart(2, '0')}`;
    return {
      place: {
        key: `i:${dossierId}`,
        group: 'choice',
        kind: 'item',
        administrationId: 'adm_1',
        date,
        questionId: null,
        dossierId,
        bankLineId: null,
        proposalId: null,
        differenceId: null,
        relatedDossierId: null,
      },
      ask: {
        itemRef: `item:${dossierId}`,
        dossierId,
        documentKind: 'receipt',
        counterpartyName: 'Voorbeeld Winkel',
        invoiceNumber: null,
        documentDate: date,
        dueDate: null,
        open: 1210,
        currency: 'EUR',
        ownMoney: null,
        ownMoneyBlocked: null,
        cashAccount: null,
        canNotReceipt: true,
        fuelVat: null,
        putOff: false,
        paidBy: null,
      },
      covered: date,
      unbounded: false,
      entryDate: date,
    };
  };

  it('counts the receipts its card lists: one past the bound stays a row of its own, counted once', () => {
    const all = Array.from({ length: FINANCE_RECEIPT_GROUP_MAX + 1 }, (_, i) => found(i));
    const [group] = receiptGroupsOf(all);
    expect(group?.receipts).toHaveLength(FINANCE_RECEIPT_GROUP_MAX);
    expect(group?.count).toBe(group?.receipts.length);
  });
});
