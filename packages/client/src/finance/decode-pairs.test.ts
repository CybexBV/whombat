/**
 * Tolerant decoding across the receipts minor → the re-matching minor (releases A2 and C2's check): what a box sends a
 * session below `FINANCE_REMATCH_MINOR` decodes cleanly with the receipts minor's schemas, and what it sends from that
 * minor (the `same_purchase` reason, a cost answer in a draft's origin, the accountant's pair and cost-answer items)
 * decodes on such a client through `decodeForUi`, dropping only what it doesn't know.
 */
import {
  AccountantReportItem,
  DraftAnswer,
  DraftLookReason,
  DraftOrigin,
  FinanceAccountantReport,
  FinanceProposal,
  newId,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { decodeTolerant } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decodeForUi } from '../tolerant';

const F = api.finance;
const NOW = '2027-03-12T09:00:00.000Z';
const ADMIN_ID = newId('financeAdministration');
const LINE_ID = newId('financeBankLine');
const DOSSIER_ID = newId('financeDossier');
const PROP_ID = newId('financeProposal');
const ENTRY_ID = newId('financeEntry');

// The receipts minor's schemas: no `same_purchase`, no cost answers, no pair or cost-answer items.
const DraftLookReason45 = z.discriminatedUnion(
  'code',
  DraftLookReason.options.filter((o) => o.shape.code.value !== 'same_purchase') as unknown as [
    (typeof DraftLookReason.options)[number],
    ...(typeof DraftLookReason.options)[number][],
  ],
);
const DraftAnswer45 = DraftAnswer.exclude(['receipt_lost', 'no_receipt_kind']);
const DraftOrigin45 = z.discriminatedUnion(
  'kind',
  DraftOrigin.options.map((o) =>
    o.shape.kind.value === 'answer' ? o.extend({ answer: DraftAnswer45 }) : o,
  ) as unknown as [(typeof DraftOrigin.options)[number], ...(typeof DraftOrigin.options)[number][]],
);
const FinanceProposal45 = FinanceProposal.extend({
  origin: DraftOrigin45.nullable().optional(),
  lookReasons: z.array(DraftLookReason45).optional(),
});
const AccountantReportItem45 = z.discriminatedUnion(
  'kind',
  AccountantReportItem.options.filter(
    (o) => o.shape.kind.value !== 'possibly_same_purchase' && o.shape.kind.value !== 'cost_answer',
  ) as unknown as [
    (typeof AccountantReportItem.options)[number],
    ...(typeof AccountantReportItem.options)[number][],
  ],
);
const FinanceAccountantReport45 = FinanceAccountantReport.extend({ items: z.array(AccountantReportItem45) });

const proposal = {
  id: PROP_ID,
  administrationId: ADMIN_ID,
  dossierId: null,
  bankLineId: LINE_ID,
  kind: 'bank' as const,
  status: 'draft' as const,
  version: 1,
  entryDate: '2027-03-10',
  description: 'Paperclip Supplies',
  counterpartyId: null,
  invoiceNumber: null,
  lines: [
    { accountCode: '1100', debit: 0, credit: 4235, description: 'Bank', bankLineId: LINE_ID },
    { accountCode: '4500', debit: 4235, credit: 0, description: 'Office costs', bankLineId: LINE_ID },
  ].map((l) => ({
    vatCode: null,
    vatRate: null,
    vatBase: null,
    sourceCurrency: null,
    sourceAmount: null,
    fxRate: null,
    fxSource: null,
    counterpartyId: null,
    itemRef: null,
    documentId: null,
    ...l,
  })),
  madeBy: 'person' as const,
  edited: false,
  problems: [],
  rejectReason: null,
  approvedAt: null,
  entryId: null,
  createdAt: NOW,
  updatedAt: NOW,
};

const samePurchase = {
  code: 'same_purchase' as const,
  dossierId: DOSSIER_ID,
  dossierVersion: 2,
  documentKind: 'purchase_invoice' as const,
  counterpartyName: 'Paperclip Supplies',
  invoiceNumber: 'PST-2027-0042',
  documentDate: '2027-03-08',
  documentBooked: true,
  bankLineId: LINE_ID,
  lineDate: '2027-03-10',
  amount: -4235,
  currency: 'EUR',
  costProposalId: PROP_ID,
  costVersion: 1,
  costPosted: false,
  canSame: true,
};

