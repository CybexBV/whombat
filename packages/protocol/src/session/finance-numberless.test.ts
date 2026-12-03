/**
 * Tolerant decoding tests for release A1b (documents without a number, minor 38) against minor 36 schemas:
 * an older minor-36 app decodes minor-38 server payloads containing `pending_twin`, `~` open-item keys, `receipt`
 * open items, numberless `possible_duplicate` To do items, and the assistant's `open_items` receipt note without
 * failing the whole response.
 */
import {
  FinanceAcceptedTwinPair,
  FinanceDossierSummary,
  FinanceProposal,
  FinanceReportOutput,
  FinanceTodoList,
  OpenItem,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decodeTolerant } from './tolerant.js';
import { FINANCE_GUARDS_MINOR, FINANCE_NUMBERLESS_MINOR } from './version.js';

/** Pre-A1b (minor 36) DraftLookReason union without `pending_twin`. */
const DraftLookReasonMinor36 = z.discriminatedUnion('code', [
  z.object({
    code: z.literal('item_not_in_books'),
    itemRef: z.string(),
    side: z.enum(['receivable', 'payable']),
  }),
  z.object({
    code: z.literal('item_not_open'),
    itemRef: z.string(),
    side: z.enum(['receivable', 'payable']),
  }),
  z.object({ code: z.literal('bank_line_mismatch') }),
  z.object({ code: z.literal('draft_outdated') }),
  z.object({ code: z.literal('dossier_not_ready') }),
  z.object({
    code: z.literal('another_draft_first'),
    itemRef: z.string(),
    side: z.enum(['receivable', 'payable']),
    byProposalId: z.string(),
    byEntryDate: z.string(),
  }),
  z.object({
    code: z.literal('two_documents'),
    itemRef: z.string(),
    side: z.enum(['receivable', 'payable']),
    documentCount: z.number().int().min(2),
  }),
  z.object({
    code: z.literal('own_account_line'),
    bankAccountId: z.string(),
    bankAccountName: z.string(),
    hasStatements: z.boolean(),
  }),
  z.object({ code: z.literal('batch_line'), transactionCount: z.number().int().min(2) }),
  z.object({ code: z.literal('fee_names_party'), partyName: z.string() }),
  z.object({
    code: z.literal('other_counterparty_iban'),
    counterpartyId: z.string(),
    counterpartyName: z.string(),
  }),
]);

/** Pre-A1b (minor 36) response carrying an array of DraftLookReasons. */
const DraftLookEnvelopeMinor36 = z.object({
  reasons: z.array(DraftLookReasonMinor36),
});

/** Pre-A1b (minor 36) `open_items` report output without the optional `note` field. */
const OpenItemsReportMinor36 = z.object({
  report: z.literal('open_items'),
  openItems: z.object({
    items: z.array(OpenItem),
    nextCursor: z.string().nullable(),
  }),
});

