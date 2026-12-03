import type { BankLineFacts, OpenItemFacts } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import type { OpenItemRow } from './facts';
import {
  fullyReservedSettledItems,
  hitsOnlySettledItem,
  type SettledItemFacts,
  settledItemHit,
  twoYearsBefore,
} from './settled';

const line = (over: Partial<BankLineFacts>): BankLineFacts => ({
  id: 'fbl_1',
  amount: -12100,
  currency: 'EUR',
  bookingDate: '2027-03-15',
  counterpartyName: null,
  counterpartyIban: null,
  description: '',
  endToEndId: null,
  ...over,
});

const settled = (over: Partial<SettledItemFacts>): SettledItemFacts => ({
  administrationId: 'fad_a',
  itemRef: 'fcp_acme:2027001',
  side: 'payable',
  counterpartyId: 'fcp_acme',
  counterpartyName: 'Acme Supplies B.V.',
  counterpartyIbans: ['NL02RABO0123456789'],
  invoiceNumber: '2027-001',
  paymentReference: '9988776655',
  currency: 'EUR',
  original: 12100,
  lastDate: '2027-01-20',
  ...over,
});

describe('settled-item matching rules', () => {
  it('computes the two-year cutoff including leap days', () => {
    expect(twoYearsBefore('2027-03-15')).toBe('2025-03-15');
    expect(twoYearsBefore('2028-02-29')).toBe('2026-02-28');
  });

  it('matches on the side the line’s direction pays and respects the two-year window', () => {
    const item = settled({});
    // Money out hits settled payable within two years.
    expect(settledItemHit(line({ description: 'Factuur 2027-001' }), [item])).toBe(item);
    // Money in (e.g. a refund naming a paid purchase invoice) checks receivables only, so it does not fire.
    expect(settledItemHit(line({ amount: 12100, description: 'Refund 2027-001' }), [item])).toBeNull();
    // Money in DOES hit a settled receivable.
    const sale = settled({ side: 'receivable', invoiceNumber: 'S-2027-001' });
    expect(settledItemHit(line({ amount: 12100, description: 'Factuur S-2027-001' }), [sale])).toBe(sale);
    // Last line older than two years before the bank line's date is ignored.
    const old = settled({ lastDate: '2025-03-14' });
    expect(
      settledItemHit(line({ bookingDate: '2027-03-15', description: 'Factuur 2027-001' }), [old]),
    ).toBeNull();
    // Exactly two years before is still inside the window.
    const boundary = settled({ lastDate: '2025-03-15' });
    expect(
      settledItemHit(line({ bookingDate: '2027-03-15', description: 'Factuur 2027-001' }), [boundary]),
    ).toBe(boundary);
    // Pending-settled item (lastDate null) is always inside the window.
    const pending = settled({ lastDate: null });
    expect(settledItemHit(line({ description: 'Factuur 2027-001' }), [pending])).toBe(pending);
  });

  it('applies the short-reference and counterparty rules on settled items', () => {
    const four = settled({ invoiceNumber: '2026', paymentReference: null });
    // 4 chars requires known IBAN.
    expect(
      settledItemHit(line({ description: 'Huur 2026', counterpartyName: 'Acme Supplies B.V.' }), [four]),
    ).toBeNull();
    expect(
      settledItemHit(line({ description: 'Factuur 2026', counterpartyIban: 'NL02RABO0123456789' }), [four]),
    ).toBe(four);

    const five = settled({ invoiceNumber: 'JAN26', paymentReference: null, original: 10000 });
    // 5-6 chars: another party with the exact amount does NOT fire.
    expect(
      settledItemHit(line({ amount: -10000, description: 'JAN26', counterpartyName: 'Other B.V.' }), [five]),
    ).toBeNull();
    // Same counterparty by name + exact original amount fires.
    expect(
      settledItemHit(line({ amount: -10000, description: 'JAN26', counterpartyName: 'Acme Supplies' }), [
        five,
      ]),
    ).toBe(five);
    // Same counterparty by name + wrong amount does NOT fire.
    expect(
      settledItemHit(line({ amount: -5000, description: 'JAN26', counterpartyName: 'Acme Supplies' }), [
        five,
      ]),
    ).toBeNull();
    // Known IBAN + partial amount fires.
    expect(
      settledItemHit(line({ amount: -5000, description: 'JAN26', counterpartyIban: 'NL02RABO0123456789' }), [
        five,
      ]),
    ).toBe(five);
  });

  it('fires hitsOnlySettledItem only when no open item has a strong reference match', () => {
    const paid = settled({ invoiceNumber: '2027-001' });
    const otherOpen: OpenItemFacts = {
      itemRef: 'fcp_acme:2027002',
      side: 'payable',
      counterpartyId: 'fcp_acme',
      counterpartyName: 'Acme Supplies B.V.',
      invoiceNumber: '2027-002',
      open: 12100,
      currency: 'EUR',
      counterpartyIbans: ['NL02RABO0123456789'],
    };
    const dupLine = line({ counterpartyIban: 'NL02RABO0123456789', description: 'Factuur 2027-001' });
    // Only hits paid (open item would only be a likely IBAN+amount match) → fires.
    expect(hitsOnlySettledItem(dupLine, [otherOpen], [paid])).toBe(paid);
    // If an open item ALSO strongly matches the reference, it does not hit only a settled item.
    const sameRefOpen: OpenItemFacts = { ...otherOpen, itemRef: 'fcp_b:2027001', invoiceNumber: '2027-001' };
    expect(hitsOnlySettledItem(dupLine, [sameRefOpen], [paid])).toBeNull();
  });

  it('derives pending-settled items from open items before and after reservations', () => {
    const row = (itemRef: string, open: number): OpenItemRow => ({
      administrationId: 'fad_a',
      itemRef,
      side: 'payable',
      counterpartyId: 'fcp_acme',
      counterpartyName: 'Acme',
      invoiceNumber: itemRef.split(':')[1] ?? null,
      open,
      currency: 'EUR',
      original: open,
      entryDate: '2027-01-10',
      dossierId: null,
      dueDate: null,
      documentKind: 'purchase_invoice',
      documentDate: '2027-01-10',
      documentCount: 1,
      counterpartyIbans: ['NL02RABO0123456789'],
    });
    const before = [row('fcp_acme:2027001', 10000), row('fcp_acme:2027002', 5000)];
    const after = [row('fcp_acme:2027001', 0), row('fcp_acme:2027002', 2000)];
    const taken = fullyReservedSettledItems(before, after);
    expect(taken).toHaveLength(1);
    expect(taken[0]).toMatchObject({ itemRef: 'fcp_acme:2027001', original: 10000, lastDate: null });
  });
});