describe('Finance re-matching minor decoded with the receipts minor’s schemas', () => {
  it('decodes what a box sends below the minor cleanly: the hold and a cost answer left out', () => {
    const below = { ...proposal, origin: null, lookReasons: [], refuses: true };
    expect(FinanceProposal.safeParse(below).success).toBe(true);
    const dec = decodeTolerant(FinanceProposal45, below);
    expect(dec.ok).toBe(true);
    if (dec.ok) expect(dec.skipped).toEqual([]);
  });

  it('drops only the hold and keeps the draft on a client below the minor', () => {
    const from = {
      ...proposal,
      origin: { kind: 'manual' as const },
      lookReasons: [
        samePurchase,
        {
          code: 'document_unbooked' as const,
          dossierId: DOSSIER_ID,
          counterpartyName: null,
          invoiceNumber: null,
        },
      ],
      refuses: true,
    };
    expect(FinanceProposal.safeParse(from).success).toBe(true);
    const dec = decodeForUi(FinanceProposal45, from);
    expect(dec.ok).toBe(true);
    if (dec.ok) {
      expect(dec.data.id).toBe(PROP_ID);
      expect(dec.data.lookReasons?.map((r) => r.code)).toEqual(['document_unbooked']);
    }
  });

  it('parses the answer’s body and result, and the accountant’s new items, which an older client drops', () => {
    const body = {
      administrationId: ADMIN_ID,
      dossierId: DOSSIER_ID,
      dossierVersion: 2,
      bankLineId: LINE_ID,
      cost: { proposalId: PROP_ID, version: 1 },
      answer: 'same' as const,
    };
    expect(F.purchasePair.body.safeParse(body).success).toBe(true);
    expect(F.purchasePair.body.safeParse({ ...body, answer: 'maybe' }).success).toBe(false);
    expect(F.purchasePair.response.safeParse({ payment: null, reversalEntryId: ENTRY_ID }).success).toBe(
      true,
    );
    expect(
      F.purchasePair.response.safeParse({ payment: null, reversalEntryId: null, paymentWaits: true }).success,
    ).toBe(true);

    const report = {
      administrationId: ADMIN_ID,
      from: '2027-03-01',
      to: '2027-03-31',
      currency: 'EUR',
      formKind: null,
      vatFiling: null,
      officialFiler: 'accountant' as const,
      suspenseZeroHint: false,
      suspensePairedByAmount: false,
      korTurnoverNote: false,
      items: [
        {
          kind: 'possibly_same_purchase' as const,
          partyMatch: false,
          partiesDiffer: true,
          held: false,
          entryId: ENTRY_ID,
          entryNumber: 12,
          entryDate: '2027-03-10',
          bankLineId: LINE_ID,
          amount: -4235,
          lineCounterpartyName: 'Corner Shop',
          dossierId: DOSSIER_ID,
          documentKind: 'receipt' as const,
          documentBooked: true,
          counterpartyName: 'Paperclip Supplies',
          invoiceNumber: null,
          documentDate: '2027-03-08',
        },
        {
          // A held pair: the cost is still a draft, so it has no entry yet.
          kind: 'possibly_same_purchase' as const,
          partyMatch: true,
          partiesDiffer: false,
          held: true,
          entryId: null,
          entryNumber: null,
          entryDate: '2027-03-10',
          bankLineId: LINE_ID,
          amount: -4235,
          lineCounterpartyName: 'Paperclip Supplies',
          dossierId: DOSSIER_ID,
          documentKind: 'purchase_invoice' as const,
          documentBooked: false,
          counterpartyName: 'Paperclip Supplies',
          invoiceNumber: 'PST-2027-0042',
          documentDate: '2027-03-08',
        },
        {
          kind: 'cost_answer' as const,
          answer: 'receipt_lost' as const,
          edited: false,
          entryId: ENTRY_ID,
          entryNumber: 13,
          entryDate: '2027-03-11',
          bankLineId: LINE_ID,
          accountCode: '4500',
          accountName: 'Office costs',
          debit: 4235,
          credit: 0,
          counterpartyName: 'Corner Shop',
          description: 'Card payment',
        },
      ],
    };
    expect(FinanceAccountantReport.safeParse(report).success).toBe(true);
    const dec = decodeForUi(FinanceAccountantReport45, report);
    expect(dec.ok).toBe(true);
    if (dec.ok) expect(dec.data.items).toEqual([]);
  });
});
