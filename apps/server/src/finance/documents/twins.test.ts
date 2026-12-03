/**
 * Pure unit tests for Finance twin detection, candidate ordering and accepted-pair matching (`twins.ts`).
 */
import type { InvoiceFields } from '@whombat/core';
import { emptyInvoiceFields } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import {
  type AcceptedTwinPairRow,
  areTwins,
  findTwinsInMemory,
  isCrossKindNumberedTwin,
  isNumberlessTwin,
  isSameKindNumberedTwin,
  type LiveTwinInput,
  orderTwinCandidates,
  pairMatches,
  twinKindGroup,
} from './twins';

const fields = (over: Partial<InvoiceFields> = {}): InvoiceFields => ({
  ...emptyInvoiceFields(),
  currency: 'EUR',
  totalGross: 5000,
  issueDate: '2027-03-10',
  ...over,
});

const doc = (over: Partial<LiveTwinInput> = {}): LiveTwinInput => ({
  id: 'fds_a',
  burrowId: 'burrow-hq',
  adminId: 'fad_1',
  counterpartyId: 'fcp_1',
  kind: 'purchase_invoice',
  invoiceNumberNorm: 'INV100',
  fields: fields({ invoiceNumber: 'INV-100' }),
  status: 'ready',
  createdAt: new Date('2027-03-10T09:00:00Z'),
  ...over,
});

describe('twin classification and kind groups', () => {
  it('groups purchase_invoice and receipt together, keeping sales and credit notes apart', () => {
    expect(twinKindGroup('purchase_invoice')).toBe(twinKindGroup('receipt'));
    expect(twinKindGroup('sales_invoice')).not.toBe(twinKindGroup('purchase_invoice'));
    expect(twinKindGroup('purchase_credit_note')).not.toBe(twinKindGroup('purchase_invoice'));
    expect(twinKindGroup('sales_credit_note')).not.toBe(twinKindGroup('sales_invoice'));
  });

  it('detects same-kind numbered, cross-kind numbered and numbered+numberless twins, never two numberless', () => {
    const inv = doc({ id: 'fds_inv', kind: 'purchase_invoice', invoiceNumberNorm: 'INV100' });
    const invCopy = doc({ id: 'fds_inv2', kind: 'purchase_invoice', invoiceNumberNorm: 'INV100' });
    const rcptSameNum = doc({ id: 'fds_rcpt_num', kind: 'receipt', invoiceNumberNorm: 'INV100' });
    const rcptNoNum = doc({
      id: 'fds_rcpt_no',
      kind: 'receipt',
      invoiceNumberNorm: null,
      fields: fields({ invoiceNumber: null }),
    });
    const rcptNoNum2 = doc({
      id: 'fds_rcpt_no2',
      kind: 'receipt',
      invoiceNumberNorm: null,
      fields: fields({ invoiceNumber: null }),
    });

    expect(isSameKindNumberedTwin(inv, invCopy)).toBe(true);
    expect(areTwins(inv, invCopy)).toBe(true);

    expect(isCrossKindNumberedTwin(inv, rcptSameNum)).toBe(true);
    expect(isSameKindNumberedTwin(inv, rcptSameNum)).toBe(false);
    expect(areTwins(inv, rcptSameNum)).toBe(true);

    expect(isNumberlessTwin(inv, rcptNoNum)).toBe(true);
    expect(areTwins(inv, rcptNoNum)).toBe(true);
    expect(areTwins(rcptNoNum, inv)).toBe(true);

    // Two numberless documents on the same day are never twins.
    expect(isNumberlessTwin(rcptNoNum, rcptNoNum2)).toBe(false);
    expect(areTwins(rcptNoNum, rcptNoNum2)).toBe(false);

    // Uses amountDue when totalGross is null.
    const dueOnly = doc({
      id: 'fds_due',
      kind: 'receipt',
      invoiceNumberNorm: null,
      fields: fields({ invoiceNumber: null, totalGross: null, amountDue: 5000 }),
    });
    expect(areTwins(inv, dueOnly)).toBe(true);

    // Different date (a few days apart) or missing currency/date/gross is never a twin.
    const laterDay = doc({
      id: 'fds_later',
      kind: 'receipt',
      invoiceNumberNorm: null,
      fields: fields({ invoiceNumber: null, issueDate: '2027-03-13' }),
    });
    expect(areTwins(inv, laterDay)).toBe(false);
    expect(
      areTwins(inv, doc({ id: 'fds_nodate', invoiceNumberNorm: null, fields: fields({ issueDate: null }) })),
    ).toBe(false);
    expect(
      areTwins(inv, doc({ id: 'fds_nocur', invoiceNumberNorm: null, fields: fields({ currency: null }) })),
    ).toBe(false);
    // Different kind group (credit note vs purchase invoice) is not a twin.
    expect(
      areTwins(
        inv,
        doc({ id: 'fds_cn', kind: 'purchase_credit_note', invoiceNumberNorm: null, fields: fields() }),
      ),
    ).toBe(false);
  });
});