describe('finance release A1b tolerant decoding against minor 36 schemas', () => {
  it('pins FINANCE_NUMBERLESS_MINOR to 38 above FINANCE_GUARDS_MINOR (36)', () => {
    expect(FINANCE_GUARDS_MINOR).toBe(36);
    expect(FINANCE_NUMBERLESS_MINOR).toBe(38);
  });

  it('drops unknown `pending_twin` look reasons tolerantly on a minor 36 client while keeping known reasons', () => {
    const payload = {
      reasons: [{ code: 'draft_outdated' }, { code: 'pending_twin', twinDossierId: 'fds_twin0001' }],
    };
    const decoded = decodeTolerant(DraftLookEnvelopeMinor36, payload);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.data.reasons).toEqual([{ code: 'draft_outdated' }]);
    expect(decoded.skipped).toEqual([{ path: ['reasons', 1], value: 'pending_twin', action: 'dropped' }]);
  });

  it('decodes ~ open-item keys, receipt open items, numberless proposals, To do duplicates and optional note cleanly', () => {
    const receiptItem = {
      itemRef: 'fcp_bakery01:~fds_rcpt0001',
      side: 'payable' as const,
      counterpartyId: 'fcp_bakery01',
      counterpartyName: 'Bakery Corner',
      invoiceNumber: null,
      entryDate: '2027-03-10',
      original: 1210,
      open: 1210,
      dossierId: 'fds_rcpt0001',
      dueDate: null,
      documentKind: 'receipt' as const,
      documentDate: '2027-03-10',
    };
    const decodedItem = decodeTolerant(OpenItem, receiptItem);
    expect(decodedItem.ok).toBe(true);
    if (decodedItem.ok) {
      expect(decodedItem.skipped).toEqual([]);
      expect(decodedItem.data.itemRef).toBe('fcp_bakery01:~fds_rcpt0001');
      expect(decodedItem.data.documentKind).toBe('receipt');
    }

    const reportPayload = {
      report: 'open_items' as const,
      openItems: { items: [receiptItem], nextCursor: null },
      note: 'Items with documentKind "receipt" are receipts without a payment yet.',
    };
    expect(FinanceReportOutput.safeParse(reportPayload).success).toBe(true);
    const decodedReport36 = decodeTolerant(OpenItemsReportMinor36, reportPayload);
    expect(decodedReport36.ok).toBe(true);
    if (decodedReport36.ok) {
      expect(decodedReport36.skipped).toEqual([]);
      expect(decodedReport36.data.openItems.items).toHaveLength(1);
    }

    const proposalPayload = {
      id: 'fpp_rcpt0001',
      administrationId: 'fad_hold0001',
      dossierId: 'fds_rcpt0001',
      bankLineId: null,
      kind: 'purchase' as const,
      status: 'draft' as const,
      version: 1,
      entryDate: '2027-03-10',
      description: 'Bakery Corner',
      counterpartyId: 'fcp_bakery01',
      invoiceNumber: null,
      lines: [
        {
          accountCode: '4200',
          debit: 1000,
          credit: 0,
          description: 'Bakery Corner',
          vatCode: 'nl_high' as const,
          vatRate: '21',
          vatBase: 1000,
          sourceCurrency: null,
          sourceAmount: null,
          fxRate: null,
          fxSource: null,
          counterpartyId: 'fcp_bakery01',
          itemRef: null,
          documentId: null,
          bankLineId: null,
        },
        {
          accountCode: '1600',
          debit: 0,
          credit: 1000,
          description: 'Bakery Corner',
          vatCode: null,
          vatRate: null,
          vatBase: null,
          sourceCurrency: null,
          sourceAmount: null,
          fxRate: null,
          fxSource: null,
          counterpartyId: 'fcp_bakery01',
          itemRef: 'fcp_bakery01:~fds_rcpt0001',
          documentId: null,
          bankLineId: null,
        },
      ],
      problems: [],
      madeBy: 'rule' as const,
      entryId: null,
      createdAt: '2027-03-10T10:00:00Z',
      updatedAt: '2027-03-10T10:00:00Z',
      approvedAt: null,
    };
    expect(decodeTolerant(FinanceProposal, proposalPayload).ok).toBe(true);

    const summary = FinanceDossierSummary.parse({
      id: 'fds_rcpt0001',
      administrationId: 'fad_hold0001',
      kind: 'receipt',
      status: 'duplicate',
      counterpartyName: 'Bakery Corner',
      invoiceNumber: null,
      issueDate: '2027-03-10',
      totalGross: 1210,
      currency: 'EUR',
      openQuestions: 1,
      createdAt: '2027-03-10T10:00:00Z',
    });
    const todoPayload = {
      items: [
        {
          key: 'q:fqs_dup0001',
          group: 'choice' as const,
          kind: 'question' as const,
          administrationId: 'fad_hold0001',
          date: '2027-03-10',
          question: {
            id: 'fqs_dup0001',
            dossierId: 'fds_rcpt0001',
            administrationId: 'fad_hold0001',
            bankLineId: null,
            reason: 'possible_duplicate' as const,
            status: 'open' as const,
            dossierVersion: 1,
            createdAt: '2027-03-10T10:00:00Z',
            answeredAt: null,
          },
          dossier: summary,
          bankLine: null,
          proposal: null,
          difference: null,
          checksOk: true,
          suggestedAdministrationId: null,
          duplicateOf: {
            ...summary,
            id: 'fds_inv0001',
            kind: 'purchase_invoice' as const,
            status: 'booked' as const,
            invoiceNumber: 'INV-1',
          },
          related: null,
        },
      ],
      counts: { ready: 0, choice: 1, look: 0, reading: 0 },
      nextCursor: null,
    };
    expect(decodeTolerant(FinanceTodoList, todoPayload).ok).toBe(true);

    expect(
      FinanceAcceptedTwinPair.safeParse({
        administrationId: 'fad_hold0001',
        dossierAId: 'fds_a',
        dossierBId: 'fds_b',
        kindA: 'purchase_invoice',
        kindB: 'receipt',
        counterpartyId: 'fcp_bakery01',
        invoiceNumberNormA: 'INV1',
        invoiceNumberNormB: 'INV1',
        currency: null,
        totalGross: null,
        issueDate: null,
        ordinaryDossierId: 'fds_a',
        createdAt: '2027-03-10T10:00:00Z',
        createdBy: 'usr_mara',
      }).success,
    ).toBe(true);
  });
});
