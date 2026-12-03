/**
 * Unit tests for re-matching's pure rules (`booking/rematch.ts`): which waiting payment an item booked after it stands
 * out for (a reference, never the IBAN and amount alone), how much it may take, which drafts it may replace, and that
 * the IBAN with exactly what is open only puts the item first in *Pays an invoice*.
 */
import type { BankLineFacts } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import type { OpenItemRow } from './facts';
import { buildBankPayItemChoices } from './pays-item';
import {
  isParkedAnswerDraft,
  referenceDigits,
  standsOut,
  standsOutByReference,
  takesNoMoreThanOpen,
} from './rematch';
import { reserveOpenItems } from './reservations';

const ADMIN = 'fad_admin_1';
const CP = 'fcp_lantern';
const CP_IBAN = 'NL29BANK0101010101';

function line(extra: Partial<BankLineFacts> = {}): BankLineFacts {
  return {
    id: 'fbn_line_1',
    amount: -12_100,
    currency: 'EUR',
    bookingDate: '2026-04-10',
    counterpartyName: 'Lantern Tools',
    counterpartyIban: null,
    description: 'Payment',
    endToEndId: null,
    ...extra,
  };
}

function item(extra: Partial<OpenItemRow> = {}): OpenItemRow {
  return {
    administrationId: ADMIN,
    itemRef: `${CP}:LT20260815`,
    side: 'payable',
    counterpartyId: CP,
    counterpartyName: 'Lantern Tools',
    invoiceNumber: 'LT-2026-0815',
    open: 12_100,
    currency: 'EUR',
    original: 12_100,
    paymentReference: null,
    counterpartyIbans: [CP_IBAN],
    endToEndId: null,
    entryDate: '2026-04-01',
    dossierId: 'fds_1',
    dueDate: null,
    documentKind: 'purchase_invoice',
    documentDate: '2026-04-01',
    documentCount: 1,
    ...extra,
  };
}

describe('re-matching rules', () => {
  it('stands out by the invoice number, and never by the IBAN and exact amount alone', () => {
    const invoice = item();
    const other = item({
      itemRef: `${CP}:LT20260816`,
      invoiceNumber: 'LT-2026-0816',
      open: 5_000,
      original: 5_000,
    });
    const named = line({ description: 'Invoice LT-2026-0815' });
    expect(standsOutByReference(named, invoice, [invoice, other])).toBe(true);
    expect(standsOutByReference(named, other, [invoice, other])).toBe(false);

    const byIban = line({ counterpartyIban: CP_IBAN, description: 'Payment' });
    expect(standsOut(byIban, invoice, [invoice, other])).toBe(true);
    expect(standsOutByReference(byIban, invoice, [invoice, other])).toBe(false);

    // A short number without the IBAN is never enough.
    const short = item({ itemRef: `${CP}:4411`, invoiceNumber: '4411', open: 2_500, original: 2_500 });
    expect(standsOutByReference(line({ amount: -2_500, description: 'nr 4411' }), short, [short])).toBe(
      false,
    );
  });

  it('takes no more than is open, in the item’s direction', () => {
    expect(takesNoMoreThanOpen({ amount: -12_100 }, item())).toBe(true);
    expect(takesNoMoreThanOpen({ amount: -5_000 }, item())).toBe(true);
    expect(takesNoMoreThanOpen({ amount: -12_101 }, item())).toBe(false);
    expect(takesNoMoreThanOpen({ amount: 12_100 }, item())).toBe(false);
    expect(takesNoMoreThanOpen({ amount: 0 }, item())).toBe(false);
    expect(takesNoMoreThanOpen({ amount: 4_000 }, item({ side: 'receivable', open: 4_000 }))).toBe(true);
  });

  it('reads the digits of the invoice number and payment reference', () => {
    expect(referenceDigits(item({ paymentReference: 'RF18 5390 0754 7034' }))).toEqual([
      '20260815',
      '18539007547034',
    ]);
    expect(referenceDigits(item({ invoiceNumber: 'ABC', paymentReference: null }))).toEqual([]);
  });

  it('replaces only an unedited For my accountant or Decide later answer', () => {
    const draft = (answer: string, extra = {}) => ({
      status: 'draft' as const,
      origin: { kind: 'answer' as const, answer },
      edited: false,
      version: 1,
      ...extra,
    });
    expect(isParkedAnswerDraft(draft('for_accountant') as never)).toBe(true);
    expect(isParkedAnswerDraft(draft('decide_later') as never)).toBe(true);
    expect(isParkedAnswerDraft(draft('private') as never)).toBe(false);
    expect(isParkedAnswerDraft(draft('for_accountant', { edited: true }) as never)).toBe(false);
    expect(isParkedAnswerDraft(draft('for_accountant', { status: 'approved' }) as never)).toBe(false);
  });

  it('puts an item with the line’s IBAN and exactly what is open first in Pays an invoice', () => {
    const exact = item({ itemRef: `${CP}:LT20260900`, invoiceNumber: 'LT-2026-0900', dueDate: '2026-06-01' });
    const earlier = item({
      itemRef: `${CP}:LT20260100`,
      invoiceNumber: 'LT-2026-0100',
      open: 20_000,
      original: 20_000,
      dueDate: '2026-02-01',
    });
    const items = [earlier, exact];
    const reservations = reserveOpenItems(items, [], {
      startDateByAdmin: new Map([[ADMIN, '2026-01-01']]),
      closedPeriods: [],
      itemSidesByAdmin: new Map([[ADMIN, new Map([['1600', 'payable']])]]),
    });
    const out = buildBankPayItemChoices({
      line: line({ counterpartyIban: CP_IBAN, description: 'Payment' }),
      currency: 'EUR',
      openItems: items,
      reservations,
      holdersByIban: new Map([[CP_IBAN, [{ id: CP, name: 'Lantern Tools' }]]]),
      allCounterparties: [{ id: CP, name: 'Lantern Tools' }],
    });
    expect(out.items.map((i) => i.itemRef)).toEqual([exact.itemRef, earlier.itemRef]);
  });
});