describe('ordering and accepted pair matching', () => {
  it('orders same-kind numbered twins first, then others, oldest first', () => {
    const subject = doc({ id: 'fds_s', kind: 'purchase_invoice', invoiceNumberNorm: 'INV100' });
    const olderNumberless = doc({
      id: 'fds_1',
      kind: 'receipt',
      invoiceNumberNorm: null,
      createdAt: new Date('2027-03-01T08:00:00Z'),
    });
    const newerSameKind = doc({
      id: 'fds_2',
      kind: 'purchase_invoice',
      invoiceNumberNorm: 'INV100',
      createdAt: new Date('2027-03-05T08:00:00Z'),
    });
    const newerCrossKind = doc({
      id: 'fds_3',
      kind: 'receipt',
      invoiceNumberNorm: 'INV100',
      createdAt: new Date('2027-03-02T08:00:00Z'),
    });
    const ordered = orderTwinCandidates(subject, [newerCrossKind, olderNumberless, newerSameKind]);
    expect(ordered.map((d) => d.id)).toEqual(['fds_2', 'fds_1', 'fds_3']);
  });

  it('ends an accepted pair when kind or compared fields change, and never overrides same-kind numbered twins', () => {
    const inv = doc({ id: 'fds_a', kind: 'purchase_invoice', invoiceNumberNorm: 'INV100' });
    const rcpt = doc({
      id: 'fds_b',
      kind: 'receipt',
      invoiceNumberNorm: null,
      fields: fields({ invoiceNumber: null }),
    });
    const pair: AcceptedTwinPairRow = {
      burrowId: 'burrow-hq',
      adminId: 'fad_1',
      dossierAId: 'fds_a',
      dossierBId: 'fds_b',
      kindA: 'purchase_invoice',
      kindB: 'receipt',
      counterpartyId: 'fcp_1',
      invoiceNumberNormA: 'INV100',
      invoiceNumberNormB: null,
      currency: 'EUR',
      totalGross: 5000,
      issueDate: '2027-03-10',
      ordinaryDossierId: null,
      createdAt: new Date('2027-03-10T10:00:00Z'),
      createdBy: 'usr_mara',
    };

    expect(pairMatches(pair, inv, rcpt)).toBe(true);
    expect(pairMatches(pair, rcpt, inv)).toBe(true);
    expect(findTwinsInMemory(inv, [rcpt], [pair])).toEqual([]);

    // Kind change ends the pair.
    const rcptAsInvoice = { ...rcpt, kind: 'purchase_invoice' };
    expect(pairMatches(pair, inv, rcptAsInvoice)).toBe(false);
    expect(findTwinsInMemory(inv, [rcptAsInvoice], [pair]).map((d) => d.id)).toEqual(['fds_b']);

    // Amount change ends the pair.
    const changedAmount = { ...rcpt, fields: fields({ invoiceNumber: null, totalGross: 6000 }) };
    expect(pairMatches(pair, inv, changedAmount)).toBe(false);

    // Same-kind numbered twin is never overridden even if a pair row exists.
    const sameKindPair: AcceptedTwinPairRow = {
      ...pair,
      kindB: 'purchase_invoice',
      invoiceNumberNormB: 'INV100',
      currency: null,
      totalGross: null,
      issueDate: null,
    };
    const sameKindCopy = doc({ id: 'fds_b', kind: 'purchase_invoice', invoiceNumberNorm: 'INV100' });
    expect(pairMatches(sameKindPair, inv, sameKindCopy)).toBe(false);
    expect(findTwinsInMemory(inv, [sameKindCopy], [sameKindPair]).map((d) => d.id)).toEqual(['fds_b']);
  });
});
